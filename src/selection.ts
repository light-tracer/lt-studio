import { marks, type Mark, type TextRange } from './inline.js';

export const blocks = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,figcaption,td,th';
export function enclosing(el: Element) {
  const matches: Partial<Record<Mark, HTMLElement>> = {};
  for (const mark of marks) {
    const node = el.closest<HTMLElement>(mark + '[data-lt-node]');
    if (node && !node.closest('pre,button')) matches[mark] = node;
  }
  return matches;
}
function element(n: Node) {
  return n.nodeType === 1 ? (n as Element) : n.parentElement;
}
function offset(root: Element, n: Node, pos: number) {
  const range = root.ownerDocument.createRange();
  range.selectNodeContents(root);
  range.setEnd(n, pos);
  return range.toString().length;
}
export function elementRange(el: HTMLElement): TextRange | undefined {
  const block = el.closest<HTMLElement>(blocks);
  if (!block?.dataset.ltNode) return;
  const start = offset(block, el, 0);
  return {
    block: block.dataset.ltNode,
    start,
    end: start + (el.textContent?.length || 0),
    text: block.textContent || '',
  };
}
export function readSelection(doc: Document) {
  const sel = doc.getSelection();
  if (!sel?.rangeCount) return;
  const range = sel.getRangeAt(0);
  const first = element(range.startContainer),
    last = element(range.endContainer);
  const block = first?.closest<HTMLElement>(blocks);
  if (
    !first ||
    !last ||
    !block?.dataset.ltNode ||
    block !== last.closest(blocks) ||
    !block.closest('.blog-content') ||
    first.closest('pre,button,label') ||
    last.closest('pre,button,label')
  )
    return;
  const text = block.textContent || '';
  const start = offset(block, range.startContainer, range.startOffset);
  const end = offset(block, range.endContainer, range.endOffset);
  if (!range.collapsed && !text.slice(start, end).trim()) return;
  // A drag can end on the parent just after </a>. Resolve both edges to
  // selected text so that the link stays editable at that boundary too.
  const inside = range.collapsed ? range : textRange(block, start, end);
  if (!inside) return;
  const active = enclosing(element(inside.startContainer)!);
  for (const mark of marks) if (!active[mark]?.contains(inside.endContainer)) delete active[mark];
  if (range.collapsed && !Object.keys(active).length) return;
  const rect = range.getBoundingClientRect();
  if (!rect.height) return;
  return {
    range: { block: block.dataset.ltNode, start, end, text },
    active,
    rect,
    collapsed: range.collapsed,
  };
}
function textRange(block: HTMLElement, start: number, end: number) {
  const d = block.ownerDocument;
  const walker = d.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const r = d.createRange();
  let pos = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = pos + node.textContent!.length;
    if (pos <= start && start < next) r.setStart(node, start - pos);
    if (end <= next) {
      if (start === end) r.setStart(node, end - pos);
      r.setEnd(node, end - pos);
      return r;
    }
    pos = next;
  }
}
export function restoreSelection(block: HTMLElement, range: TextRange) {
  if (block.textContent !== range.text) return;
  const r = textRange(block, range.start, range.end);
  if (!r) return;
  const selection = block.ownerDocument.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(r);
  return element(r.startContainer)?.closest<HTMLElement>('[data-lt-node]');
}
