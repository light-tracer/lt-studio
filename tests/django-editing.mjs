import { prepareEditor } from './fixture.mjs';
import { launchStudio } from './launch.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { request } from 'playwright-core';
import assert from 'node:assert/strict';

// The parts of an editor's day that need no agent: drafts, undo, conflicts and publishing.
const dir = mkdtempSync(join(tmpdir(), 'studio-editing-'));
const path = prepareEditor(dir);
const back = resolve(process.env.LT_BACK || '../lt-back');
const django = spawn(
  process.env.LT_PYTHON || join(back, '.venv/bin/python'),
  ['tests/django_fixture.py', back, dir],
  { stdio: ['ignore', 'pipe', 'inherit'] },
);
let app, http;
try {
  const [line] = await Promise.race([
    once(createInterface({ input: django.stdout }), 'line'),
    once(django, 'exit').then(() => {
      throw Error('Django fixture exited');
    }),
  ]);
  const { url, session, peer } = JSON.parse(line);
  app = await launchStudio({ ...process.env, LT_STUDIO_HOME: dir, LT_STUDIO_URL: url });
  const page = await app.firstWindow();
  page.setDefaultTimeout(7500);
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.locator('.heading').first().waitFor();
  const cookies = [
    { name: 'sessionid', value: session, domain: '127.0.0.1', path: '/', expires: -1 },
  ].map((c) => ({ ...c, httpOnly: true, secure: false, sameSite: 'Lax' }));
  http = await request.newContext({ storageState: { cookies, origins: [] } });
  const click = (text) => page.getByRole('button', { name: text, exact: true }).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const status = (text) => page.locator('#status').getByText(text).waitFor();
  const toast = (text) => page.locator('#toast').getByText(text).waitFor();
  const frame = page.frameLocator('#paper iframe');
  const closed = () => page.locator('#server-dialog').waitFor({ state: 'hidden' });

  // The sample has nothing to send. Sign-in explains the wait and can be cancelled.
  assert.ok(await page.isDisabled('#save'));
  await page.keyboard.press('Control+s');
  await toast('no server draft');
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (address) => {
      globalThis.approval = address;
    };
  });
  await page.click('#articles');
  await click('Sign in with Light Tracer');
  await page.locator('#server-wait').getByText('Finish signing in in your browser').waitFor();
  await click('Cancel sign-in');
  await page.locator('#server-error').getByText('Sign-in cancelled').waitFor();
  await app.evaluate(() => (globalThis.approval = undefined));
  await click('Sign in with Light Tracer');
  const auth = await app.evaluate(async () => {
    while (!globalThis.approval) await new Promise((done) => setTimeout(done, 20));
    return globalThis.approval;
  });
  const form = await (await http.get(auth)).text();
  const csrfmiddlewaretoken = form.match(/name="csrfmiddlewaretoken" value="([^"]+)"/)[1];
  assert.ok((await http.post(auth, { form: { csrfmiddlewaretoken } })).ok());

  await field('Search articles').fill('nothing like this');
  await page.getByText('No articles match “nothing like this”.').waitFor();
  await click('Clear search');
  await page.locator('.articles button').filter({ hasText: 'Studio workspace' }).click();
  await closed();
  assert.equal(await page.locator('#article-name').textContent(), 'Studio workspace');
  await status('Draft r0 on the server · live');

  // Card fields join undo and can all be dropped at once.
  await page.click('[data-tab=Details]');
  await field('Tags').fill('first');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.localName), 'input');
  await status('Unsaved draft');
  await field('SEO title').fill('x'.repeat(61));
  await page.locator('.details .over').getByText('61 / 60').waitFor();
  await field('Description').fill('Second');
  await page.click('#undo');
  await toast('Undone: Edit description');
  assert.equal(await field('Description').inputValue(), '');
  await page.click('#undo');
  await page.click('#undo');
  assert.equal(await field('Tags').inputValue(), '');
  await status('Draft r0 on the server');
  await page.click('#redo');
  assert.equal(await field('Tags').inputValue(), 'first');
  await frame.locator('h1').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' mine');
  await page.keyboard.press('Enter');
  await click('Check for updates');
  await toast('Your unsaved edits are untouched');
  await click('Discard local edits');
  await frame.locator('h1').getByText('Studio workspace', { exact: true }).waitFor();
  assert.equal(await field('Tags').inputValue(), '');
  await page.click('#undo');
  await frame.locator('h1').getByText('Studio workspace mine').waitFor();
  assert.equal(await field('Tags').inputValue(), 'first');

  // A cover from disk uploads with the draft. Ctrl+S sends text that is still being typed.
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ filePaths: [file] });
  }, path);
  await click('Choose cover…');
  await page.waitForFunction(() => document.querySelector('.cover img').naturalWidth === 1600);
  await field('Description').fill('Card text');
  await page.keyboard.press('Control+s');
  await page.click('#confirm-cancel');
  await status('Unsaved draft');
  await page.keyboard.press('Control+s');
  await page.click('#confirm-ok');
  await status('Draft r1 on the server · r0 live');
  assert.match(await field('Cover address').inputValue(), /^\/media\/studio\//);
  await page.waitForFunction(() => document.querySelector('.cover img').naturalWidth === 1600);
  assert.ok(await page.isDisabled('#save'));

  // A colleague saves the same places. One field and one line need a decision.
  const headers = { Authorization: 'Bearer ' + peer };
  const id = (await (await http.get(url + '/api/studio/articles', { headers })).json()).articles[0].id;
  const article = url + '/api/studio/articles/' + id;
  const read = async () => (await http.get(article, { headers })).json();
  async function peerSaves(edit) {
    const { etag, fields } = await read();
    const res = await http.put(article, {
      headers: { ...headers, 'If-Match': etag },
      data: { fields: { ...fields, ...edit(fields) } },
    });
    assert.ok(res.ok());
  }
  assert.equal((await read()).fields.description, 'Card text');
  await peerSaves(({ contents }) => ({
    tags: 'peer',
    meta_title: 'Peer SEO',
    contents:
      contents.replace('workspace mine', 'workspace theirs') + '\n<p id="peer">Peer paragraph</p>',
  }));
  await field('Tags').fill('mine');
  await frame.locator('h1').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' again');
  await page.click('#save');
  const box = page.locator('.conflict');
  await box.getByText('Choose a version for 2 places').waitFor();
  const combine = page.getByRole('button', { name: 'Combine and check' });
  assert.ok(await combine.isDisabled());
  if (process.env.LT_CONFLICT_SHOT)
    await page.screenshot({ path: process.env.LT_CONFLICT_SHOT, scale: 'css' });
  await page.click('#server-close');
  await status('Conflict with r2');
  assert.ok(await field('Tags').isDisabled());
  await page.click('#save');
  await click('Choose all from server');
  await box.locator('fieldset').last().locator('[value=mine]').click();
  await combine.click();
  await closed();
  await frame.locator('h1').getByText('Studio workspace mine again').waitFor();
  await frame.locator('#peer').waitFor();
  assert.equal(await field('Tags').inputValue(), 'peer');
  assert.equal(await field('SEO title').inputValue(), 'Peer SEO');
  assert.equal((await read()).head, 2);

  // Publishing starts by saving, names what changes and is separate from taking a page down.
  await page.click('#publish');
  await click('Save draft and continue');
  await page.frameLocator('#workspace iframe').locator('#peer').waitFor();
  await field('Anyone with the link').check();
  await click('Publish r3…');
  await page.locator('#confirm-text').getByText('not listed in the blog').waitFor();
  await page.click('#confirm-ok');
  await status('Draft r3 on the server · live, unlisted');
  const open = async () => (await http.get(url + '/blog/studio-workspace/')).status();
  assert.equal(await open(), 200);
  await page.click('#publish');
  assert.ok(await page.getByRole('button', { name: 'r3 is live' }).isDisabled());
  await click('Remove from site…');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'confirm-cancel');
  await page.keyboard.press('Enter');
  assert.equal(await open(), 200);
  await click('Remove from site…');
  await page.click('#confirm-ok');
  await status('Draft r3 on the server · not public');
  assert.equal(await open(), 404);

  // Dropping one side of a conflict is undoable too.
  await peerSaves(() => ({ title: 'Peer title' }));
  await field('Title').fill('My title');
  await page.keyboard.press('Control+s');
  await click('Drop my edits…');
  await page.click('#confirm-ok');
  await status('Draft r4 on the server');
  assert.equal(await field('Title').inputValue(), 'Peer title');
  assert.equal(await page.locator('#article-name').textContent(), 'Peer title');
  await page.click('#undo');
  assert.equal(await field('Title').inputValue(), 'My title');

  // Keyboard and names for assistive technology.
  await page.locator('[data-tab=Details]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.getByRole('tab', { selected: true }).getAttribute('data-tab'), 'Code');
  const unnamed = await page.evaluate(() =>
    [...document.querySelectorAll('dialog')].filter(
      (d) => !document.getElementById(d.getAttribute('aria-labelledby')) && d.id !== 'server-dialog',
    ),
  );
  assert.equal(unnamed.length, 0);
  console.log('Editing: Django + Electron OK');
} finally {
  await http?.dispose();
  await app?.close();
  django.kill();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
