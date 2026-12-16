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
const payload = Buffer.from('FetchX integration fixture\r\n'.repeat(64 * 1024));
const smallPayload = Buffer.from('quick fixture\n');
const wave = Buffer.alloc(1644);
wave.write('RIFF'); wave.writeUInt32LE(wave.length - 8, 4);
wave.write('WAVEfmt ', 8); wave.writeUInt32LE(16, 16);
wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
wave.writeUInt32LE(8000, 24); wave.writeUInt32LE(16000, 28);
wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34);
wave.write('data', 36); wave.writeUInt32LE(wave.length - 44, 40);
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

function createFixture(media) {
  return http.createServer(async (request, response) => {
    if (request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(['capture', 'small', 'decline', 'fallback'].map(name =>
        `<a href="/${name}.txt">${name}</a>`).join(' ') +
        '<p style="margin-top:48px"><audio src="/clip.wav" controls></audio></p>' +
        (media.video ? '<p><video width="320" height="180" src="/clip.webm" controls></video></p>' : '') +
        '<video width="320" height="180" src="/playlist.m3u8" controls></video>');
      return;
    }
    if (request.url === '/clip.wav') {
      response.writeHead(200, {'Content-Type': 'audio/wav', 'Content-Length': wave.length}).end(wave);
      return;
    }
    if (request.url === '/clip.webm' && media.video) {
      response.writeHead(200, {'Content-Type': 'video/webm', 'Content-Length': media.video.length}).end(media.video);
      return;
    }
    if (request.url === '/playlist.m3u8') {
      response.writeHead(200, {'Content-Type': 'application/vnd.apple.mpegurl'}).end('#EXTM3U');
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
    return !item && lastOutcome === 'Sent to FetchX Download Manager';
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
  const media = {};
  const fixture = createFixture(media);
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
    const shotDirectory = process.env.XDOWNLOAD_QA_IMAGES;
    if (shotDirectory) {
      await fs.mkdir(shotDirectory, {recursive: true});
      await monitor.reviewPage.screenshot({path: path.join(shotDirectory, 'confirmation.png')});
    }
    await monitor.reviewPage.getByRole('button', {name: 'Download', exact: true}).click();
    await monitor.reviewPage.getByRole('progressbar', {name: 'Download progress'}).waitFor();
    await assertCompact(monitor.reviewPage);
    if (shotDirectory) await monitor.reviewPage.screenshot({path: path.join(shotDirectory, 'progress.png')});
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

    const mediaButton = browser.page.getByRole('button', { name: 'Download with FetchX', exact: true });
    await mediaButton.click();
    await approve(entry => entry.name === 'clip.wav');
    await until('the manager to save the audio file', () => matchingFile(managerFiles, digest(wave)));
    assert.equal((await getState()).jobs.length, 3);
    assert.equal(await browser.page.getByRole('button', {name: 'Added to FetchX', exact: true}).count(), 1);
    console.log('PASS direct audio player button sends matching bytes; playlist has no download button');

    media.video = Buffer.from(await browser.page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 32;
      canvas.height = 32;
      const context = canvas.getContext('2d');
      context.fillRect(0, 0, 32, 32);
      const stream = canvas.captureStream(20);
      const recorder = new MediaRecorder(stream, {mimeType: 'video/webm'});
      const chunks = [];
      recorder.ondataavailable = event => chunks.push(event.data);
      const stopped = new Promise(resolve => { recorder.onstop = resolve; });
      recorder.start();
      for (let index = 0; index < 4; index++) {
        context.fillStyle = index % 2 ? 'red' : 'green';
        context.fillRect(0, 0, 32, 32);
        await new Promise(resolve => setTimeout(resolve, 75));
      }
      recorder.stop();
      await stopped;
      stream.getTracks().forEach(track => track.stop());
      return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
    }));
    assert.ok(media.video.length > 100);
    await browser.page.reload();
    await browser.page.getByRole('button', {name: 'Download with FetchX', exact: true}).nth(1).click();
    await approve(entry => entry.name === 'clip.webm');
    await until('the manager to save the video file', () => matchingFile(managerFiles, digest(media.video)));
    assert.equal((await getState()).jobs.length, 4);
    console.log('PASS direct video player button sends matching bytes');

    let countBeforeFallback = 4;
    const youtubeUrl = process.env.XDOWNLOAD_TEST_YOUTUBE;
    if (youtubeUrl) {
      const youtube = await browser.context.newPage();
      if (process.env.XDOWNLOAD_TEST_YOUTUBE_FIXTURE === '1') {
        await youtube.route(youtubeUrl, route => route.fulfill({
          contentType: 'text/html',
          body: '<title>YouTube handoff fixture - YouTube</title>' +
            '<div id="movie_player" style="width:640px;height:360px">' +
            '<video style="width:100%;height:100%;background:#151524" controls></video></div>',
        }));
      }
      await youtube.goto(youtubeUrl, {waitUntil: 'domcontentloaded'});
      const consent = youtube.getByRole('button', {name: 'Reject all', exact: true}).first();
      if (await consent.isVisible()) await consent.click();
      await youtube.getByRole('button', {name: 'Download with FetchX', exact: true}).first().click({timeout: 20000});
      await approve(entry => entry.source === 'YouTube');
      const job = await until('YouTube MP4 to complete', async () => {
        const result = (await getState()).jobs.find(entry => entry.source === 'YouTube');
        if (result?.status === 'failed') throw new Error(result.error);
        return result?.status === 'completed' && result;
      }, 90000);
      assert.ok(job.name.endsWith('.mp4'));
      assert.ok(job.received > 16384);
      const file = await fs.open(job.path, 'r');
      const header = Buffer.alloc(12);
      try { await file.read(header); } finally { await file.close(); }
      assert.equal(header.toString('ascii', 4, 8), 'ftyp');
      assert.equal((await getState()).jobs.length, ++countBeforeFallback);
      console.log('PASS YouTube player button saved a real MP4 in the desktop queue');
      await youtube.route(youtubeUrl, route => route.fulfill({
        contentType: 'text/html',
        body: '<title>YouTube navigation fixture</title><div id="movie_player">' +
          '<video width="420" height="240" controls></video></div>',
      }));
      await youtube.goto(youtubeUrl);
      const control = youtube.getByRole('button', {name: 'Download with FetchX', exact: true});
      await control.waitFor();
      await youtube.evaluate(() => {
        history.pushState(null, '', '/');
        document.dispatchEvent(new Event('yt-navigate-finish'));
      });
      await control.waitFor({state: 'hidden'});
      const id = new URL(youtubeUrl).searchParams.get('v');
      await youtube.evaluate(video => {
        history.pushState(null, '', '/shorts/' + video);
        document.dispatchEvent(new Event('yt-navigate-finish'));
      }, id);
      await control.waitFor();
      console.log('PASS YouTube button follows in-page navigation');
      await youtube.close();
    }

    const popup = await browser.context.newPage();
    await popup.goto(new URL('popup.html', browser.worker.url()).href);
    const quality = popup.getByRole('combobox', { name: /YouTube quality/ });
    assert.equal(await quality.inputValue(), '1080');
    await quality.selectOption('720');
    await until('the YouTube quality preference to save', () =>
      browser.worker.evaluate(async () => (await chrome.storage.local.get('youtubeQuality')).youtubeQuality === '720'));
    await popup.reload();
    assert.equal(await quality.inputValue(), '720');
    console.log('PASS YouTube quality selection persists in the extension');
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
