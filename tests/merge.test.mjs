import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, mergeText, mergeValue } from '../dist/merge.js';

const base = '<h1>A</h1>\n<p>one</p>\n<p>two</p>\n<p>three</p>\n';
test('Independent edits merge without questions', () => {
  const mine = base.replace('A', 'Mine');
  const server = base.replace('three', '3') + '<p>four</p>';
  assert.deepEqual(mergeText(base, mine, server), [
    '<h1>Mine</h1>\n<p>one</p>\n<p>two</p>\n<p>3</p>\n<p>four</p>',
  ]);
  assert.deepEqual(mergeText(base, mine, base), [mine]);
  assert.deepEqual(mergeText(base, mine, mine), [mine]);
  assert.deepEqual(mergeText('', '', ''), []);
});
test('Edits of the same place keep both versions for a decision', () => {
  const parts = mergeText(base, base.replace('two', 'mine'), base.replace('<p>two</p>\n', ''));
  assert.equal(parts.length, 3);
  assert.deepEqual(parts[1], { mine: '<p>mine</p>\n', server: '', line: 3 });
  const join = (choice) => parts.map((p) => (typeof p === 'string' ? p : decide(p, choice))).join('');
  assert.equal(join('mine'), base.replace('two', 'mine'));
  assert.equal(join('server'), base.replace('<p>two</p>\n', ''));
});
test('Two insertions at one point can both stay', () => {
  const [, clash] = mergeText('a\n', 'a\nmine', 'a\nserver');
  assert.equal(decide(clash, 'both'), 'mine\nserver');
});
test('Choosing one side everywhere never loses or repeats text', () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const edit = (lines) =>
    lines.flatMap((l) => [[l], [], [l, 'new' + random(3)], ['x' + random(3)], [l], [l]][random(6)]);
  for (let i = 0; i < 300; i++) {
    const old = Array.from({ length: 8 }, () => 'l' + random(4));
    const [b, m, s] = [old, edit(old), edit(old)].map((l) => l.map((x) => x + '\n').join(''));
    assert.equal(mergeText(b, m, b).join(''), m);
    assert.equal(mergeText(b, b, s).join(''), s);
    const swap = mergeText(b, s, m).map((p) => (typeof p === 'string' ? p : decide(p, 'server')));
    assert.equal(
      mergeText(b, m, s)
        .map((p) => (typeof p === 'string' ? p : p.mine))
        .join(''),
      swap.join(''),
    );
  }
});
test('A field changed on one side needs no decision', () => {
  assert.equal(mergeValue('a', 'b', 'a'), 'b');
  assert.equal(mergeValue('a', 'a', 'b'), 'b');
  assert.deepEqual(mergeValue('a', 'b', 'c'), { mine: 'b', server: 'c', line: 0 });
});
