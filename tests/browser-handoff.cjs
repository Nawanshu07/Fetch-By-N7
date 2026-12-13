// Run on Windows after registering the native host. Requires Playwright with its Chromium build.
// Set PLAYWRIGHT_MODULE to an installed playwright package, or install playwright locally.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const extension = path.resolve(__dirname, '../browser/extension');
const payload = Buffer.from('XDownload integration fixture\r\n'.repeat(64 * 1024));
const smallPayload = Buffer.from('quick fixture\n');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

async function until(description, check, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

function createFixture() {
  return http.createServer(async (request, response) => {
    if (request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(['capture', 'small', 'fallback'].map(name =>
        `<a href="/${name}.txt">${name}</a>`).join(' '));
      return;
    }
    const match = /^\/(capture|small|fallback)\.txt$/.exec(request.url);
    if (!match) {
      response.writeHead(404).end();
      return;
    }
    const body = match[1] === 'small' ? smallPayload : payload;
    response.writeHead(200, {
      'Content-Disposition': `attachment; filename="${match[1]}.txt"`,
      'Content-Type': 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    });
    for (let offset = 0; offset < body.length && !response.destroyed; offset += 32768) {
      response.write(body.subarray(offset, offset + 32768));
      if (body === payload) await sleep(15);
    }
    response.end();
  });
}

async function matchingFile(directory, checksum) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.txt')) continue;
    const file = path.join(directory, entry.name);
    if (digest(await fs.readFile(file)) === checksum) return file;
  }
}

async function verifyCapture(browser, filename) {
  const entries = await until('browser cancellation for ' + filename, async () => {
    const items = await browser.worker.evaluate(() => chrome.downloads.search({}));
    const item = items.find(item => item.url.endsWith('/' + filename));
    if (item?.state === 'complete') {
      const outcome = await browser.worker.evaluate(() => chrome.storage.local.get('lastOutcome'));
      throw new Error('Browser also saved ' + item.filename + ', ' + JSON.stringify(outcome));
    }
    return item?.state === 'interrupted' && items;
  });
  assert.ok(entries.some(item => item.error === 'USER_CANCELED'));
  await until('the canceled browser file to disappear', async () => (await fs.readdir(browser.downloads)).length === 0);
}

async function openBrowser(root, name, extensionDir, managerEnvironment) {
  const profile = path.join(root, name, 'profile');
  const downloads = path.join(root, name, 'downloads');
  await fs.mkdir(downloads, { recursive: true });
  await fs.mkdir(path.join(profile, 'Default'), { recursive: true });
  await fs.writeFile(path.join(profile, 'Default', 'Preferences'), JSON.stringify({
    download: { default_directory: downloads, prompt_for_download: false, directory_upgrade: true },
  }));
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
    env: { ...process.env, ...managerEnvironment },
  });
  try {
    const worker = context.serviceWorkers()[0] ||
      await context.waitForEvent('serviceworker', { timeout: 10000 });
    const page = context.pages()[0] || await context.newPage();
    // Restore Chromium's normal download manager, bypassing Playwright's artifact interception.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
    return { context, page, worker, downloads };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xdownload-browser-e2e-'));
  const fixture = createFixture();
  const fixturePort = await listen(fixture);
  const reservation = http.createServer();
  const managerPort = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const origin = `http://127.0.0.1:${fixturePort}`;
  const managerOrigin = `http://127.0.0.1:${managerPort}`;
  const managerFiles = path.join(root, 'manager-downloads');
  await fs.mkdir(managerFiles);
  const env = {
    XDOWNLOAD_PORT: String(managerPort),
    XDOWNLOAD_DATA_DIR: path.join(root, 'manager-data'),
    XDOWNLOAD_DOWNLOAD_DIR: managerFiles,
    XDOWNLOAD_NO_WINDOW: '1',
  };
  let browser;
  let managerPid;
  try {
    browser = await openBrowser(root, 'capture', extension, env);
    await browser.page.goto(origin);
    await browser.page.getByRole('link', { name: 'capture', exact: true }).click();
    const getState = async () => {
      const response = await fetch(managerOrigin + '/api/state');
      assert.equal(response.status, 200, 'read isolated queue');
      return response.json();
    };
    const state = await until('native host to start the isolated manager and accept the job', async () => {
      try {
        const state = await getState();
        managerPid = state.pid;
        return state.jobs.length && state;
      } catch (error) {
        if (error.cause?.code === 'ECONNREFUSED') return false;
        throw error;
      }
    });
    await until('the manager to save the captured file', () => matchingFile(managerFiles, digest(payload)));
    assert.equal(state.jobs.length, 1, 'one queue entry for the click');
    await verifyCapture(browser, 'capture.txt');
    console.log('PASS clicked attachment -> native host -> persistent queue -> verified file, no browser duplicate');

    await browser.page.getByRole('link', { name: 'small', exact: true }).click();
    await until('the manager to save an instant attachment', () => matchingFile(managerFiles, digest(smallPayload)));
    await verifyCapture(browser, 'small.txt');
    assert.equal((await getState()).jobs.length, 2);
    console.log('PASS instant small attachment captured exactly once');

    const popup = await browser.context.newPage();
    await popup.goto(new URL('popup.html', browser.worker.url()).href);
    await popup.getByRole('switch', { name: /Capture downloads/i }).uncheck();
    await browser.page.getByRole('link', { name: 'fallback', exact: true }).click();
    await until('Chromium to save the attachment with capture turned off',
      () => matchingFile(browser.downloads, digest(payload)));
    assert.equal((await getState()).jobs.length, 2);
    console.log('PASS popup capture switch leaves downloads with the browser');
    await browser.context.close();
    browser = undefined;

    // A different extension ID lacks native host permission. This exercises real browser recovery
    // without editing an existing host registration or interrupting a user's extension.
    const unregistered = path.join(root, 'extension-without-host');
    await fs.cp(extension, unregistered, { recursive: true });
    const manifestFile = path.join(unregistered, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
    delete manifest.key;
    await fs.writeFile(manifestFile, JSON.stringify(manifest));
    browser = await openBrowser(root, 'fallback', unregistered, env);
    await browser.page.goto(origin);
    const count = (await getState()).jobs.length;
    await browser.page.getByRole('link', { name: 'fallback', exact: true }).click();
    await until('Chromium to save the original file after a failed handoff',
      () => matchingFile(browser.downloads, digest(payload)));
    assert.equal((await getState()).jobs.length, count, 'failed handoff must not add a queue job');
    console.log('PASS unavailable native host -> original browser download completed with correct bytes');
  } finally {
    if (browser) await browser.context.close();
    fixture.closeAllConnections();
    await new Promise(resolve => fixture.close(resolve));
    if (managerPid) {
      try { process.kill(managerPid); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('xdownload-browser-e2e-'));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
