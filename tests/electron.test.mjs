import { prepareEditor, source as src } from './fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { launchStudio } from './launch.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
test('Electron edits the sample and shares undo, selection, assets and layout with a real MCP client', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lt-e2e-'));
  const path = prepareEditor(dir);
  const env = { ...process.env, LT_STUDIO_HOME: dir };
  const app = await launchStudio(env);
  const client = new Client({ name: 'test', version: '1' });
  try {
    const page = await app.firstWindow({ timeout: 8000 });
    const errors = [];
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    page.setDefaultTimeout(4500);
    await page.locator('.heading').first().waitFor();
    const frame = page.frameLocator('iframe');
    if (process.env.LT_WINDOW_SHOT) {
      await page.mouse.move(60, 50);
      await page.screenshot({ path: process.env.LT_WINDOW_SHOT, scale: 'css' });
    }
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: ['dist/mcp.js'], env }),
    );
    async function call(name, args = {}, fail = false) {
      const result = await client.callTool({ name, arguments: args });
      const text = result.content[0].text;
      if (fail) {
        assert.ok(result.isError, text.slice(0, 200));
        return text;
      }
      assert.ok(!result.isError, text.slice(0, 200));
      if (name === 'page_check') {
        assert.equal(result.content[1].type, 'image');
        assert.ok(result.content[1].data.length > 5000);
        if (process.env.LT_CHECK_SHOT)
          writeFileSync(process.env.LT_CHECK_SHOT, Buffer.from(result.content[1].data, 'base64'));
      }
      return JSON.parse(text);
    }
    assert.equal((await call('page_read', { format: 'html' })).html, src);
    const lead = frame.locator('p.lead a');
    await lead.click();
    const active = frame.locator('[data-lt-edit]');
    await active.waitFor();
    await active.fill('Render & Design');
    assert.match(
      await call(
        'page_apply',
        { label: 'stale', generation: 1, operations: [{ op: 'appendCSS', css: 'p{}' }] },
        true,
      ),
      /in progress/,
    );
    await page.keyboard.press('Enter');
    await active.waitFor({ state: 'detached' });
    const changed = await call('page_read', { format: 'html' });
    assert.equal(changed.html, src.replace('our editor</a>', 'Render &amp; Design</a>'));
    assert.equal((await call('dom_inspect')).node, changed.selection);
    await page.click('#undo');
    await frame.locator('p.lead a').getByText('our editor').waitFor();
    assert.equal((await call('page_read', { format: 'html' })).html, src);
    await frame.locator('h1').click();
    await active.fill('Discard me');
    await page.keyboard.press('Escape');
    assert.equal(await frame.locator('h1').innerText(), 'Studio workspace');
    const { node, generation, computed } = await call('dom_inspect', { selector: 'h1' });
    assert.ok(computed['font-size']);
    await page.click('[data-tab="Code"]');
    await page.getByText('No custom JavaScript in this article.').waitFor();
    assert.equal(await page.locator('#badge').textContent(), '');
    assert.equal(await page.locator('#sidebar pre').count(), 0);
    const original = await frame.locator('figure a').first().getAttribute('href');
    const operations = [
      {
        op: 'after',
        node,
        html: `<div data-compare style="--split:50%">
          <a href="${original}" target="_blank" title="Before edit"><img width="100" src="${original}"></a>
          <input type="range" value="50">
          <span>Before<span> edit</span></span>
        </div>`,
      },
      {
        op: 'after',
        node,
        html: '<div id="probe" onclick="return false"><code>abc</code></div><script>const marker = "<b>demo</b>";</script>',
      },
      { op: 'appendCSS', css: '#probe { color: red }' },
    ];
    assert.match(await call('page_apply', { label: 'stale', generation: 1, operations }, true), /Stale/);
    const r = await call('page_apply', { generation, label: 'Code probe', operations });
    assert.equal((await call('dom_inspect', { selector: '#probe' })).computed.color, 'rgb(255, 0, 0)');
    const changes = await call('page_diff');
    assert.equal(changes.audit[0].tags.length, 2);
    assert.ok(changes.patch.includes('id="probe"'));
    await page.click('#undo');
    assert.equal((await call('page_read', { format: 'html' })).html, src);
    await page.click('#redo');
    r.generation = (await call('page_read')).generation;
    await page.click('[data-tab="Code"]');
    await page.getByText('Code probe', { exact: false }).first().waitFor();
    assert.equal(await page.locator('#badge').textContent(), '2');
    assert.equal(await page.locator('.script-card').count(), 2);
    assert.equal(await page.locator('#sidebar script, #sidebar b').count(), 0);
    assert.equal(await page.locator('.script-card .hljs-keyword').last().textContent(), 'const');
    assert.ok(!(await page.locator('#sidebar').textContent()).includes('abc'));
    await page.locator('.script-card button').last().click();
    assert.equal(
      await page.locator('#script-source').textContent(),
      '<script>const marker = "<b>demo</b>";</script>',
    );
    await page.keyboard.press('Escape');
    if (process.env.LT_AUDIT_SHOT)
      await page.locator('aside').screenshot({ path: process.env.LT_AUDIT_SHOT, scale: 'css' });
    await page.getByText('View diff').click();
    assert.ok((await page.locator('#patch').textContent()).includes('id="probe"'));
    await page.click('#close-diff');
    const desktop = await call('page_check', { width: 1440, selector: 'h1' });
    assert.deepEqual(desktop.broken, []);
    assert.equal(desktop.overflow, 0);
    const check = await call('page_check', { width: 390, selector: 'h1' });
    assert.deepEqual(check.broken, []);
    assert.equal(check.width, 390);
    assert.equal(check.overflow, 0);
    const second = await call('dom_inspect', { selector: 'figure:nth-of-type(2) img' });
    await call('image_replace', { generation: r.generation, node: second.node, path });
    const img = await call('dom_inspect', { node: second.node });
    assert.ok(img.source.includes('/uploads/'));
    assert.ok(!img.source.includes('srcset'));
    await page.reload();
    await page.locator('.heading').first().waitFor();
    assert.equal((await call('dom_inspect', { node: second.node })).source, img.source);
    const hero = frame.locator('figure img').first();
    await hero.click();
    await page.getByText('Replace image…').waitFor();
    const alt = page.locator('#sidebar input');
    await alt.fill('Test panel');
    await alt.press('Enter');
    assert.equal(await hero.getAttribute('alt'), 'Test panel');
    await page.locator('#crumbs button').first().click();
    assert.equal((await call('dom_inspect')).lineage.at(-1).tag, 'figure');
    await page.click('#preview');
    await frame.locator('h1').click();
    assert.equal(await active.count(), 0);
    await page.click('#preview');
    await lead.click({ modifiers: ['Alt'] });
    assert.equal(await active.count(), 0);
    assert.equal((await call('dom_inspect')).lineage.at(-1).tag, 'a');
    await frame.locator('h1').click();
    await active.waitFor();
    await page.keyboard.press('End');
    await page.keyboard.type(' TEST');
    await page.keyboard.press('Enter');
    assert.ok((await call('page_read', { selector: 'h1' })).html.includes(' TEST'));
    await page.locator('body').press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.ok(!(await call('page_read', { selector: 'h1' })).html.includes(' TEST'));
    const beforeView = await call('page_read');
    const comparison = frame.locator('[data-compare]');
    const thumbnail = comparison.locator('img');
    const viewer = page.locator('#image-view');
    const image = viewer.locator('img');
    await comparison.locator('span span').click();
    assert.equal(await viewer.isVisible(), false);
    await comparison.locator('input').press('ArrowRight');
    assert.equal(await comparison.evaluate((el) => el.style.getPropertyValue('--split')), '51%');
    await thumbnail.click();
    await image.waitFor();
    assert.equal(await viewer.locator('strong').innerText(), 'Before edit');
    assert.equal(await image.evaluate((img) => new URL(img.src).pathname), original);
    assert.ok(await image.evaluate((img) => img.naturalWidth > img.width));
    await image.click();
    assert.ok(await image.evaluate((img) => img.naturalWidth === img.width));
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'hidden' });
    await thumbnail.click({ modifiers: ['Alt'] });
    assert.equal(await viewer.isVisible(), false);
    assert.equal((await call('dom_inspect')).lineage.at(-1).tag, 'img');
    await page.click('#preview');
    await thumbnail.click();
    await image.waitFor();
    await viewer.getByRole('button', { name: 'Close image' }).click();
    await hero.click();
    await image.waitFor();
    await page.keyboard.press('Escape');
    assert.equal((await call('page_read')).generation, beforeView.generation);
    assert.deepEqual(errors, []);
  } finally {
    await client.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
