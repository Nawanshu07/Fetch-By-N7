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

const extension = path.resolve(process.env.XDOWNLOAD_TEST_EXTENSION || path.join(__dirname, '../browser/extension'));
const payload = Buffer.from('Fetch by N7 integration fixture\r\n'.repeat(64 * 1024));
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
      response.end(['capture', 'small', 'decline', 'fallback', 'recording'].map(name =>
        `<a href="/${name}.txt">${name}</a>`).join(' ') + '<video controls width="320" height="180"></video>');
      return;
    }
    if (request.url === '/recording.txt') {
      const clip = Buffer.from('ID3 fixture attachment');
      response.writeHead(200, {'Content-Disposition': 'attachment; filename="recording.mp3"',
        'Content-Type': 'audio/mpeg', 'Content-Length': clip.length}).end(clip);
      return;
    }
    const match = /^\/(capture|small|decline|fallback)\.txt$/.exec(request.url);
    if (!match) {
      response.writeHead(404).end();
      return;
    }
    if (match[1] === 'capture' && request.headers.referer !== 'http://' + request.headers.host + '/') {
      response.writeHead(403).end();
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
    if (!entry.isFile() || !/\.(txt|wav|webm)$/.test(entry.name)) continue;
    const file = path.join(directory, entry.name);
    if (digest(await fs.readFile(file)) === checksum) return file;
  }
}

async function verifyCapture(browser, filename) {
  await until('browser cancellation for ' + filename, async () => {
    const {items, lastOutcome} = await browser.worker.evaluate(async () => ({
      items: await chrome.downloads.search({}), ...await chrome.storage.local.get('lastOutcome'),
    }));
    const item = items.find(item => item.url.endsWith('/' + filename));
    if (item?.state === 'complete') {
      const outcome = await browser.worker.evaluate(() => chrome.storage.local.get('lastOutcome'));
      throw new Error('Browser also saved ' + item.filename + ', ' + JSON.stringify(outcome));
    }
    return !item && lastOutcome === 'Sent to Fetch by N7 Download Manager';
  });
  await until('the canceled browser file to disappear', async () => (await fs.readdir(browser.downloads)).length === 0);
}

