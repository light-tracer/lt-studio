import { parseFragment, serialize, type DefaultTreeAdapterMap } from 'parse5';

import type { Fields, Metadata, MetadataPatch } from './remote.js';

type Element = DefaultTreeAdapterMap['element'];
type Parent = DefaultTreeAdapterMap['parentNode'];
export type Operation =
  | { op: 'replaceDocument'; html: string }
  | { op: 'appendCSS'; css: string }
  | { op: 'replace' | 'before' | 'after' | 'append' | 'prepend'; node: string; html: string }
  | { op: 'setAttribute'; node: string; name: string; value: string | null }
  | { op: 'setText'; node: string; index: number; text: string };

export interface Asset {
  url: string;
  width: number;
  height: number;
}
// Histories saved before metadata joined undo have entries without it.
export type Entry = {
  source: string;
  metadata?: Metadata;
  actor: 'Original' | 'You' | 'MCP';
  label: string;
  time: number;
};
export type History = {
  remote?: import('./remote.js').Remote | null;
  entries: Entry[];
  cursor: number;
  generation: number;
};
export function initial(source: string): History {
  return {
    entries: [{ source, actor: 'Original', label: 'Original', time: 0 }],
    cursor: 0,
    generation: 1,
  };
}
export const current = (h: History) => h.entries[h.cursor].source;

