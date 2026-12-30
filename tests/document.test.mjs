import test from 'node:test';
import assert from 'node:assert/strict';
import { source as src } from './fixture.mjs';
import { Article, initial, current, step, commit, auditChanges } from '../dist/document.js';
const doc = new Article(src);
const find = (tag) => [...doc.elements].find(([, n]) => n.tagName === tag)[0];
test('original bytes and two template markers survive preview and edits', () => {
  assert.equal(doc.render('<footer/>').split('<footer/>').length, 3);
  assert.equal(doc.apply([]), src);
  assert.equal(
    doc.apply([{ op: 'setText', node: find('p'), index: 0, text: 'Here & <there> ' }]),
    src.replace('With <a', 'Here &amp; &lt;there&gt; <a'),
  );
});
test('replacement keeps original formatting outside the image and changes the full-size link', () => {
  const asset = { url: '/uploads/new.png', width: 200, height: 100 };
  const next = doc.apply(doc.image(find('img'), asset, 'A "sample"'));
  assert.equal(next.split(asset.url).length, 3);
  assert.equal(next.split(' srcset=').length, 2);
  assert.ok(next.includes('alt="A &quot;sample&quot;" width="200" height="100"'));
  assert.equal(next.slice(next.indexOf('</figure>')), src.slice(src.indexOf('</figure>')));
});
test('one undo per transaction, stale writes fail even after undo, code is attributed', () => {
  const h = commit(
    initial(src),
    1,
    [
      { op: 'appendCSS', css: 'p{color:red}' },
      {
        op: 'after',
        node: find('h1'),
        html: '<code>abc</code><script>const x=1</script><button onclick="go()">Go</button>',
      },
    ],
    'MCP',
    'test',
  );
  assert.equal(auditChanges(h)[0].tags.length, 2);
  const undo = step(h, -1);
  assert.equal(current(undo), src);
  assert.deepEqual(auditChanges(undo), []);
  assert.throws(() => commit(undo, 1, [], 'MCP', 'late'), /Stale/);
  assert.equal(current(step(undo, 1)), current(h));
  assert.throws(
    () =>
      doc.apply([
        { op: 'replace', node: find('p'), html: 'ok' },
        { op: 'setAttribute', node: find('p'), name: 'id', value: 'p1' },
      ]),
    /Overlapping/,
  );
});
test('audit isolates executable JS from the article and inert examples', () => {
  assert.deepEqual(doc.scripts(), []);
  const base = initial(
    '<code>example</code><pre>&lt;script&gt;</pre><style>p{}</style><script type="application/ld+json">{}</script>',
  );
  const plain = commit(base, 1, [{ op: 'appendCSS', css: 'p{color:blue}' }], 'MCP', 'style only');
  assert.deepEqual(auditChanges(plain), []);
  const script = '<script type="module">const x = 5;</script>';
  const testSource =
    base.entries[0].source +
    '\n' +
    script +
    '<script src="/other.js"></script><a ONCLICK="run()" href="java&#115;cript:open()">link</a><iframe srcdoc="&lt;script&gt;fn()&lt;/script&gt;"></iframe>';
  const scripts = new Article(testSource).scripts();
  assert.deepEqual(
    scripts.map((s) => s.title),
    ['JS module', 'External script', 'a · onclick', 'a · href', 'srcdoc · Inline script'],
  );
  assert.equal(scripts[0].line, 2);
  const updated = commit(plain, 2, [{ op: 'replaceDocument', html: testSource }], 'MCP', 'add');
  const cleared = commit(updated, 3, [{ op: 'replaceDocument', html: current(base) }], 'MCP', 'remove');
  assert.equal(auditChanges(cleared)[0].removed.length, 5);
  assert.equal(auditChanges(cleared)[1].tags[0], script);
  assert.equal(auditChanges(cleared).length, 2);
});

test('Undo covers card and SEO fields together with the text', () => {
  const fields = { title: 'Old', tags: 'a', contents: '<p>1</p>' };
  const remote = { origin: 'x', base: { id: 1, fields }, fields };
  // The first entry comes from a history saved before metadata joined undo.
  const opened = { ...initial('<p>1</p>'), remote };
  const tagged = commit(opened, 1, [], 'You', 'Edit tags', { tags: 'b' });
  assert.equal(commit(tagged, 2, [], 'You', 'Edit tags', { tags: 'b' }), tagged);
  const text = commit(tagged, 2, [{ op: 'replaceDocument', html: '<p>2</p>' }], 'MCP', 'text');
  assert.equal(text.remote.fields.tags, 'b');
  const both = commit(text, 3, [{ op: 'replaceDocument', html: '<p>3</p>' }], 'You', 'both', {
    title: 'New',
  });
  const back = step(both, -1);
  const { title, tags } = back.remote.fields;
  assert.deepEqual([current(back), title, tags], ['<p>2</p>', 'Old', 'b']);
  assert.deepEqual([current(step(back, -1)), step(back, -1).remote.fields.tags], ['<p>1</p>', 'b']);
  assert.equal(step(tagged, -1).remote.fields.tags, 'a');
  assert.equal(step(step(tagged, -1), 1).remote.fields.tags, 'b');
});