async function openBrowser(root, name, extensionDir, managerEnvironment) {
  const profile = path.join(root, name, 'profile');
  const downloads = path.join(root, name, 'downloads');
  await fs.mkdir(downloads, { recursive: true });
  await fs.mkdir(path.join(profile, 'Default'), { recursive: true });
  await fs.writeFile(path.join(profile, 'Default', 'Preferences'), JSON.stringify({
    download: { default_directory: downloads, prompt_for_download: false, directory_upgrade: true },
    extensions: { ui: { developer_mode: true } },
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
    const extensionId = new URL(browser.worker.url()).hostname;
    const extensionsPage = await browser.context.newPage();
    await extensionsPage.goto('chrome://extensions/');
    await extensionsPage.evaluate(id => chrome.developerPrivate.updateExtensionConfiguration({
      extensionId: id, errorCollection: true,
    }), extensionId);
    const gofile = 'https://store-na-phx-1.gofile.io/download/web/test/fixture.bin';
    await browser.context.addCookies([{name: 'accountToken', value: 'test-only-gofile-cookie',
      url: gofile, secure: true, sameSite: 'Lax'}]);
    assert.equal(await browser.worker.evaluate(async url =>
      (await chrome.cookies.get({url, name: 'accountToken'}))?.value, gofile
    ), 'test-only-gofile-cookie', 'GoFile access works immediately after loading the extension');
    console.log('PASS GoFile session is available without a separate connection step');
    await browser.page.goto(origin);
    await browser.page.getByRole('link', { name: 'capture', exact: true }).click();
    const getState = async () => {
      const response = await fetch(managerOrigin + '/api/state');
      assert.equal(response.status, 200, 'read isolated queue');
      return response.json();
    };
    async function review(match) {
      const job = await until('the confirmation to appear', async () =>
        (await getState()).jobs.find(entry => entry.status === 'awaiting_confirmation' && match(entry)));
      assert.equal(job.received, 0);
      assert.equal(await fs.stat(job.path).then(() => true, () => false), false);
      assert.ok(!(await fs.readdir(managerFiles)).some(name => name.endsWith('.part')));
      const reviewPage = await until('automatically opened transfer popup', () =>
        browser.context.pages().find(page => page.url() === `${managerOrigin}/transfer.html?id=${job.id}`));
      assert.ok(await browser.worker.evaluate(async () =>
        (await chrome.windows.getAll()).some(w => w.type === 'popup')), 'expected a popup window');
      await reviewPage.getByText('Download this file?', {exact: true}).waitFor();
      return {job, reviewPage};
    }
    const state = await until('native host to start the isolated manager and accept the job', async () => {
      try {
        const state = await getState();
        managerPid = state.pid;
        return state.jobs.length && state;
      } catch (error) {
        if (error.cause?.code === 'ECONNREFUSED') {
          const {lastOutcome} = await browser.worker.evaluate(() => chrome.storage.local.get('lastOutcome'));
          if (lastOutcome) throw new Error('Manager failed to start for browser download: ' + lastOutcome);
          return false;
        }
        throw error;
      }
    });
    assert.equal(state.jobs.length, 1, 'one queue entry for the click');
    await verifyCapture(browser, 'capture.txt');
    const monitor = await review(entry => entry.name === 'capture.txt');
    const assertCompact = async page => {
      await page.setViewportSize({width: 660, height: 310});
      assert.ok(await page.evaluate(() =>
        document.documentElement.scrollHeight <= innerHeight &&
        document.documentElement.scrollWidth <= innerWidth), 'compact popup must fit without scrolling');
    };
    await assertCompact(monitor.reviewPage);
    assert.ok(await monitor.reviewPage.locator('#auto-links').isChecked(), 'auto links default on');
    assert.ok(await monitor.reviewPage.locator('#auto-links').isVisible(), 'mobile data opt-out visible');
    const shotDirectory = process.env.XDOWNLOAD_QA_IMAGES;
    if (shotDirectory) {
      await fs.mkdir(shotDirectory, {recursive: true});
      await monitor.reviewPage.screenshot({path: path.join(shotDirectory, 'confirmation.png')});
    }
    await monitor.reviewPage.getByRole('button', {name: 'Download', exact: true}).click();
    await monitor.reviewPage.getByRole('progressbar', {name: 'Download progress'}).waitFor();
    await assertCompact(monitor.reviewPage);
    if (shotDirectory) await monitor.reviewPage.screenshot({path: path.join(shotDirectory, 'progress.png')});
    await monitor.reviewPage.getByRole('button', {name: 'Connections', exact: true}).click();
    await monitor.reviewPage.locator('#link-status').filter({hasText: /Single stream|Completed/}).waitFor();
    await assertCompact(monitor.reviewPage);
    await monitor.reviewPage.close();
    await until('the manager to save the captured file', () => matchingFile(managerFiles, digest(payload)));
    console.log('PASS browser capture waits for approval, shows compact progress, and finishes after the window closes');

    await browser.page.getByRole('link', { name: 'decline', exact: true }).click();
    await verifyCapture(browser, 'decline.txt');
    const declined = await review(entry => entry.name === 'decline.txt');
    await declined.reviewPage.getByRole('button', {name: 'Cancel', exact: true}).click();
    await until('declined download removed', async () => !(await getState()).jobs.some(entry => entry.id === declined.job.id));
    assert.equal(await fs.stat(declined.job.path).then(() => true, () => false), false);
    if (!declined.reviewPage.isClosed()) await declined.reviewPage.close();
    console.log('PASS declining a captured download leaves no file or queue entry');

    await browser.page.getByRole('link', {name: 'decline', exact: true}).click();
    const dismissed = await review(entry => entry.name === 'decline.txt');
    await dismissed.reviewPage.close();
    await until('closed confirmation removed', async () =>
      !(await getState()).jobs.some(entry => entry.id === dismissed.job.id));
    console.log('PASS closing a pending prompt releases the download');

    async function approve(match) {
      const {reviewPage} = await review(match);
      await reviewPage.getByRole('button', {name: 'Download', exact: true}).click();
      await reviewPage.getByRole('progressbar', {name: 'Download progress'}).waitFor();
      await reviewPage.close();
    }

    await browser.page.getByRole('link', { name: 'small', exact: true }).click();
    await approve(entry => entry.name === 'small.txt');
    await until('the manager to save an instant attachment', () => matchingFile(managerFiles, digest(smallPayload)));
    await verifyCapture(browser, 'small.txt');
    assert.equal((await getState()).jobs.length, 2);
    const errors = await extensionsPage.evaluate(async id => {
      const info = await chrome.developerPrivate.getExtensionInfo(id);
      return info.runtimeErrors.map(error => error.message);
    }, extensionId);
    assert.deepEqual(errors, [], 'Download handoff must leave Chrome’s extension error log empty');
    console.log('PASS instant small attachment captured exactly once, with no extension runtime errors');

    assert.equal(await browser.page.getByRole('button', {name: 'Download with Fetch by N7'}).count(), 0);
    await browser.page.getByRole('link', {name: 'recording', exact: true}).click();
    await approve(entry => entry.name === 'recording.mp3');
    await until('audio attachment transfer', async () =>
      (await getState()).jobs.some(entry => entry.name === 'recording.mp3' && entry.status === 'completed'));
    assert.equal(await fs.readFile(path.join(managerFiles, 'recording.mp3'), 'utf8'), 'ID3 fixture attachment');
    const countBeforeFallback = 3;
    const popup = await browser.context.newPage();
    await popup.goto(new URL('popup.html', browser.worker.url()).href);
    assert.equal(await popup.getByRole('switch').count(), 1);
    assert.equal(await popup.getByRole('combobox').count(), 0);
    console.log('PASS capture-only extension leaves players alone');
    async function browserReview() {
      const page = await until('browser-only confirmation', () =>
        browser.context.pages().find(p => p.url().includes('/review.html#')));
      await page.getByRole('button', {name: 'Download'}).waitFor();
      return page;
    }
    await browser.page.evaluate(() => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob(['generated file']));
      link.download = 'generated.txt';
      link.click();
    });
    const generated = await browserReview();
    await generated.getByText('generated.txt').waitFor({timeout: 5000});
    assert.equal(await matchingFile(browser.downloads, digest('generated file')), undefined);
    await generated.getByRole('button', {name: 'Download'}).click();
    await generated.getByText('Download complete').waitFor({timeout: 5000});
    assert.ok(await matchingFile(browser.downloads, digest('generated file')));
    await generated.close();
    console.log('PASS browser-generated file waits for confirmation and reports completion');
    await browser.page.route('**/session.txt', route => route.fulfill({
      headers: {'Content-Disposition': 'attachment; filename="session.txt"'}, body: 'session only',
    }));
    await browser.page.evaluate(() => { location.href = '/session.txt'; });
    const session = await browserReview();
    await session.getByText('session.txt').waitFor({timeout: 5000});
    await session.getByRole('button', {name: 'Cancel'}).click();
    await until('session download canceled', () => browser.worker.evaluate(async () =>
      (await chrome.downloads.search({})).some(d => d.url.endsWith('/session.txt') && d.error === 'USER_CANCELED')));
    assert.equal(await matchingFile(browser.downloads, digest('session only')), undefined);
    console.log('PASS browser-only session download can be declined');
    await popup.getByRole('switch', { name: /Capture downloads/i }).uncheck();
    await browser.page.getByRole('link', { name: 'fallback', exact: true }).click();
    await until('Chromium to save the attachment with capture turned off',
      () => matchingFile(browser.downloads, digest(payload)));
    assert.equal((await getState()).jobs.length, countBeforeFallback);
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
    const offline = await browserReview();
    await offline.getByText(/Desktop connection unavailable/).waitFor({timeout: 5000});
    await offline.getByRole('button', {name: 'Download'}).click();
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
