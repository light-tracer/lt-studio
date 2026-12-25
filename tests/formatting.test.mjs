import test from 'node:test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { launchStudio } from './launch.mjs';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareEditor, source as sample } from './fixture.mjs';

test('selection toolbar, shortcuts and nested link controls work in Chromium', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lt-inline-'));
  const original = sample
    .replace(
      '<a href="#intro"><strong>Introduction</strong></a>',
      '<strong><em><a href="#intro">Introduction</a></em></strong>',
    )
    .replace('<strong>Editing tools</strong>', '<strong><em>Editing tools</em></strong>');
  prepareEditor(dir, original);
  const app = await launchStudio({ ...process.env, LT_STUDIO_HOME: dir });
  let page;
  try {
    page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', (err) => {
      errors.push(err.message);
      console.error(err.message);
    });
    page.setDefaultTimeout(4000);
    await page.locator('.heading').first().waitFor();
    const f = page.frameLocator('iframe');
    const item = f.locator('.topics li').nth(1);
    const bar = page.locator('#format');
    const shortcut = process.platform === 'darwin' ? 'Meta+' : 'Control+';
    const state = () => JSON.parse(readFileSync(join(dir, 'history.json'), 'utf8'));
    const source = () => state().entries[state().cursor].source;
    async function ready() {
      await page.waitForFunction(() => !document.querySelector('#undo').disabled);
    }
    async function selectWord() {
      const run = item.locator('[data-lt-edit]');
      await run.evaluate((el) => {
        const i = el.textContent.indexOf('Light Tracer');
        const r = el.ownerDocument.createRange();
        r.setStart(el.firstChild, i);
        r.setEnd(el.firstChild, i + 12);
        const sel = el.ownerDocument.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      });
      await bar.waitFor();
    }
    await item.scrollIntoViewIfNeeded();
    await item.click({ position: { x: 315, y: 10 } });
    await selectWord();
    if (process.env.LT_FORMAT_SHOT)
      await page.screenshot({ path: process.env.LT_FORMAT_SHOT, scale: 'css' });
    await page.click('[data-format="strong"]');
    await ready();
    await item.locator('strong').getByText('Light Tracer', { exact: true }).waitFor();
    const before = original.indexOf('make working in Light Tracer');
    assert.equal(
      source(),
      original.slice(0, before) +
        original.slice(before).replace('Light Tracer', '<strong>Light Tracer</strong>'),
    );
    await page.keyboard.press(shortcut + 'i');
    await item.locator('strong em').getByText('Light Tracer', { exact: true }).waitFor();
    await ready();
    await page.click('[data-format="a"]');
    await page.fill('#link-address', 'https://example.test/?x=1&y=2');
    await page.keyboard.press('Enter');
    await item.locator('strong em a').waitFor();
    await ready();
    assert.equal(
      await item.locator('strong em a').getAttribute('href'),
      'https://example.test/?x=1&y=2',
    );
    assert.equal(await bar.locator('[aria-pressed=true]').count(), 3);
    await page.click('[data-format="code"]');
    await item.locator('code').waitFor();
    await ready();
    await page.click('#clear');
    await ready();
    assert.equal(source(), original);
    await page.click('[data-tab=Inspect]');
    const nested = item.locator('a strong em');
    const box = await nested.boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 2, y);
    await page.mouse.down();
    // Send raw moves to Chromium to avoid Playwright's drag interception in the sandboxed iframe.
    const cdp = await page.context().newCDPSession(page);
    for (let i = 1; i <= 5; i++)
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: box.x + 2 + ((box.width - 4) * i) / 5,
        y,
        button: 'left',
        buttons: 1,
      });
    await cdp.detach();
    await page.mouse.up();
    await bar.locator('#clear').waitFor();
    assert.equal(await bar.locator('[aria-pressed=true]').count(), 3);
    await page.click('[data-format="a"]');
    assert.equal(await page.inputValue('#link-address'), '#tools');
    await page.keyboard.press('Escape');
    await nested.click();
    const link = page.locator('#sidebar input');
    assert.equal(await link.inputValue(), '#tools');
    await link.fill('#another');
    await link.press('Enter');
    assert.equal(await item.locator('a').getAttribute('href'), '#another');
    await item.locator('em').click();
    await page.locator('.inline-controls').getByText('Remove bold').click();
    await ready();
    assert.equal(await item.locator('a em').innerText(), 'Editing tools');
    assert.equal(await link.inputValue(), '#another');
    await page.locator('.inline-controls').getByText('Unlink').click();
    await ready();
    assert.equal(await item.locator('a').count(), 0);
    assert.equal(await item.locator('em').innerText(), 'Editing tools');
    await page.click('#undo');
    await item.locator('a em').waitFor();
    await ready();
    await item.click({ position: { x: 315, y: 10 } });
    await selectWord();
    await page.keyboard.press(shortcut + 'b');
    await item.locator('strong').getByText('Light Tracer', { exact: true }).waitFor();
    await ready();
    await page.keyboard.press(shortcut + 'b');
    await ready();
    assert.equal(await item.locator('strong').count(), 0);
    const first = f.locator('.topics li').first();
    await first.locator('strong em a').click();
    assert.equal(await link.inputValue(), '#intro');
    assert.equal(await page.locator('.inline-controls button').count(), 3);
    await page.locator('.inline-controls').getByText('Remove italic').click();
    await ready();
    assert.equal(await first.locator('strong > a').innerText(), 'Introduction');
    assert.equal(await link.inputValue(), '#intro');
    assert.deepEqual(errors, []);
  } catch (e) {
    if (page) await page.screenshot({ path: join(tmpdir(), 'lt-format-fail.png'), scale: 'css' });
    throw e;
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bold, undo and redo keep the article at the same scroll position throughout the edit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lt-scroll-'));
  const image = prepareEditor(
    dir,
    '<h1>Long article</h1><div style="height:3000px"></div>' +
      '<p id="target">Selected text</p><div style="height:3000px"></div>' +
      '<img src="/media/slow.png">',
  );
  const png = readFileSync(image);
  const server = createServer((_, res) => {
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
    setTimeout(() => res.end(png), 350);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let app;
  try {
    app = await launchStudio({
      ...process.env,
      LT_STUDIO_HOME: dir,
      LT_STUDIO_URL: 'http://127.0.0.1:' + server.address().port,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(5000);
    await page.locator('.heading').first().waitFor();
    const start = await page.evaluate(() => {
      const frame = document.querySelector('iframe');
      const target = frame.contentDocument.querySelector('#target');
      target.scrollIntoView({ block: 'center' });
      frame.contentWindow.focus();
      frame.contentWindow.getSelection().selectAllChildren(target);
      window.positions = new Set();
      window.tracker = setInterval(() => window.positions.add(frame.contentWindow.scrollY), 16);
      return frame.contentWindow.scrollY;
    });
    assert.ok(start > 1000);
    await page.click('[data-format="strong"]');
    await page.locator('#undo:enabled').waitFor();
    await page.frameLocator('iframe').locator('#target strong').waitFor();
    await page.click('#undo');
    await page.locator('#redo:enabled').waitFor();
    await page.click('#redo');
    await page.locator('#undo:enabled').waitFor();
    const positions = await page.evaluate(() => {
      clearInterval(window.tracker);
      window.positions.add(document.querySelector('iframe').contentWindow.scrollY);
      return [...window.positions];
    });
    assert.deepEqual(positions, [start]);
  } finally {
    await app?.close();
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