export function metadataOf({ contents, ...metadata }: Fields): Metadata {
  return metadata;
}
// Fill gaps with the current values, so undo has something to return to.
function remember(h: History): History {
  if (!h.remote) return h;
  const metadata = metadataOf(h.remote.fields);
  return { ...h, entries: h.entries.map((e) => (e.metadata ? e : { ...e, metadata })) };
}
function recall(h: History): History {
  const { metadata } = h.entries[h.cursor];
  if (!h.remote || !metadata) return h;
  return { ...h, remote: { ...h.remote, fields: { ...h.remote.fields, ...metadata } } };
}
export function commit(
  h: History,
  expected: number,
  ops: Operation[],
  actor: 'You' | 'MCP',
  label: string,
  patch: MetadataPatch = {},
): History {
  if (expected !== h.generation) throw Error('Stale generation. Read the document again.');
  const source = ops.length ? new Article(current(h)).apply(ops) : current(h);
  const fields = h.remote?.fields;
  const edited =
    fields && (Object.keys(patch) as (keyof Metadata)[]).some((k) => patch[k] !== fields[k]);
  if (source === current(h) && !edited) return h;
  const known = remember(h);
  const entries = known.entries.slice(0, h.cursor + 1);
  const metadata = fields && { ...metadataOf(fields), ...patch };
  entries.push({ source, ...(metadata ? { metadata } : {}), actor, label, time: Date.now() });
  return recall({ ...h, entries, cursor: entries.length - 1, generation: h.generation + 1 });
}
export function step(h: History, delta: number): History {
  const cursor = h.cursor + delta;
  if (!h.entries[cursor]) return h;
  return recall({ ...remember(h), cursor, generation: h.generation + 1 });
}
type Patch = { start: number; end: number; value: string };
function patch(src: string, changes: Patch[]) {
  let boundary = src.length;
  for (const { start, end, value } of changes.sort((a, b) => b.start - a.start || b.end - a.end)) {
    if (end > boundary)
      throw Error('Overlapping changes. Split the operations or replace their common parent.');
    src = src.slice(0, start) + value + src.slice(end);
    boundary = start;
  }
  return src;
}
const escapeText = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const parse = (html: string) => parseFragment(html, { sourceCodeLocationInfo: true });
export class Article {
  tree: ReturnType<typeof parse>;
  elements = new Map<string, Element>();
  constructor(readonly source: string) {
    this.tree = parse(source);
    const visit = (p: Parent) => {
      for (const n of p.childNodes) {
        if ('tagName' in n) {
          if (n.sourceCodeLocation?.startTag) this.elements.set('e' + this.elements.size, n);
          visit(n);
        }
      }
    };
    visit(this.tree);
  }
  element(id: string) {
    const el = this.elements.get(id);
    if (!el) throw Error('Unknown source node ' + id);
    return el;
  }
  html(id: string) {
    const loc = this.element(id).sourceCodeLocation!;
    return this.source.slice(loc.startOffset, loc.endOffset);
  }
  // Inject editor handles in the render copy only. Never serialize this back.
  render(cta: string) {
    const changes: Patch[] = [];
    for (const [id, n] of this.elements) {
      const pos = n.sourceCodeLocation!.startOffset + 1 + n.tagName.length;
      changes.push({ start: pos, end: pos, value: ' data-lt-node="' + id + '"' });
    }
    const html = patch(this.source, changes).replace(/\{\{\s*shared_styles\s*\}\}/g, '');
    const marker = /\{\{\s*buttons_cta\s*\}\}/g;
    return marker.test(html) ? html.replace(marker, () => cta) : html + cta;
  }
  text(id: string, index: number) {
    const n = this.element(id).childNodes[index];
    if (!n || !('value' in n) || !n.sourceCodeLocation) throw Error('No matching source text');
    return n;
  }
  image(id: string, asset: Asset, alt: string): Operation[] {
    const img = this.element(id);
    const parent = img.parentNode;
    if (img.tagName !== 'img' || (parent && 'tagName' in parent && parent.tagName === 'picture'))
      throw Error('Use MCP to change a picture with multiple sources.');
    const attributes = {
      src: asset.url,
      srcset: null,
      sizes: null,
      width: String(asset.width),
      height: String(asset.height),
      alt,
    };
    const ops: Operation[] = Object.entries(attributes).map(([name, value]) => ({
      op: 'setAttribute',
      node: id,
      name,
      value,
    }));
    if (
      parent &&
      'tagName' in parent &&
      parent.tagName === 'a' &&
      parent.attrs.find((a) => a.name === 'href')?.value ===
        img.attrs.find((a) => a.name === 'src')?.value
    ) {
      const key = [...this.elements].find(([, e]) => e === parent)?.[0];
      if (key) ops.push({ op: 'setAttribute', node: key, name: 'href', value: asset.url });
    }
    return ops;
  }
  apply(ops: Operation[]) {
    const changes: Patch[] = [];
    const add = (start: number, end: number, value: string) => changes.push({ start, end, value });
    for (const op of ops) {
      if (op.op === 'replaceDocument') {
        if (ops.length !== 1) throw Error('replaceDocument must be the only operation');
        return op.html;
      }
      if (op.op === 'appendCSS') {
        add(this.source.length, this.source.length, '\n<style>\n' + op.css + '\n</style>\n');
        continue;
      }
      const el = this.element(op.node),
        loc = el.sourceCodeLocation!,
        tag = loc.startTag!;
      switch (op.op) {
        case 'before':
          add(loc.startOffset, loc.startOffset, op.html);
          break;
        case 'after':
          add(loc.endOffset, loc.endOffset, op.html);
          break;
        case 'replace':
          add(loc.startOffset, loc.endOffset, op.html);
          break;
        case 'prepend':
        case 'append': {
          if (!loc.endTag) throw Error('Target needs an explicit closing tag');
          const pos = op.op === 'prepend' ? tag.endOffset : loc.endTag.startOffset;
          add(pos, pos, op.html);
          break;
        }
        case 'setAttribute': {
          if (!/^[a-z_:][\w.:-]*$/i.test(op.name) || op.name.toLowerCase() === 'data-lt-node')
            throw Error('Invalid or reserved attribute');
          const attr = loc.attrs?.[op.name.toLowerCase()];
          const str =
            op.value === null
              ? ''
              : op.name + '="' + escapeText(op.value).replaceAll('"', '&quot;') + '"';
          if (attr) add(attr.startOffset, attr.endOffset, str);
          else if (str) {
            const pos = tag.startOffset + 1 + el.tagName.length;
            add(pos, pos, ' ' + str);
          }
          break;
        }
        case 'setText': {
          const text = this.text(op.node, op.index),
            pos = text.sourceCodeLocation!;
          add(pos.startOffset, pos.endOffset, escapeText(op.text));
          text.value = op.text;
          break;
        }
      }
    }
    const result = patch(this.source, changes);
    if (ops.every((o) => o.op === 'setText') && serialize(parse(result)) !== serialize(this.tree))
      throw Error('Cannot safely map text to the source. Edit this block via MCP.');
    return result;
  }
  // Inspect authored source, never the expanded CTA, editor or site template.
  scripts(): ScriptBlock[] {
    const blocks: ScriptBlock[] = [];
    for (const [id, n] of this.elements) {
      const loc = n.sourceCodeLocation!;
      if (n.tagName === 'script') {
        const type =
          n.attrs
            .find((a) => a.name === 'type')
            ?.value.trim()
            .toLowerCase() || '';
        const src = n.attrs.some((a) => a.name === 'src' || a.name === 'href');
        if (
          !type ||
          type === 'module' ||
          /^(application|text)\/(x-)?(java|ecma)script(1\.[0-5])?$|^text\/(jscript|livescript)$/.test(
            type,
          )
        ) {
          blocks.push({
            title: src ? 'External script' : type === 'module' ? 'JS module' : 'Inline script',
            line: loc.startLine,
            source: this.html(id),
            language: 'xml',
          });
        }
      }
      for (const attr of n.attrs) {
        const { name, value } = attr;
        const line = loc.attrs?.[name]?.startLine ?? loc.startLine;
        if (
          /^on[a-z]/i.test(name) ||
          (['href', 'src', 'action', 'formaction'].includes(name) &&
            /^javascript:/i.test(value.replace(/[\t\n\r]/g, '').trimStart()))
        ) {
          blocks.push({ title: n.tagName + ' · ' + name, line, source: value, language: 'javascript' });
        }
        if (n.tagName === 'iframe' && name === 'srcdoc') {
          for (const block of new Article(value).scripts()) {
            blocks.push({ ...block, title: 'srcdoc · ' + block.title, line });
          }
        }
      }
    }
    return blocks;
  }
}
export type ScriptBlock = {
  title: string;
  line: number;
  source: string;
  language: 'xml' | 'javascript';
};
export function auditChanges(history: History) {
  const items: { label: string; time: number; tags: string[]; removed: string[] }[] = [];
  const describe = (block: ScriptBlock) =>
    block.language === 'xml' ? block.source : block.title + '\n' + block.source;
  for (let i = history.cursor; i > 0; i--) {
    const { actor, source, label, time } = history.entries[i];
    if (actor !== 'MCP') continue;
    const removed = new Article(history.entries[i - 1].source).scripts().map(describe);
    const tags = new Article(source)
      .scripts()
      .map(describe)
      .filter((tag) => {
        const pos = removed.indexOf(tag);
        if (pos < 0) return true;
        removed.splice(pos, 1);
        return false;
      });
    if (tags.length || removed.length) items.push({ label, time, tags, removed });
  }
  return items;
}
