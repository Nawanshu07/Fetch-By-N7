// Windows E2E with an isolated queue, real HTTP transfers and a headless Chromium window.
// Set PLAYWRIGHT_MODULE to an installed playwright package and run node tests/desktop-queue.cjs.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

async function waitFor(description, check, timeout = 15000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline; ) {
    if (await check()) return;
    await sleep(150);
  }
  throw new Error('Timed out waiting for ' + description);
}

async function main() {
  const tempRoot = path.resolve(os.tmpdir());
  const work = await fs.mkdtemp(path.join(tempRoot, 'xdownload-desktop-e2e-'));
  const destination = path.join(work, 'downloads');
  await fs.mkdir(destination);
  const appRoot = path.resolve(process.env.XDOWNLOAD_APP_ROOT || path.join(__dirname, '..'));
  const reserve = http.createServer();
  const port = await listen(reserve);
  await new Promise(resolve => reserve.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const data = Buffer.from('Fetch by N7 queue verification.\r\n'.repeat(128 * 1024));
  let release = false;
  let allowRetry = false;
  const fixture = http.createServer(async (req, res) => {
    if (req.url === '/retry.txt' && !allowRetry) {
      res.writeHead(503).end();
      return;
    }
    const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = match ? Number(match[1]) : 0;
    const end = match && match[2] ? Number(match[2]) : data.length - 1;
    const headers = { 'Content-Length': end - start + 1, 'Content-Type': 'application/octet-stream',
      'Accept-Ranges': 'bytes', 'ETag': '"desktop-queue-fixture"' };
    if (match) headers['Content-Range'] = `bytes ${start}-${end}/${data.length}`;
    res.writeHead(match ? 206 : 200, headers);
    for (let i = start; i <= end && !res.destroyed; i += 32768) {
      res.write(data.subarray(i, Math.min(end + 1, i + 32768)));
      if (!release) await sleep(180);
    }
    res.end();
  });
  const fixtureBase = 'http://127.0.0.1:' + await listen(fixture);
  const browserErrors = [];
  const env = { ...process.env, XDOWNLOAD_NO_WINDOW: '1', XDOWNLOAD_PORT: String(port),
    XDOWNLOAD_DATA_DIR: path.join(work, 'data'), XDOWNLOAD_DOWNLOAD_DIR: destination };
  function startService() {
    return spawn(process.env.XDOWNLOAD_PYTHON || 'python', [path.join(appRoot, 'desktop/engine/app.py'), '--serve'],
      { env, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
  }
  let service = startService();
  let browser;
  const state = async () => (await fetch(base + '/api/state', { headers: { Connection: 'close' } })).json();
  async function hasStatus(name, status) {
    return (await state()).jobs.some(job => job.name === name && job.status === status);
  }
  try {
    await waitFor('service to start', () => fetch(base + '/api/health').then(r => r.ok).catch(() => false));
    browser = await chromium.launch({ channel: 'chromium', headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE });
    const oldProfile = await browser.newPage();
    await oldProfile.addInitScript(() => localStorage.setItem('theme', 'light'));
    await oldProfile.goto(base);
    assert.equal(await oldProfile.locator('html').getAttribute('data-theme'), 'dark');
    await oldProfile.close();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => browserErrors.push(error.message));
    await page.goto(base);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    assert.equal(await page.getByRole('heading', { name: 'Fetch by N7 Download Manager', exact: true }).count(), 1);
    assert.ok(await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].some(font => font.family === 'Inter' && font.status === 'loaded');
    }), 'Inter loads from the bundled assets');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('radio', { name: 'Light', exact: true }).check();
    await page.reload();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    if (process.env.XDOWNLOAD_QA_IMAGES) {
      await fs.mkdir(process.env.XDOWNLOAD_QA_IMAGES, {recursive: true});
      await page.screenshot({path: path.join(process.env.XDOWNLOAD_QA_IMAGES, 'settings-light.png')});
    }
    await page.getByRole('radio', { name: 'Dark', exact: true }).check();
    await page.getByRole('button', { name: 'All files', exact: true }).click();
    console.log('PASS dark mode by default and Light preference persists after reload');
    if (process.env.XDOWNLOAD_QA_IMAGES) {
      await page.getByText('Engine online').waitFor();
      await page.screenshot({path: path.join(process.env.XDOWNLOAD_QA_IMAGES, 'empty-dark.png')});
    }
    async function add(name) {
      await page.getByRole('button', { name: 'New download', exact: true }).first().click();
      await page.getByLabel('Download URL').fill(fixtureBase + '/' + name);
      await page.getByRole('button', { name: 'Start download', exact: true }).click();
    }
    await add('Remove-me.txt');
    await waitFor('running test download', () => hasStatus('Remove-me.txt', 'downloading'));
    await page.locator('.job-name').getByText('Remove-me.txt', {exact: true}).click();
    await page.getByRole('button', {name: 'Remove selected download'}).click();
    await page.getByRole('dialog', {name: 'Remove Remove-me.txt?'}).getByRole('button', {name: 'Remove'}).click();
    await waitFor('active job removed', async () => !(await state()).jobs.length);
    assert.deepEqual(await fs.readdir(destination), []);
    console.log('PASS removing an active download releases its partial file');
    await add('Zebra.txt');
    await add('Alpha.txt');
    await waitFor('two active transfers', async () => (await state()).jobs.filter(j => j.status === 'downloading' && j.speed > 0).length === 2);
    await waitFor('live speed and ETA', () => page.locator('.job-row').evaluateAll(rows =>
      rows.some(row => /\/s/.test(row.querySelector('.job-speed').textContent) &&
        /\d{2}:\d{2}/.test(row.querySelector('.job-eta').textContent) &&
        row.querySelector('.status-cell progress'))));
    if (process.env.XDOWNLOAD_QA_IMAGES) {
      await page.screenshot({path: path.join(process.env.XDOWNLOAD_QA_IMAGES, 'active-dark.png')});
    }
    const selectFile = name => page.locator('.job-name').getByText(name, {exact: true}).click();
    await page.getByRole('button', {name: 'Overview', exact: true}).first().click();
    await page.locator('#overview').waitFor();
    await page.locator('.header-actions [data-go="connections"]').click();
    await page.locator('#connections').waitFor();
    await page.locator('.header-actions [data-go="extension"]').click();
    await page.locator('#extension').waitFor();
    await page.getByRole('button', { name: 'All files', exact: true }).click();
    await page.getByRole('button', {name: 'Switch appearance'}).click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await page.getByRole('button', {name: 'Switch appearance'}).click();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(url => navigator.clipboard.writeText(url), fixtureBase + '/example.txt');
    await page.getByRole('button', {name: 'Add from clipboard'}).click();
    await waitFor('clipboard URL', async () => (await page.locator('#url').inputValue()).endsWith('/example.txt'));
    await page.locator('#add-dialog').getByRole('button', {name: 'Cancel'}).click();
    console.log('PASS overview, connections, extension setup, theme and clipboard actions');
    await selectFile('Alpha.txt');
    await page.getByRole('button', {name: 'Pause selected download'}).click();
    await waitFor('selected pause', () => hasStatus('Alpha.txt', 'paused'));
    assert.ok(await hasStatus('Zebra.txt', 'downloading'));
    await page.getByRole('button', {name: 'Resume selected download'}).click();
    await waitFor('selected resume', () => hasStatus('Alpha.txt', 'downloading'));
    await page.keyboard.press('Escape');
    await page.getByRole('button', {name: 'Pause all', exact: true}).waitFor();
    console.log('PASS toolbar selection targets one download and Escape restores bulk actions');
    await page.getByRole('button', { name: 'Pause Zebra.txt', exact: true }).click();
    await waitFor('row pause', () => hasStatus('Zebra.txt', 'paused'));
    assert.ok(await hasStatus('Alpha.txt', 'downloading'));
    await page.getByRole('button', { name: 'Resume Zebra.txt', exact: true }).click();
    await waitFor('row resume', () => hasStatus('Zebra.txt', 'downloading'));
    await page.getByRole('button', { name: 'Pause all', exact: true }).click();
    await waitFor('bulk pause', async () => (await state()).jobs.every(j => j.status === 'paused'));
    await waitFor('paused total', async () => (await page.locator('#paused-total').textContent()) === '2');
    console.log('PASS row pause/resume and bulk pause on real transfers');

    await page.getByRole('button', { name: 'Documents', exact: true }).click();
    assert.equal(await page.locator('.job-row').count(), 2);
    await page.getByRole('button', { name: 'Videos', exact: true }).click();
    assert.equal(await page.locator('.job-row').count(), 0);
    await page.getByRole('button', { name: 'All files', exact: true }).click();
    const sort = page.getByRole('combobox', { name: 'Sort downloads' });
    const sortNames = await sort.locator('option').allTextContents();
    const nameSort = sortNames.find(name => /name/i.test(name));
    assert.ok(nameSort, sortNames);
    await sort.selectOption({ label: nameSort });
    await waitFor('name sorting', async () => {
      const text = await page.locator('#job-list').innerText();
      return text.includes('Alpha.txt') && text.indexOf('Alpha.txt') < text.indexOf('Zebra.txt');
    });
    await page.getByRole('searchbox', { name: 'Search downloads' }).fill('Zebra');
    await waitFor('search filtering', async () => !(await page.locator('#job-list').innerText()).includes('Alpha.txt'));
    await page.getByRole('searchbox', { name: 'Search downloads' }).fill('');
    await page.getByRole('button', { name: 'Resume all', exact: true }).click();
    release = true;
    await waitFor('both downloads to complete', async () => (await state()).jobs.every(j => j.status === 'completed'));
    for (const name of ['Alpha.txt', 'Zebra.txt']) assert.ok((await fs.readFile(path.join(destination, name))).equals(data));
    console.log('PASS name sorting, search, bulk resume and byte-identical completed files');

    await add('retry.txt');
    await waitFor('failed transfer', () => hasStatus('retry.txt', 'failed'));
    await page.locator('summary').getByText('Unfinished', { exact: true }).click();
    await page.getByRole('button', { name: 'Failed', exact: true }).click();
    await waitFor('failed filter', async () => (await page.locator('#job-list').innerText()).includes('retry.txt'));
    assert.ok(!(await page.locator('#job-list').innerText()).includes('Zebra.txt'));
    allowRetry = true;
    await page.getByRole('button', { name: /Retry retry\.txt/i }).click();
    await waitFor('successful retry', () => hasStatus('retry.txt', 'completed'));
    assert.ok((await fs.readFile(path.join(destination, 'retry.txt'))).equals(data));
    console.log('PASS failed filter and retry after the origin recovered');

    await page.getByRole('button', { name: 'All files', exact: true }).click();
    for (const width of [1280, 860, 760, 550, 360]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 1, `Queue overflows by ${overflow}px at ${width}px`);
    }
    if (process.env.XDOWNLOAD_QA_IMAGES)
      await page.screenshot({path: path.join(process.env.XDOWNLOAD_QA_IMAGES, 'narrow-dark.png')});
    await page.getByRole('button', { name: 'Toggle navigation' }).click();
    await page.getByRole('button', { name: 'All files', exact: true }).click();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'main');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator('.job-name').getByText('Alpha.txt', {exact: true}).dblclick();
    await page.locator('#detail-dialog').getByRole('button', {name: 'Close'}).click();
    await selectFile('Alpha.txt');
    const remove = page.getByRole('button', {name: 'Remove selected download'});
    const folderAction = page.waitForRequest(req => req.url().endsWith('/folder'), {timeout: 3000});
    await page.route('**/api/jobs/*/folder', route => route.fulfill({json: {ok: true}}));
    await page.getByRole('button', {name: 'Open folder for Alpha.txt', exact: true}).first().click();
    assert.ok((await folderAction).url().includes((await state()).jobs.find(j => j.name === 'Alpha.txt').id));
    await remove.click();
    const single = page.getByRole('dialog', {name: 'Remove Alpha.txt?'});
    await single.getByRole('button', {name: 'Keep'}).click();
    assert.equal((await state()).jobs.length, 3);
    await page.keyboard.press('Delete');
    await single.getByRole('button', {name: 'Remove', exact: true}).click();
    await waitFor('selected removal', async () => (await state()).jobs.length === 2);
    assert.ok(await hasStatus('Zebra.txt', 'completed'));
    assert.ok(await hasStatus('retry.txt', 'completed'));
    assert.ok((await fs.readFile(path.join(destination, 'Alpha.txt'))).equals(data));
    console.log('PASS toolbar trash, Keep, keyboard Delete and selected file preservation');
    await page.getByRole('button', { name: 'Clear completed', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Clear completed downloads?' });
    await confirm.getByRole('button', { name: 'Keep' }).click();
    assert.equal((await state()).jobs.length, 2);
    await page.getByRole('button', { name: 'Clear completed', exact: true }).click();
    await confirm.getByRole('button', { name: 'Clear completed', exact: true }).click();
    await waitFor('clear completed history', async () => !(await state()).jobs.length);
    for (const name of ['Zebra.txt', 'Alpha.txt', 'retry.txt']) assert.ok((await fs.readFile(path.join(destination, name))).equals(data));
    console.log('PASS responsive queue, clear confirmation, and preserved files on disk');

    const newFolder = path.join(work, 'new-default');
    await fs.mkdir(newFolder);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.locator('#settings-folder').fill(newFolder);
    await page.getByLabel('Simultaneous downloads').fill('1');
    await page.getByRole('button', { name: 'Save settings', exact: true }).click();
    await waitFor('settings to save', async () => {
      const settings = await state();
      return settings.parallel === 1 && settings.downloadFolder === newFolder;
    });
    const firstExit = once(service, 'exit');
    service.kill();
    await firstExit;
    service = startService();
    await waitFor('service to restart', () => fetch(base + '/api/health').then(r => r.ok).catch(() => false));
    assert.equal((await state()).parallel, 1);
    assert.equal((await state()).downloadFolder, newFolder);
    await page.reload();
    release = false;
    await add('First.txt');
    await add('Second.txt');
    await waitFor('concurrency limit to apply', async () => {
      const jobs = (await state()).jobs;
      return jobs.some(j => j.status === 'downloading') && jobs.some(j => j.status === 'queued');
    });
    release = true;
    await waitFor('queued files to complete in new folder', async () => (await state()).jobs.every(j => j.status === 'completed'));
    for (const name of ['First.txt', 'Second.txt']) assert.ok((await fs.readFile(path.join(newFolder, name))).equals(data));
    console.log('PASS saved folder and transfer limit after service restart');
    assert.deepEqual(browserErrors, []);
  } finally {
    release = true;
    if (browser) await browser.close();
    if (service.exitCode === null && service.signalCode === null) {
      const exited = once(service, 'exit');
      service.kill();
      await exited;
    }
    fixture.closeAllConnections();
    await new Promise(resolve => fixture.close(resolve));
    assert.equal(path.dirname(work), tempRoot);
    assert.ok(path.basename(work).startsWith('xdownload-desktop-e2e-'));
    await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
