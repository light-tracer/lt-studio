import test from 'node:test';
import assert from 'node:assert/strict';
import { Article } from '../dist/document.js';
import { format, unwrap } from '../dist/inline.js';

function apply(source, text, start, end, action, remove = false, href = '') {
  const article = new Article(source);
  return article.apply([format(article, { block: 'e0', text, start, end }, action, remove, href)]);
}
test('partial formatting preserves original character references and surrounding HTML', () => {
  const html =
    '<li><a href="#automation"><strong>MCP</strong></a> lets you control Light Tracer &amp; Earth&#33;</li>\n';
  const text = 'MCP lets you control Light Tracer & Earth!';
  const start = text.indexOf('Light');
  assert.equal(
    apply(html, text, start, start + 12, 'strong'),
    html.replace('Light Tracer', '<strong>Light Tracer</strong>'),
  );
  assert.equal(
    apply(html, text, start, text.length - 1, 'a', false, '/?a=1&b="2"'),
    html.replace(
      'Light Tracer &amp; Earth',
      '<a href="/?a=1&amp;b=&quot;2&quot;">Light Tracer &amp; Earth</a>',
    ),
  );
});
test('overlapping marks split only where necessary, including nested links', () => {
  const text = 'one two three';
  const html = '<p>one <strong>two three</strong></p>';
  assert.equal(
    apply(html, text, 0, 7, 'em'),
    '<p><em>one <strong>two</strong></em><strong> three</strong></p>',
  );
  const nested = '<p><a href="/url" rel="other"><em><strong>one two three</strong></em></a></p>';
  assert.equal(apply(nested, text, 4, 7, 'strong', true), nested.replace('two', '</strong>two<strong>'));
  assert.equal(apply(nested, text, 0, 13, 'clear', true), '<p>one two three</p>');
  const doc = new Article(nested);
  for (const [id, tag] of [
    ['e1', 'a'],
    ['e2', 'em'],
    ['e3', 'strong'],
  ]) {
    assert.equal(
      doc.apply([unwrap(doc, id)]),
      nested.replace(new RegExp('</?' + tag + '[^>]*>', 'g'), ''),
    );
  }
});
test('unsafe structural selections fail without rewriting a block', () => {
  assert.throws(() => apply('<p>one<img src="x">two</p>', 'onetwo', 0, 6, 'code'));
  assert.throws(() => apply('<p>one</p>', 'unrelated', 0, 3, 'code'));
  assert.throws(() =>
    apply('<p><strong id="intro">one two</strong></p>', 'one two', 0, 3, 'strong', true),
  );
});
