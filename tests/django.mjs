import { prepareEditor, source } from './fixture.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { request } from 'playwright-core';
import { launchStudio } from './launch.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
const dir = mkdtempSync(join(tmpdir(), 'studio-live-'));
const path = prepareEditor(dir);
const back = resolve(process.env.LT_BACK || '../lt-back');
const django = spawn(
  process.env.LT_PYTHON || join(back, '.venv/bin/python'),
  ['tests/django_fixture.py', back, dir],
  { stdio: ['ignore', 'pipe', 'inherit'] },
);
let app, http;
const client = new Client({ name: 'studio-django-test', version: '1' });
try {
  const reader = createInterface({ input: django.stdout });
  const [line] = await Promise.race([
    once(reader, 'line'),
    once(django, 'exit').then(() => {
      throw Error('Django fixture exited');
    }),
  ]);
  const { url, session, peer } = JSON.parse(line);
  const env = { ...process.env, LT_STUDIO_HOME: dir, LT_STUDIO_URL: url };
  async function launch() {
    await app?.close();
    app = await launchStudio(env);
    const page = await app.firstWindow();
    page.setDefaultTimeout(7500);
    page.on('pageerror', console.error);
    await page.locator('.heading').first().waitFor();
    return page;
  }
  let page = await launch();
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ['dist/mcp.js'], env }),
  );
  async function call(name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    assert.ok(!res.isError, res.content[0].text.slice(0, 150));
    return JSON.parse(res.content[0].text);
  }
  // Intercept the external launch in the test only. Follow the real browser flow
  // with a test-only cookie in the disposable SQLite fixture.
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url) => {
      globalThis.approval = url;
    };
  });
  const click = (text) => page.getByRole('button', { name: text, exact: true }).click();
  await page.click('#articles');
  await click('Sign in with Light Tracer');
  const auth = await app.evaluate(() => globalThis.approval);
  http = await request.newContext({
    storageState: {
      cookies: [
        {
          name: 'sessionid',
          value: session,
          domain: '127.0.0.1',
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: false,
          sameSite: 'Lax',
        },
      ],
      origins: [],
    },
  });
  const form = await (await http.get(auth)).text();
  const csrfmiddlewaretoken = form.match(/name="csrfmiddlewaretoken" value="([^"]+)"/)[1];
  const approval = await http.post(auth, { form: { csrfmiddlewaretoken } });
  assert.ok(approval.ok());
  await page.locator('.articles button').first().waitFor();
  const credentials = () => readdirSync(dir).filter((name) => /^session-.*\.bin$/.test(name));
  const persistent = await app.evaluate(
    async ({ safeStorage }) =>
      !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') &&
      (await safeStorage.isAsyncEncryptionAvailable()),
  );
  if (process.platform === 'darwin') assert.ok(persistent);
  if (persistent) {
    assert.equal(credentials().length, 1);
    const file = join(dir, credentials()[0]);
    const encrypted = readFileSync(file);
    assert.ok(!encrypted.includes('refresh'));
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    page = await launch();
    await page.click('#articles');
    await page.locator('.articles button').first().waitFor();
    assert.ok(!readFileSync(file).equals(encrypted));
  } else {
    assert.equal(credentials().length, 0);
    await page.getByText(/Secure storage unavailable/).waitFor();
  }
  await page.locator('.articles button').first().click();
  await page.locator('#server-dialog').waitFor({ state: 'hidden' });
  const first = await call('dom_inspect', { selector: 'figure:first-of-type' });
  await call('page_apply', {
    generation: first.generation,
    label: 'Caption',
    operations: [{ op: 'append', node: first.node, html: '<figcaption>Test caption</figcaption>' }],
  });
  await page.click('[data-tab=Details]');
  await page.getByLabel('Tags', { exact: true }).fill('news');
  await page.click('#save');
  await page.locator('#confirm').getByText('legacy web editor').waitFor();
  await page.click('#confirm-ok');
  await page.locator('#status').getByText('Draft r1 on the server · r0 live').waitFor();
  const publicPage = () => http.get(url + '/blog/studio-workspace/').then((r) => r.text());
  assert.ok(!(await publicPage()).includes('Test caption'));
  assert.equal((await call('page_read')).server.metadata.tags, 'news');
  await page.click('#publish');
  async function checkPreviewImage(selector) {
    const frame = page.frameLocator(selector);
    await frame.locator('figure a img[src*="test.png"]').first().click();
    const image = page.locator('#image-view img');
    await image.waitFor();
    assert.match(await image.getAttribute('src'), /test.*png/);
    await page.keyboard.press('Escape');
    await image.waitFor({ state: 'hidden' });
    assert.ok(await page.locator(selector).isVisible());
  }
  await page.frameLocator('#workspace iframe').getByText('Test caption').waitFor();
  await checkPreviewImage('#workspace iframe');
  await click('Publish r1…');
  await page.locator('#confirm').getByText('switches from r0 to r1').waitFor();
  await page.click('#confirm-ok');
  await page.locator('#status').getByText('Draft r1 on the server · live').waitFor();
  assert.ok((await publicPage()).includes('Test caption'));
  await page.click('#articles');
  await click('New article');
  await page.locator('#workspace').getByLabel('Title', { exact: true }).fill('Fresh post');
  await click('Create private draft');
  assert.equal((await http.get(url + '/blog/fresh-post/')).status(), 404);
  const fresh = await call('page_read');
  assert.equal(fresh.server.slug, 'fresh-post');
  const peerURL = url + '/api/studio/articles/' + fresh.server.id;
  const headers = { Authorization: 'Bearer ' + peer };
  const other = await (await http.get(peerURL, { headers })).json();
  const peerSave = await http.put(peerURL, {
    headers: { ...headers, 'If-Match': other.etag },
    data: { fields: { ...other.fields, title: 'Updated by peer' } },
  });
  assert.ok(peerSave.ok());
  const updated = await call('page_apply', {
    generation: fresh.generation,
    label: 'Rewrite',
    operations: [{ op: 'replaceDocument', html: '<h1>Draft text</h1>' }],
  });
  await assert.rejects(
    call('page_save', { articleId: fresh.server.id, generation: updated.generation }),
    /conflict/,
  );
  const conflict = await call('page_conflict');
  assert.equal(conflict.remote.title, 'Updated by peer');
  assert.equal(conflict.base.title, 'Fresh post');
  assert.equal(conflict.local.contents, '<h1>Draft text</h1>');
  const merged = await call('page_resolve', {
    articleId: fresh.server.id,
    generation: conflict.generation,
    fields: { ...conflict.remote, contents: conflict.local.contents },
  });
  const image = await call('asset_import', { path });
  const version = await call('page_apply', {
    generation: merged.generation,
    label: 'Picture',
    operations: [{ op: 'after', node: 'e0', html: '<img alt="sample" src="' + image.url + '">' }],
  });
  await call('page_save', { articleId: fresh.server.id, generation: version.generation });
  const saved = await call('page_read', { format: 'html' });
  assert.equal(saved.server.head, 3);
  assert.equal(saved.server.metadata.title, 'Updated by peer');
  assert.ok(saved.html.includes('/media/studio/'));
  assert.equal((await call('page_check', { width: 390 })).broken.length, 0);
  const assetPath = saved.html.match(/src="([^"]+)"/)[1];
  assert.equal((await http.get(url + assetPath)).status(), 404);
  await assert.rejects(
    call('page_metadata', { articleId: fresh.server.id, generation: saved.generation, metadata: {} }),
    /at least one metadata field/,
  );
  await assert.rejects(
    call('page_metadata', {
      articleId: fresh.server.id,
      generation: saved.generation,
      metadata: { title: '   ' },
    }),
    /Title is required/,
  );
  const metaUpdated = await call('page_metadata', {
    articleId: fresh.server.id,
    generation: saved.generation,
    metadata: {
      meta_title: 'Fresh post SEO title',
      meta_description: 'Concise SEO description updated via MCP.',
    },
  });
  assert.equal(metaUpdated.changed, true);
  assert.deepEqual(metaUpdated.updated.sort(), ['meta_description', 'meta_title']);
  assert.equal(metaUpdated.server.dirty, true);
  assert.equal(metaUpdated.server.metadata.meta_description, 'Concise SEO description updated via MCP.');
  const metaNoop = await call('page_metadata', {
    articleId: fresh.server.id,
    generation: metaUpdated.generation,
    metadata: { meta_description: 'Concise SEO description updated via MCP.' },
  });
  assert.equal(metaNoop.changed, false);
  assert.equal(metaNoop.generation, metaUpdated.generation);
  const metaSaved = await call('page_save', {
    articleId: fresh.server.id,
    generation: metaUpdated.generation,
  });
  assert.equal(metaSaved.server.head, 4);
  assert.equal(metaSaved.server.dirty, false);
  assert.equal(metaSaved.server.metadata.meta_title, 'Fresh post SEO title');
  assert.equal(metaSaved.server.metadata.meta_description, 'Concise SEO description updated via MCP.');
  const metaRev = await call('page_revision', { articleId: fresh.server.id, revision: 4 });
  assert.equal(metaRev.fields.meta_description, 'Concise SEO description updated via MCP.');
  await page.click('#articles');
  await page.locator('.articles button').filter({ hasText: 'Studio workspace' }).click();
  await page.locator('#server-dialog').waitFor({ state: 'hidden' });
  assert.ok((await call('page_read', { format: 'html' })).html.includes('Test caption'));
  // r1 is published, r0 is the original article. Exercise the same revision
  // endpoints through both Electron and the real stdio client.
  const original = await call('page_read');
  const articleId = original.server.id;
  const list = await call('page_history', { articleId });
  assert.deepEqual(
    list.revisions.map((r) => r.number),
    [1, 0],
  );
  assert.equal(list.revisions[0].author, 'studio-test');
  assert.equal(list.live, 1);
  const old = await call('page_revision', { articleId, revision: 0 });
  assert.equal(old.fields.contents, source);
  const diff = await call('page_revision_diff', { articleId, from: 0, to: 1 });
  assert.match(diff.patch, /\+.*<figcaption>Test caption/);
  assert.match(diff.patch, /\+news/);
  assert.deepEqual(diff.changed.sort(), ['contents', 'tags']);
  await assert.rejects(
    call('page_revision', { articleId: fresh.server.id, revision: 1 }),
    /Wrong server article/,
  );
  await assert.rejects(
    call('page_restore', { articleId, generation: original.generation - 1, revision: 0 }),
    /Stale generation/,
  );

  await page.click('[data-tab=History]');
  const row = (n) => page.locator('[data-revision="' + n + '"]');
  await row(1).waitFor();
  assert.match(await row(1).innerText(), /Live/);
  await row(0).click();
  const view = page.locator('#revision-view');
  const restore = view.getByRole('button', { name: 'Restore as draft' });
  await page.frameLocator('#revision-view iframe').locator('.topics').waitFor();
  await checkPreviewImage('#revision-view iframe');
  await view.getByText('Source', { exact: true }).click();
  await view.locator('pre').last().waitFor();
  assert.equal(await view.locator('pre').last().textContent(), old.fields.contents);
  await view.getByText('Diff', { exact: true }).click();
  await view.locator('.hljs-deletion').first().waitFor();
  assert.match(await view.locator('pre').last().textContent(), /-.*<figcaption>Test caption/);
  assert.match(
    await view
      .locator('mark')
      .allTextContents()
      .then((parts) => parts.join('')),
    /Test caption/,
  );
  await restore.click();
  await page.click('#confirm-cancel');
  assert.equal((await call('page_read')).server.head, 1);
  await restore.click();
  await page.click('#confirm-ok');
  await row(2).waitFor();
  const restored = await call('page_read', { format: 'html' });
  assert.equal(restored.server.head, 2);
  assert.equal(restored.server.live, 1);
  assert.equal(restored.html, old.fields.contents);
  assert.equal(restored.server.metadata.tags, old.fields.tags);
  assert.ok((await publicPage()).includes('Test caption'));

  const mcpRestore = await call('page_restore', {
    articleId,
    generation: restored.generation,
    revision: 1,
  });
  assert.equal(mcpRestore.server.head, 3);
  assert.equal(mcpRestore.server.live, 1);
  assert.equal(mcpRestore.server.dirty, false);
  assert.equal(mcpRestore.server.metadata.tags, 'news');
  await row(3).waitFor();
  await row(2).click();
  await view.getByText('Diff', { exact: true }).click();
  await view.locator('select').selectOption('0');
  await view.getByText(/identical content/).waitFor();
  await view.locator('select').selectOption('3');
  await view.locator('.hljs-deletion').first().waitFor();
  if (process.env.LT_HISTORY_SHOT)
    await page.screenshot({ path: process.env.LT_HISTORY_SHOT, scale: 'css' });
  await view.locator('[title=Close]').click();
  const local = await call('page_apply', {
    generation: mcpRestore.generation,
    label: 'Local edit',
    operations: [{ op: 'replaceDocument', html: '<h1>Local only</h1>' }],
  });
  await assert.rejects(
    call('page_restore', { articleId, generation: local.generation, revision: 0 }),
    /Save local changes/,
  );
  await row(0).click();
  await view.getByText(/Save local changes/).waitFor();
  assert.ok(await restore.isDisabled());
  await view.locator('[title=Close]').click();
  await page.click('#undo');
  await row(3).waitFor();
  const clean = await call('page_read');
  assert.equal(clean.server.dirty, false);
  const articleURL = url + '/api/studio/articles/' + articleId;
  const latest = await (await http.get(articleURL, { headers })).json();
  const change = await http.put(articleURL, {
    headers: { ...headers, 'If-Match': latest.etag },
    data: { fields: { ...latest.fields, title: 'Peer saves before restore' } },
  });
  assert.ok(change.ok());
  await assert.rejects(
    call('page_restore', { articleId, generation: clean.generation, revision: 0 }),
    /conflict/,
  );
  assert.equal((await call('page_conflict')).remoteHead, 4);
  assert.equal((await call('page_history', { articleId })).head, 4);
  assert.ok((await publicPage()).includes('Test caption'));
  await page.click('#articles');
  await click('Sign out');
  await page.getByText('Sign in with Light Tracer', { exact: true }).waitFor();
  assert.equal(credentials().length, 0);
  page = await launch();
  await page.click('#articles');
  await page.getByText('Sign in with Light Tracer', { exact: true }).waitFor();
  console.log('Django + Electron + MCP OK');
} finally {
  await client.close();
  await http?.dispose();
  await app?.close();
  django.kill();
  rmSync(dir, { recursive: true, force: true });
}
