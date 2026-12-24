import { DecodingMode, HtmlEntityDecoder } from 'entities/decode';
import type { DefaultTreeAdapterMap as Tree } from 'parse5';
import { Article, type Operation } from './document.js';

export const marks = ['strong', 'em', 'a', 'code'] as const;
const safeInline = new Set<string>([
  ...marks,
  'span',
  'b',
  'i',
  'u',
  's',
  'small',
  'sub',
  'sup',
  'mark',
]);
export type Mark = (typeof marks)[number];
export type TextRange = { block: string; start: number; end: number; text: string };
type Node = Tree['childNode'];
type Parts = [string, string, string];

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Select text within a single paragraph, heading, list item or caption.');
}

// Range offsets count decoded UTF-16 units. Preserve the original spelling of
// references, line endings and all untouched markup when inserting a tag.
function rawOffset(raw: string, value: string, offset: number) {
  if (offset <= 0) return 0;
  if (offset >= value.length) return raw.length;
  if (raw === value) return offset;
  let i = 0,
    decoded = '';
  const decoder = new HtmlEntityDecoder((cp) => {
    decoded += String.fromCodePoint(cp);
  });
  while (decoded.length < offset && i < raw.length) {
    if (raw[i] === '&') {
      decoder.startEntity(DecodingMode.Legacy);
      let length = decoder.write(raw, i + 1);
      if (length < 0) length = decoder.end();
      if (length) {
        i += length;
        continue;
      }
    }
    if (raw[i] === '\r') {
      i += raw[i + 1] === '\n' ? 2 : 1;
      decoded += '\n';
    } else decoded += raw[i++];
  }
  check(decoded === value.slice(0, offset));
  return i;
}
function text(node: Node): string {
  if ('value' in node) return node.value;
  if ('childNodes' in node) return node.childNodes.map(text).join('');
  return '';
}
export function unwrap(article: Article, id: string): Operation {
  const element = article.element(id);
  const loc = element.sourceCodeLocation!;
  check(marks.some((t) => element.tagName === t) && loc.endTag && text(element).trim());
  return {
    op: 'replace',
    node: id,
    html: article.source.slice(loc.startTag!.endOffset, loc.endTag.startOffset),
  };
}

export function format(
  article: Article,
  range: TextRange,
  action: Mark | 'clear',
  remove: boolean,
  href = '',
): Operation {
  const block = article.element(range.block);
  const { start, end } = range;
  const source = article.source;
  check(
    text(block) === range.text &&
      start >= 0 &&
      end <= range.text.length &&
      range.text.slice(start, end).trim(),
  );
  const strip = (name: string) => (action === 'clear' ? marks.some((t) => t === name) : action === name);
  const length = new Map<Node, number>();
  const size = (n: Node) => {
    if (!length.has(n)) length.set(n, text(n).length);
    return length.get(n)!;
  };
  // Descend through shared inline ancestors so an edit inside a link
  // doesn't split that link, duplicate its attributes or move its bounds.
  let root = block,
    base = 0;
  while (true) {
    let offset = base;
    const child = root.childNodes.find((n) => {
      const tail = offset + size(n);
      if (offset <= start && tail >= end) return true;
      offset = tail;
      return false;
    });
    if (!child || !('tagName' in child) || strip(child.tagName)) break;
    check(safeInline.has(child.tagName));
    root = child;
    base = offset;
  }
  function split(n: Node, pos: number): Parts {
    const loc = n.sourceCodeLocation;
    check(loc);
    const raw = source.slice(loc.startOffset, loc.endOffset);
    if (pos + size(n) <= start) return [raw, '', ''];
    if (pos >= end) return ['', '', raw];
    if ('value' in n) {
      const from = rawOffset(raw, n.value, start - pos),
        to = rawOffset(raw, n.value, end - pos);
      return [raw.slice(0, from), raw.slice(from, to), raw.slice(to)];
    }
    check('tagName' in n && (n === root || safeInline.has(n.tagName)));
    const { startTag, endTag } = n.sourceCodeLocation!;
    check(startTag && endTag);
    const parts: Parts = ['', '', ''];
    let edge = startTag.endOffset;
    for (const child of n.childNodes) {
      check(child.sourceCodeLocation?.startOffset === edge);
      const [before, middle, after] = split(child, pos);
      parts[0] += before;
      parts[1] += middle;
      parts[2] += after;
      pos += size(child);
      edge = child.sourceCodeLocation!.endOffset;
    }
    check(edge === endTag.startOffset);
    if (n === root) return parts;
    const open = source.slice(startTag.startOffset, startTag.endOffset);
    const close = source.slice(endTag.startOffset, endTag.endOffset);
    if (strip(n.tagName))
      check(n.attrs.every((a) => ['href', 'title', 'rel', 'target'].includes(a.name)));
    if (parts.filter(Boolean).length > 1)
      check(!n.attrs.some((a) => a.name === 'id' || a.name.startsWith('on')));
    for (const i of [0, 1, 2]) {
      if (parts[i] && !(i === 1 && strip(n.tagName))) parts[i] = open + parts[i] + close;
    }
    return parts;
  }
  let [before, middle, after] = split(root, base);
  if (!remove && action !== 'clear') {
    const attr =
      action === 'a'
        ? ' href="' +
          href
            .replaceAll('&', '&amp;')
            .replaceAll('"', '&quot;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;') +
          '"'
        : '';
    middle = '<' + action + attr + '>' + middle + '</' + action + '>';
  }
  const loc = root.sourceCodeLocation!;
  const blockLoc = block.sourceCodeLocation!;
  const html =
    source.slice(blockLoc.startOffset, loc.startTag!.endOffset) +
    before +
    middle +
    after +
    source.slice(loc.endTag!.startOffset, blockLoc.endOffset);
  const op: Operation = { op: 'replace', node: range.block, html };
  const result = new Article(article.apply([op]));
  check(text(result.element(range.block)) === range.text);
  return op;
}
