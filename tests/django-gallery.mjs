import { prepareEditor } from './fixture.mjs';
import { launchStudio } from './launch.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { request } from 'playwright-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'studio-gallery-'));
const path = prepareEditor(dir);
const back = resolve(process.env.LT_BACK || '../lt-back');
const django = spawn(
  process.env.LT_PYTHON || join(back, '.venv/bin/python'),
  ['tests/django_fixture.py', back, dir],
  { stdio: ['ignore', 'pipe', 'inherit'] },
);
let app, http;
const client = new Client({ name: 'studio-gallery-test', version: '1' });
try {
  const [line] = await Promise.race([
    once(createInterface({ input: django.stdout }), 'line'),
    once(django, 'exit').then(() => {
      throw Error('Django fixture exited');
    }),
  ]);
  const { url, session, peer, publisher } = JSON.parse(line);
  const env = { ...process.env, LT_STUDIO_HOME: dir, LT_STUDIO_URL: url };
  app = await launchStudio(env);
  const page = await app.firstWindow();
  page.setDefaultTimeout(7500);
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.locator('.heading').first().waitFor();
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ['dist/mcp.js'], env }),
  );
  async function call(name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    assert.ok(!res.isError, res.content[0].text.slice(0, 200));
    return { ...JSON.parse(res.content[0].text), image: res.content[1] };
  }
  const cookies = [{ name: 'sessionid', value: session, domain: '127.0.0.1', path: '/' }].map((c) => ({
    ...c,
    expires: -1,
    httpOnly: true,
    secure: false,
    sameSite: 'Lax',
  }));
  http = await request.newContext({ storageState: { cookies, origins: [] } });
  const live = async () => (await http.get(url + '/api/landing-gallery/')).json();
  const names = async () => (await live()).map((item) => item.name).join(' ');
  const click = (text) => page.getByRole('button', { name: text, exact: true }).click();
  const slides = () => page.locator('#gallery-grid strong').allTextContents();
  const status = page.locator('#gallery-status');
  const message = page.locator('#gallery-message');

  await assert.rejects(call('gallery_read'), /Sign in/);
  await assert.rejects(
    call('gallery_apply', { version: 1, label: 'x', operations: [{ op: 'remove', key: '1' }] }),
  );
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (address) => {
      globalThis.approval = address;
    };
  });
  await page.click('#gallery');
  await click('Sign in with Light Tracer');
  await message.getByText('Finish signing in').waitFor();
  const auth = await app.evaluate(async () => {
    while (!globalThis.approval) await new Promise((done) => setTimeout(done, 20));
    return globalThis.approval;
  });
  const form = await (await http.get(auth)).text();
  const csrfmiddlewaretoken = form.match(/name="csrfmiddlewaretoken" value="([^"]+)"/)[1];
  assert.ok((await http.post(auth, { form: { csrfmiddlewaretoken } })).ok());
  const card = (name) => page.locator('#gallery-grid li').filter({ hasText: name });
  await card('ring').waitFor();
  assert.deepEqual(await slides(), ['ring', 'watch', 'lamp']);
  assert.ok(await page.isDisabled('#gallery-publish'));
  await page.waitForFunction(() =>
    [...document.querySelectorAll('#gallery-grid img')].every((img) => img.naturalWidth),
  );

  // Text, keyboard order, drag and drop, removal and undo stay local.
  await card('ring').click();
  await page.locator('[data-field=alt]').fill('Gold ring on sand');
  // The click that leaves the field must still reach the next card.
  await card('watch').click();
  await status.getByText('Draft: 1 edited').waitFor();
  assert.equal(await page.locator('[data-field=name]').inputValue(), 'watch');
  await page.keyboard.press('Alt+ArrowRight');
  assert.deepEqual(await slides(), ['ring', 'lamp', 'watch']);
  assert.match(await page.evaluate(() => document.activeElement.textContent), /watch/);
  await card('watch').dragTo(card('ring'), { targetPosition: { x: 8, y: 40 } });
  assert.deepEqual(await slides(), ['watch', 'ring', 'lamp']);
  await card('lamp').click();
  await click('Remove');
  assert.deepEqual(await slides(), ['watch', 'ring']);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await slides(), ['watch', 'ring', 'lamp']);
  assert.equal(await names(), 'ring watch lamp');

  // The agent works on the same draft and cannot publish it.
  const read = await call('gallery_read');
  assert.equal(read.canPublish, true);
  assert.deepEqual(
    read.items.map((i) => i.name),
    ['watch', 'ring', 'lamp'],
  );
  assert.deepEqual(
    read.items.map((i) => i.needsAlt),
    [true, false, true],
  );
  const look = await call('gallery_image', { key: read.items[0].key });
  assert.equal(look.width, 1200);
  assert.equal(look.image.type, 'image');
  await page.locator('[data-field=alt]').fill('Unfinished');
  const operations = [
    { op: 'add', path, position: 1, name: 'Black slab', alt: 'A black slab' },
    { op: 'update', key: read.items[0].key, alt: 'Navy watch' },
  ];
  await assert.rejects(
    call('gallery_apply', { version: read.version, label: 'x', operations }),
    /Human edit/,
  );
  await page.locator('[data-field=alt]').fill('Gold ring on sand');
  const applied = await call('gallery_apply', { version: read.version, label: 'Add slab', operations });
  assert.equal(applied.changed, true);
  assert.equal(applied.unpublished.added.length, 1);
  assert.deepEqual(await slides(), ['Black slab', 'watch', 'ring', 'lamp']);
  await assert.rejects(
    call('gallery_apply', { version: read.version, label: 'x', operations }),
    /Stale/,
  );
  assert.ok(!(await client.listTools()).tools.some((tool) => /gallery.*publish/.test(tool.name)));
  assert.equal(await names(), 'ring watch lamp');
  if (process.env.LT_GALLERY_SHOT)
    await page.screenshot({ path: process.env.LT_GALLERY_SHOT, scale: 'css' });

  // Someone else edits the gallery. Publishing stops and merges.
  const api = url + '/api/studio/gallery';
  const other = await (await http.get(api, { headers: { Authorization: 'Bearer ' + peer } })).json();
  assert.equal(other.publisher, false);
  const change = (token) =>
    http.put(api, {
      headers: { Authorization: 'Bearer ' + token, 'If-Match': other.etag },
      data: {
        items: other.items.map(({ id, name, alt, description }) => ({
          id,
          name,
          alt: name === 'lamp' ? 'Lamp by a peer' : alt,
          description,
        })),
      },
    });
  assert.equal((await change(peer)).status(), 403);
  assert.ok((await change(publisher)).ok());
  await page.click('#gallery-publish');
  await assert.rejects(call('gallery_read'), /busy/);
  await page.click('#confirm-cancel');
  assert.equal(await names(), 'ring watch lamp');
  await page.click('#gallery-publish');
  await page.click('#confirm-ok');
  await message.getByText('Nothing was published').waitFor();
  assert.equal((await call('gallery_read')).items[3].alt, 'Lamp by a peer');
  await page.click('#gallery-publish');
  const warning = await page.locator('#confirm-text').textContent();
  await page.click('#confirm-ok');
  await message.getByText('The homepage gallery now has 4').waitFor();
  assert.match(warning, /1 added, 2 edited, order changed/);
  const published = await live();
  assert.deepEqual(
    published.map((i) => [i.name, i.alt]),
    [
      ['Black slab', 'A black slab'],
      ['watch', 'Navy watch'],
      ['ring', 'Gold ring on sand'],
      ['lamp', 'Lamp by a peer'],
    ],
  );
  assert.notEqual(published[0].thumbSrc, published[0].src);
  assert.ok((await http.get(published[0].thumbSrc)).ok());
  await status.getByText('No unpublished changes').waitFor();

  // Undo after publishing restores the previous gallery as a new draft.
  await page.click('#gallery-undo');
  assert.deepEqual(await slides(), ['ring', 'watch', 'lamp']);
  await status.getByText(/1 removed/).waitFor();
  await page.click('#gallery-close');
  assert.ok(await page.locator('#gallery').evaluate((el) => el.classList.contains('dirty')));
  await page.reload();
  await page.locator('.heading').first().waitFor();
  await page.click('#gallery');
  await status.getByText(/1 removed/).waitFor();
  await page.click('#gallery-discard');
  await page.click('#confirm-ok');
  await message.getByText('Draft discarded').waitFor();
  assert.deepEqual(await slides(), ['Black slab', 'watch', 'ring', 'lamp']);

  // Files from the picker, including a duplicate.
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ filePaths: [file] });
  }, path);
  await page.click('#gallery-add');
  await message.getByText('Added 1').waitFor();
  assert.equal((await slides()).at(-1), 'test');
  await page.click('#gallery-add');
  await message.getByText('already in the draft').waitFor();
  await page.click('#gallery-undo');

  // The file behind a slide opens in the browser and downloads unchanged.
  const about = page.locator('.gallery-file small');
  await card('ring').click();
  await about.getByText(/^PNG · 1200 × 800 · .+ · on the site now$/).waitFor();
  const file = (await call('gallery_read')).items.find((i) => i.name === 'ring').file;
  await app.evaluate(() => (globalThis.approval = undefined));
  await click('Open file');
  await page.waitForFunction(() => !document.querySelector('#gallery-dialog[aria-busy]'));
  assert.equal(await app.evaluate(() => globalThis.approval), file);
  const target = join(dir, 'downloaded.png');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async (_, options) => {
      globalThis.suggested = options.defaultPath;
      return { canceled: false, filePath };
    };
  }, target);
  await click('Download…');
  await message.getByText('Saved to').waitFor();
  const source = await (await http.get(file)).body();
  assert.ok(readFileSync(target).equals(source));
  assert.match(await app.evaluate(() => globalThis.suggested), /ring.*\.png$/);

  // WebP: compare, scale down, take it, undo it, publish it and still go back.
  const ready = () => page.waitForFunction(() => !document.querySelector('#webp-use').disabled);
  await click('Convert to WebP…');
  await ready();
  await assert.rejects(call('gallery_read'), /busy/);
  await page.click('#webp-cancel');
  await status.getByText('No unpublished changes').waitFor();
  await click('Convert to WebP…');
  await ready();
  await page.locator('#webp-size').selectOption('custom');
  await page.locator('#webp-width').fill('600');
  await page.locator('#webp-quality').fill('70');
  await page.locator('#webp-stats').getByText('600 × 400 instead of 1200 × 800').waitFor();
  await page.click('#webp-use');
  await message.getByText('WebP is in the draft').waitFor();
  await about.getByText(/^WEBP · 600 × 400 · .+ · not published yet$/).waitFor();
  await page.click('#gallery-undo');
  await status.getByText('No unpublished changes').waitFor();
  await page.click('#gallery-redo');
  await page.click('#gallery-publish');
  await page.click('#confirm-ok');
  await message.getByText('The homepage gallery now has 4').waitFor();
  const converted = (await live()).find((i) => i.name === 'ring');
  assert.match(converted.src, /\.webp$/);
  assert.equal(converted.alt, 'Gold ring on sand');
  await page.reload();
  await page.locator('.heading').first().waitFor();
  await page.click('#gallery');
  await card('ring').click();
  await click('Return original PNG');
  await about.getByText(/^PNG · 1200 × 800/).waitFor();
  assert.equal((await call('gallery_read')).items.find((i) => i.name === 'ring').file, file);

  // The agent has the same conversion and the same way back.
  let state = await call('gallery_read');
  const { key } = state.items.find((i) => i.name === 'watch');
  const preview = await call('gallery_webp', {
    version: state.version,
    key,
    quality: 60,
    preview: true,
  });
  assert.deepEqual([preview.applied, preview.to.width, preview.image.type], [false, 1200, 'image']);
  assert.equal((await call('gallery_read')).version, state.version);
  const webp = await call('gallery_webp', { version: state.version, key, width: 800 });
  assert.deepEqual([webp.to.width, webp.to.height], [800, 533]);
  await assert.rejects(call('gallery_webp', { version: state.version, key }), /Stale/);
  state = await call('gallery_read');
  assert.equal(state.items.find((i) => i.name === 'watch').original, 'PNG');
  await call('gallery_apply', {
    version: state.version,
    label: 'Return the original',
    operations: [{ op: 'return', key: webp.key }],
  });
  assert.ok((await call('gallery_read')).items.some((i) => i.key === key));
  console.log('Gallery: Django + Electron + MCP OK');
} finally {
  await client.close();
  await http?.dispose();
  await app?.close();
  django.kill();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
