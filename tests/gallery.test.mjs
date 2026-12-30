import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adoptPublished,
  applyGallery,
  describeChanges,
  galleryChanges,
  mergeGallery,
  needsAlt,
  titleOf,
} from '../dist/gallery.js';

const item = (id, text = {}) => ({
  key: String(id),
  id,
  name: 'image ' + id,
  alt: 'Alt ' + id,
  description: '',
  src: '/media/' + id + '.png',
  thumb: '/media/' + id + '_t.png',
  ...text,
});
const base = [1, 2, 3, 4].map((id) => item(id));
const order = (items) => items.map((i) => i.key).join(' ');
const url = '/uploads/' + 'a'.repeat(64) + '.png';

test('gallery operations run in order and fail without a partial result', () => {
  const next = applyGallery(base, [
    { op: 'add', url, name: 'ring', alt: ' A ring ', position: 1 },
    { op: 'move', key: '4', position: 2 },
    { op: 'remove', key: '2' },
    { op: 'update', key: '3', description: 'By Hans' },
  ]);
  assert.equal(order(next), 'new-aaaaaaaaaaaa 4 1 3');
  assert.equal(next[0].alt, 'A ring');
  assert.equal(describeChanges(base, next), '1 added, 1 removed, 1 edited, order changed');
  assert.equal(order(base), '1 2 3 4');
  const replaced = applyGallery(base, [{ op: 'replace', key: '2', url, name: 'x' }]);
  assert.deepEqual([replaced[1].id, replaced[1].alt, replaced[1].src], [null, 'Alt 2', url]);
  for (const [operation, error] of [
    [{ op: 'move', key: '1', position: 5 }, /Position/],
    [{ op: 'update', key: '9', alt: '' }, /No gallery image/],
    [{ op: 'update', key: '1', name: ' ' }, /Name is required/],
    [{ op: 'update', key: '1', alt: 'x'.repeat(151) }, /150/],
    [{ op: 'add', url: '/uploads/a.gif', name: 'a' }, /JPEG/],
  ])
    assert.throws(() => applyGallery(base, [operation]), error);
  assert.throws(() => applyGallery([base[0]], [{ op: 'remove', key: '1' }]), /at least one/);
  assert.throws(() => applyGallery(next, [{ op: 'add', url, name: 'again' }]), /already/);
});

test('names from files and repeated names do not count as alt text', () => {
  assert.equal(titleOf('C:\\renders\\gold ring.v2.png'), 'gold ring.v2');
  assert.ok(needsAlt(item(1, { name: 'watch', alt: 'watch' })));
  assert.ok(!needsAlt(base[0]));
});

test('server changes merge into a draft and local edits win', () => {
  const mine = [base[0], item(2, { alt: 'Mine' }), base[3]]; // Removed 3, edited 2.
  const theirs = [
    base[3],
    item(5),
    item(2, { alt: 'Theirs', description: 'Theirs' }),
    item(3, { alt: 'Edited there' }),
  ]; // Reordered, added 5, removed 1.
  const merged = mergeGallery(base, mine, theirs);
  assert.equal(order(merged), '4 5 2');
  assert.deepEqual([merged[2].alt, merged[2].description], ['Mine', 'Theirs']);
  assert.deepEqual(galleryChanges(theirs, merged), {
    added: [],
    removed: ['3'],
    edited: ['2'],
    reordered: false,
  });
  // A local order survives additions from the server.
  assert.equal(order(mergeGallery(base, [...base].reverse(), [...base, item(5)])), '4 5 3 2 1');
  // Local additions stay beside their neighbour, text edits survive a remote removal.
  const added = applyGallery(base, [{ op: 'add', url, name: 'ring', position: 2 }]);
  assert.equal(order(mergeGallery(base, added, [base[3], base[0]])), '4 1 new-aaaaaaaaaaaa');
  assert.equal(order(mergeGallery(base, [base[0], item(2, { alt: 'Mine' })], [base[0]])), '1 2');
  assert.deepEqual(mergeGallery(base, base, theirs), theirs);
});

test('undo steps from before publishing point at the published image', () => {
  const sent = applyGallery(base, [{ op: 'add', url, name: 'ring' }]);
  const published = { etag: '', publisher: true, items: [...base, item(7)] };
  const [first] = adoptPublished([sent[4]], sent, published);
  assert.deepEqual([first.key, first.id, first.src, first.name], ['7', 7, '/media/7.png', 'ring']);
});
