import { bindComparisons, openLinkedImage } from './image-view.js';
import { drawHistory } from './history-view.js';
import { format, marks, unwrap, type Mark, type TextRange } from './inline.js';
import { elementRange, blocks, readSelection, restoreSelection, enclosing } from './selection.js';
import { Bold, Italic, Code, Link2, Unlink, RemoveFormatting, Check } from 'lucide';
import { highlight } from './highlight.js';
import { serveGallery, setupGallery } from './gallery-view.js';
import { drawDetails } from './details-view.js';
import {
  setupServer,
  serverStatus,
  info,
  conflict,
  resolveConflict,
  updateMetadata,
  saveDraft,
  save,
  saveState,
  isSaving,
  typed,
  serverHistory,
  readRevision,
  compareRevisions,
  restoreDraft,
} from './workspace.js';
import {
  createIcons,
  BookOpen,
  FileText,
  ChevronDown,
  Undo2,
  Redo2,
  Monitor,
  Tablet,
  Smartphone,
  PanelRight,
  ChevronRight,
  Cable,
  X,
  createElement,
  CheckCheck,
  PencilLine,
  Images,
  ImagePlus,
} from 'lucide';
import {
  Article,
  auditChanges,
  commit,
  current,
  step,
  type History,
  type Operation,
  type Asset,
} from './document.js';
import { createPatch } from 'diff';
import type { Request } from './bridge.js';

const api = window.studio;
const boot = api.open();
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const button = (id: string) => $<HTMLButtonElement>(id);
const frame = $<HTMLIFrameElement>('iframe');
const doc = () => frame.contentDocument!;
const content = () => doc().querySelector<HTMLElement>('.blog-content')!;
const handle = (el: Element | null) => el?.getAttribute('data-lt-node') || '';
const byID = (id: string) => doc().querySelector<HTMLElement>('[data-lt-node="' + CSS.escape(id) + '"]');
const sidebar = $('#sidebar');
let h = boot.history;
let article = new Article(current(h));
let selection = '',
  tab = 'Outline',
  preview = false,
  width = 0,
  loading = true;
let active:
  { span: HTMLElement; id: string; index: number; original: string; generation: number } | undefined;
let timer = 0;
function notify(message: string) {
  $('#toast').textContent = message;
  clearTimeout(timer);
  timer = window.setTimeout(() => ($('#toast').textContent = ''), Math.max(4200, message.length * 70));
}
window.addEventListener('unhandledrejection', (e) => notify(String(e.reason)));
window.addEventListener('error', (e) => notify(e.message));
function make<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', parent: HTMLElement = sidebar) {
  const el = document.createElement(tag);
  el.textContent = text;
  parent.append(el);
  return el;
}
function status(editing = '') {
  const { text, saved } = saveState(h);
  $('#status').replaceChildren(
    createElement(saved && !editing ? CheckCheck : PencilLine),
    editing || (preview ? 'Reading mode · ' : '') + text,
  );
  $('#status').classList.toggle('unsaved', !!editing || !saved);
}
function updateBar() {
  serverStatus();
  button('#undo').disabled = !h.cursor;
  button('#redo').disabled = h.cursor === h.entries.length - 1;
  const count = article.scripts().length;
  $('#badge').textContent = count ? String(count) : '';
  const crumbs = $('#crumbs');
  crumbs.replaceChildren('Article');
  for (const { node, tag } of lineage(byID(selection))) {
    crumbs.append(' / ');
    const b = make('button', tag, crumbs);
    b.title = 'Select ' + tag + ' for MCP';
    b.onclick = () => {
      select(byID(node)!);
      setTab('Inspect');
    };
  }
  status();
}
function lineage(el: Element | null) {
  const result = [];
  while (el && el !== content()) {
    if (handle(el)) result.unshift({ node: handle(el), tag: el.localName });
    el = el.parentElement;
  }
  return result;
}
function resize() {
  dismiss();
  const box = $('#paper'),
    canvas = $('#canvas');
  const available = canvas.clientWidth - 44;
  const w = width || available,
    scale = Math.min(1, available / w);
  box.style.width = Math.round(w * scale) + 'px';
  frame.style.width = w + 'px';
  frame.style.height = Math.ceil(box.clientHeight / scale) + 'px';
  frame.style.transform = 'scale(' + scale + ')';
  $('#size').textContent =
    w + ' × ' + frame.clientHeight + ' px' + (scale < 1 ? ' · ' + Math.round(scale * 100) + '%' : '');
  for (const b of document.querySelectorAll<HTMLElement>('[data-width]')) {
    b.classList.toggle('active', Number(b.dataset.width) === width);
    b.setAttribute('aria-pressed', String(Number(b.dataset.width) === width));
  }
}
new ResizeObserver(resize).observe($('#canvas'));
function history(next: History, reload = true) {
  if (next === h) return;
  api.persist(next);
  h = next;
  article = new Article(current(h));
  if (reload) {
    selection = '';
    void render(true);
  } else {
    updateBar();
    draw();
  }
}
function change(ops: Operation[], label: string, reload = true) {
  history(commit(h, h.generation, ops, 'You', label), reload);
}
function move(delta: number) {
  if (loading || busy || isSaving() || document.querySelector('dialog[open]')) return;
  finish();
  const before = h;
  const next = step(h, delta);
  const visible = current(next) !== current(h);
  history(next, visible);
  // A metadata step changes nothing on the page, so say what it did.
  if (next !== before && !visible)
    notify(
      delta < 0
        ? 'Undone: ' + before.entries[before.cursor].label
        : 'Redone: ' + next.entries[next.cursor].label,
    );
}
// A focused field blocks agents only while it holds text that is not applied yet.
function typing() {
  const el = document.activeElement;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
  return el.dataset.saved === undefined || el.value !== el.dataset.saved;
}
function finish(cancel = false) {
  if (!active) return;
  const { span, id, index, original, generation } = active;
  const text = span.textContent || '';
  if (!cancel && /\{\{\s*(buttons_cta|shared_styles)\s*\}\}/.test(text)) {
    cancel = true;
    notify('Template markers can only be inserted via MCP.');
  }
  if (!cancel && !text.trim()) {
    cancel = true;
    notify('Text restored. Remove an entire text run via MCP.');
  }
  if (!cancel && text !== original) {
    const next = commit(h, generation, [{ op: 'setText', node: id, index, text }], 'You', 'Edit text');
    api.persist(next);
    h = next;
    article = new Article(current(h));
  }
  active = undefined;
  span.replaceWith(doc().createTextNode(cancel ? original : text));
  updateBar();
  if (text !== original) draw();
}
function edit(id: string, n: Text, offset: number) {
  const index = Array.from(n.parentNode!.childNodes).indexOf(n);
  const source = article.text(id, index);
  if (source.value !== n.data || !n.data.trim()) return;
  const span = doc().createElement('span');
  span.textContent = n.data;
  span.contentEditable = 'plaintext-only';
  span.setAttribute('data-lt-edit', '');
  span.spellcheck = true;
  n.replaceWith(span);
  active = { span, id, index, original: n.data, generation: h.generation };
  span.onbeforeinput = (e) => {
    if (['insertLineBreak', 'insertParagraph', 'insertFromDrop'].includes(e.inputType))
      e.preventDefault();
  };
  span.onpaste = (e) => {
    e.preventDefault();
    doc().execCommand(
      'insertText',
      false,
      (e.clipboardData?.getData('text/plain') || '').replace(/[\r\n]+/g, ' '),
    );
  };
  span.oninput = () => {
    status('Editing · Enter to apply');
    typed();
  };
  span.onblur = () => finish();
  span.focus({ preventScroll: true });
  if (span.firstChild) doc().getSelection()?.collapse(span.firstChild, Math.min(offset, n.length));
  status('Editing · Enter to apply');
}
const bar = $('#format');
const actions = $('#format-actions');
const linkForm = $<HTMLFormElement>('#link-form');
const address = $<HTMLInputElement>('#link-address');
const markNames = { strong: 'Bold', em: 'Italic', a: 'Link', code: 'Inline code' };
const removeNames = {
  strong: 'Remove bold',
  em: 'Remove italic',
  a: 'Unlink',
  code: 'Remove inline code',
};
let picked: ReturnType<typeof readSelection>;
function dismiss() {
  bar.hidden = true;
  linkForm.hidden = true;
  actions.hidden = false;
  picked = undefined;
}
function positionBar(rect: DOMRect) {
  const box = frame.getBoundingClientRect();
  const scale = box.width / frame.clientWidth;
  const y = box.top + rect.top * scale,
    bottom = box.top + rect.bottom * scale;
  if (bottom < box.top || y > box.bottom) {
    dismiss();
    return;
  }
  const x = box.left + scale * (rect.left + rect.width / 2);
  bar.style.left =
    Math.max(box.left + 4, Math.min(x - bar.offsetWidth / 2, box.right - bar.offsetWidth - 4)) + 'px';
  bar.style.top =
    (y - bar.offsetHeight - 9 >= box.top
      ? y - bar.offsetHeight - 9
      : Math.min(bottom + 9, box.bottom - bar.offsetHeight - 4)) + 'px';
}
function refreshBar() {
  if (!linkForm.hidden) return;
  if (preview || busy || loading || document.querySelector('dialog[open]')) return dismiss();
  picked = readSelection(doc());
  if (!picked) return dismiss();
  bar.hidden = false;
  for (const mark of marks) {
    const b = button('[data-format="' + mark + '"]');
    const on = !!picked.active[mark];
    b.hidden = picked.collapsed && !on;
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? (mark === 'a' ? 'Edit link' : removeNames[mark]) : markNames[mark];
    if (mark === 'strong' || mark === 'em')
      b.title += ' (' + (boot.mac ? '⌘' : 'Ctrl+') + (mark === 'strong' ? 'B' : 'I') + ')';
  }
  button('#unlink').hidden = !picked.active.a;
  button('#clear').hidden =
    picked.collapsed ||
    (!Object.keys(picked.active).length &&
      !doc().getSelection()!.getRangeAt(0).cloneContents().querySelector('strong,em,a,code'));
  positionBar(picked.rect);
}
async function applyInline(op: Operation, label: string, range?: TextRange) {
  dismiss();
  change([op], label);
  await paint;
  if (range) {
    const root = byID(range.block);
    if (!root) return;
    frame.contentWindow!.focus();
    const el = restoreSelection(root, range);
    if (el) select(el);
    if (tab === 'Inspect') draw();
    refreshBar();
  }
}
function formatSelection(mark: Mark | 'clear', href?: string) {
  const saved = picked;
  if (!saved || loading || busy) return;
  const { range, active: currentMarks, collapsed } = saved;
  finish();
  if (mark === 'a' && href === undefined) {
    address.value = currentMarks.a?.getAttribute('href') || '';
    linkForm.hidden = false;
    actions.hidden = true;
    positionBar(saved.rect);
    address.focus();
    address.select();
    return;
  }
  const el = mark === 'clear' ? undefined : currentMarks[mark];
  if (mark === 'a' && el && href) {
    void applyInline(
      { op: 'setAttribute', node: handle(el), name: 'href', value: href },
      'Edit link',
      range,
    );
    return;
  }
  const remove = mark === 'clear' || !!el;
  const label = mark === 'clear' ? 'Clear formatting' : remove ? removeNames[mark] : markNames[mark];
  if (collapsed && !el) return;
  try {
    const op = collapsed ? unwrap(article, handle(el!)) : format(article, range, mark, remove, href);
    void applyInline(op, label, range);
  } catch (error) {
    dismiss();
    notify(error instanceof Error ? error.message : String(error));
  }
}
bar.onmousedown = (e) => {
  if (e.target !== address) e.preventDefault();
};
for (const mark of marks) button('[data-format="' + mark + '"]').onclick = () => formatSelection(mark);
button('#clear').onclick = () => formatSelection('clear');
button('#unlink').onclick = () => formatSelection('a', '');
linkForm.onsubmit = (e) => {
  e.preventDefault();
  const href = address.value.trim();
  if (href) formatSelection('a', href);
};
button('#cancel-link').onclick = dismiss;
address.onkeydown = (e) => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    dismiss();
  }
};
document.addEventListener('pointerdown', (e) => {
  if (!bar.contains(e.target as Node)) dismiss();
});

function keys(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (
    e.target !== address &&
    (e.metaKey || e.ctrlKey) &&
    !e.altKey &&
    !e.shiftKey &&
    ['KeyB', 'KeyI'].includes(e.code) &&
    (e.target as Node).ownerDocument === doc()
  ) {
    e.preventDefault();
    refreshBar();
    if (picked && !picked.collapsed) formatSelection(e.code === 'KeyB' ? 'strong' : 'em');
    return;
  }
  if (e.key === 'Escape') dismiss();
  if (active && ['Enter', 'Escape'].includes(e.key)) {
    e.preventDefault();
    finish(e.key === 'Escape');
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (!e.repeat && !document.querySelector('dialog[open]')) void save();
    return;
  }
  const target = e.target as HTMLElement;
  if (['input', 'textarea', 'select'].includes(target.localName) || target.isContentEditable) return;
  if (!(e.metaKey || e.ctrlKey)) return;
  const key = e.key.toLowerCase();
  if (key === 'z' || (key === 'y' && !boot.mac)) {
    e.preventDefault();
    move(e.shiftKey || key === 'y' ? 1 : -1);
  }
}
function select(el: HTMLElement) {
  byID(selection)?.removeAttribute('data-lt-selected');
  selection = handle(el);
  el.setAttribute('data-lt-selected', '');
  updateBar();
}
function click(e: MouseEvent) {
  const target = e.target as HTMLElement;
  const link = target.closest('a');
  if (link) {
    e.preventDefault();
    // Keep editable text and linked photos available for inline editing and replacement.
    const editable =
      !link.closest('[data-compare]') && (link.closest(blocks) || link.querySelector('img, picture'));
    if (!loading && !busy && (preview || (!e.altKey && !editable)) && openLinkedImage(link)) {
      finish();
      dismiss();
      return;
    }
    const href = link.getAttribute('href');
    if ((preview || e.metaKey || e.ctrlKey) && href?.startsWith('#'))
      doc().getElementById(href.slice(1))?.scrollIntoView();
  }
  if (preview || target.closest('[data-lt-edit]') || busy || loading) return;
  if (e.altKey) {
    const block = target.closest<HTMLElement>('[data-lt-node]');
    if (block) {
      e.preventDefault();
      finish();
      select(block);
      setTab('Inspect');
    }
    return;
  }
  if (target.closest('label,input,video,[data-compare] > span')) return;
  const el = target.closest<HTMLElement>('[data-lt-node]');
  if (!el || !content().contains(el)) return;
  finish();
  select(el);
  if (el.localName === 'img') {
    setTab('Inspect');
    return;
  }
  if (tab === 'Inspect') draw();
  if (!target.closest(blocks) || target.closest('code,pre,button')) return;
  const sel = doc().getSelection();
  if (sel && !sel.isCollapsed && sel.getRangeAt(0).intersectsNode(el)) return;
  const point = doc().caretPositionFromPoint(e.clientX, e.clientY);
  if (!point || point.offsetNode.nodeType !== 3 || point.offsetNode.parentNode !== el) return;
  try {
    edit(selection, point.offsetNode as Text, point.offset);
  } catch {
    notify('This text is protected. Edit its parent with MCP.');
  }
}
async function replaceImage(id: string, asset: Promise<Asset | undefined>) {
  const generation = h.generation;
  const img = await asset;
  if (!img) return;
  if (generation !== h.generation || active) throw Error('Document changed. Select the image again.');
  const alt = byID(id)?.getAttribute('alt') || '';
  change(article.image(id, img, alt), 'Replace image');
}
function bind() {
  const d = doc();
  bindComparisons(d);
  d.onselectionchange = refreshBar;
  d.addEventListener('pointerdown', dismiss);
  d.addEventListener('pointerup', () => requestAnimationFrame(refreshBar));
  d.addEventListener('scroll', refreshBar, { passive: true });
  d.onclick = click;
  d.onkeydown = keys;
  d.ondragover = (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };
  d.ondrop = (e) => {
    e.preventDefault();
    if (preview) return;
    const el = e.target as HTMLElement,
      file = e.dataTransfer?.files[0];
    if (el.localName === 'img' && handle(el) && file) {
      finish();
      void replaceImage(handle(el), api.file(file));
    } else notify('Drop a local image onto an existing picture');
  };
  d.addEventListener('scroll', markOutline, { passive: true });
}
const faces = [400, 500, 600, 700]
  .map(
    (w) =>
      '@font-face{font-family:Urbanist;font-weight:' +
      w +
      ';src:url("/node_modules/@fontsource/urbanist/files/urbanist-latin-' +
      w +
      '-normal.woff2")}',
  )
  .join('');
const styles = ['pico', 'app', 'blog-page', 'blog']
  .map((name) => '<link rel="stylesheet" href="/static/base/' + name + '.css">')
  .join('');
const hints = `
html{scroll-behavior:auto!important}
body.edit .blog-content :is(h1,h2,h3,h4,h5,h6,p,li,figcaption,blockquote,td,th)[data-lt-node]:hover{cursor:text;outline:1px dashed #7494dd;outline-offset:4px}
body.edit [data-lt-selected]{outline:1px solid #6388e4!important;outline-offset:4px}
body.edit img[data-lt-node]:not(:where([data-compare] img)):hover{outline:2px solid #4873dc;cursor:pointer}
body.edit [data-lt-edit]{outline:none;background:#edf3ff;caret-color:#315bd3;white-space:pre-wrap}
body.edit :is(${blocks}) a[data-lt-node], body.edit :is(${blocks}) a[data-lt-node] *{-webkit-user-drag:none;user-select:text;cursor:text}
body.edit :is(pre,code){cursor:default}
`;
let paint: Promise<void>;
function render(reuseDocument = false) {
  return (paint = paintFrame(reuseDocument));
}
async function paintFrame(reuseDocument: boolean) {
  const old = frame.contentDocument;
  const { scrollX, scrollY } = frame.contentWindow!;
  const checked = Array.from(old?.querySelectorAll('input:checked') || []).map((el) => el.id);
  dismiss();
  loading = true;
  button('#undo').disabled = button('#redo').disabled = true;
  const html = article.render(boot.cta);
  if (reuseDocument) {
    // Navigating the iframe shows the top of the article until every eager image loads.
    content().innerHTML = html;
  } else {
    const loaded = new Promise<void>((resolve) => (frame.onload = () => resolve()));
    frame.srcdoc =
      '<!doctype html><html data-theme="light"><head><meta charset="utf-8">' +
      styles +
      '<style>' +
      faces +
      hints +
      '</style></head><body class="page-whole ' +
      (preview ? '' : 'edit') +
      '"><main class="container page-content page-content--blog"><section class="blog-content">' +
      html +
      '</section></main></body></html>';
    await loaded;
    bind();
  }
  for (const id of checked) {
    const radio = doc().getElementById(id) as HTMLInputElement | null;
    if (radio?.type === 'radio') radio.checked = true;
  }
  if (!reuseDocument) await doc().fonts.ready;
  frame.contentWindow!.scrollTo(scrollX, scrollY);
  loading = false;
  updateBar();
  draw();
}
function setTab(name: string) {
  tab = name;
  for (const btn of document.querySelectorAll<HTMLElement>('[data-tab]')) {
    const on = btn.dataset.tab === tab;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', String(on));
    btn.tabIndex = on ? 0 : -1;
    if (on) sidebar.setAttribute('aria-labelledby', btn.id);
  }
  draw();
}
function outline() {
  return Array.from(content().querySelectorAll<HTMLElement>('h1[data-lt-node],h2[data-lt-node]')).map(
    (el) => ({ node: handle(el), title: el.textContent || '', id: el.id }),
  );
}
function markOutline() {
  if (tab !== 'Outline' || loading) return;
  const buttons = Array.from(sidebar.querySelectorAll<HTMLElement>('.heading'));
  const current =
    buttons.filter((b) => byID(b.dataset.id!)!.getBoundingClientRect().top < 130).at(-1) || buttons[0];
  for (const b of buttons) b.classList.toggle('active', b === current);
}
function draw() {
  if (loading) return;
  if (tab === 'Details') return drawDetails(sidebar, () => h, notify);
  sidebar.replaceChildren();
  if (tab === 'History') {
    void drawHistory(sidebar, h, draw, notify);
  } else if (tab === 'Outline') {
    make('h3', 'In this article');
    outline().forEach(({ node, title }, i) => {
      const b = make('button');
      b.className = 'heading';
      b.dataset.id = node;
      make('span', i === 0 ? '—' : String(i).padStart(2, '0'), b);
      b.append(title.replace(/^\d+\.\s*/, ''));
      b.onclick = () => {
        const el = byID(node)!;
        el.scrollIntoView({ block: 'start' });
        if (!preview) select(el);
      };
    });
    markOutline();
  } else if (tab === 'Inspect') {
    make('h3', 'Selection');
    const el = byID(selection);
    if (!el) {
      make(
        'p',
        'Click text on the page to edit it, or select a picture to replace it. The agent can inspect your selection.',
      );
      return;
    }
    make('strong', el.localName + ' · ' + selection);
    if (el.localName === 'img') {
      const img = make('img');
      img.src = el.getAttribute('src')!;
      const b = make('button', 'Replace image…');
      b.className = 'primary';
      b.onclick = () => replaceImage(handle(el), api.choose());
      make('p', 'Or drop a file on the image.');
      make('p', 'Alternative text');
      const alt = make('input');
      alt.value = el.getAttribute('alt') || '';
      alt.onchange = () => {
        el.setAttribute('alt', alt.value);
        change(
          [{ op: 'setAttribute', node: handle(el), name: 'alt', value: alt.value }],
          'Edit alternative text',
          false,
        );
      };
      alt.onkeydown = (e) => {
        if (e.key === 'Enter') alt.blur();
      };
    }
    const inline = enclosing(el);
    const link = inline.a;
    if (link && el.localName !== 'img') {
      make('p', 'Link destination');
      const href = make('input');
      href.value = link.getAttribute('href') || '';
      href.onchange = () => {
        link.setAttribute('href', href.value);
        change(
          [{ op: 'setAttribute', node: handle(link), name: 'href', value: href.value }],
          'Edit link',
          false,
        );
      };
      href.onkeydown = (e) => {
        if (e.key === 'Enter') href.blur();
      };
    }
    if (el.localName !== 'img') {
      const controls = make('div');
      controls.className = 'inline-controls';
      for (const mark of marks) {
        const wrapper = inline[mark];
        if (!wrapper?.textContent?.trim() || wrapper.querySelector('img,video,button,input')) continue;
        const b = make('button', removeNames[mark], controls);
        b.onmousedown = (e) => e.preventDefault();
        b.onclick = () => {
          const range = elementRange(el);
          finish();
          void applyInline(unwrap(article, handle(wrapper)), removeNames[mark], range);
        };
      }
    }
    highlight(make('pre'), article.html(selection), 'xml');
    make(
      'p',
      'Enter applies, Esc cancels. Alt-click selects for MCP. Use the path below the page to select a parent.',
    );
  } else {
    make('h3', 'Custom JavaScript');
    const items = auditChanges(h);
    const tools = make('div');
    tools.className = 'row';
    const copy = make('button', 'Copy HTML', tools);
    copy.onclick = () => {
      api.copy(current(h));
      notify('Source copied');
    };
    const diff = make('button', 'View diff', tools);
    diff.disabled = current(h) === h.entries[0].source;
    diff.onclick = () => {
      highlight($('#patch'), patch(), 'diff');
      $<HTMLDialogElement>('#changes').showModal();
    };
    const scripts = article.scripts();
    if (!scripts.length) make('p', 'No custom JavaScript in this article.');
    for (const block of scripts) {
      const card = make('div');
      card.className = 'script-card';
      const header = make('div', '', card);
      header.className = 'row';
      make('strong', block.title, header);
      make('small', 'Line ' + block.line, header);
      const pre = make('pre', '', card);
      highlight(pre, block.source, block.language);
      const expand = make('button', 'Expand', header);
      expand.onclick = () => {
        $('#script-title').textContent = block.title + ' · Line ' + block.line;
        highlight($('#script-source'), block.source, block.language);
        $<HTMLDialogElement>('#script-view').showModal();
      };
    }
    if (items.length) make('h3', 'Agent JS history');
    for (const item of items) {
      const details = make('details');
      make('summary', item.label + ' · ' + new Date(item.time).toLocaleTimeString(), details);
      for (const [label, tags] of [
        ['Removed', item.removed],
        ['Added', item.tags],
      ] as const) {
        for (const tag of tags) {
          make('small', label, details);
          highlight(make('pre', '', details), tag, tag.startsWith('<') ? 'xml' : 'javascript');
        }
      }
    }
  }
}
function patch() {
  return createPatch('article.html', h.entries[0].source, current(h), undefined, undefined, {
    context: 1,
  });
}
function target(req: Request) {
  const matches = req.selector ? content().querySelectorAll<HTMLElement>(req.selector) : null;
  if (matches && matches.length !== 1)
    throw Error('Selector matches ' + matches.length + ' nodes, expected one');
  const el = matches?.[0] || byID(req.node || selection) || (!req.node && content().querySelector('h1'));
  if (!el || !handle(el)) throw Error('No matching source element');
  return el as HTMLElement;
}
function rules(el: Element) {
  const matches: string[] = [];
  function visit(list: CSSRuleList) {
    for (const rule of list) {
      if ('selectorText' in rule) {
        try {
          if (el.matches(String(rule.selectorText))) matches.push(rule.cssText);
        } catch {}
      } else if ('cssRules' in rule) {
        if (
          'media' in rule &&
          !frame.contentWindow!.matchMedia((rule as CSSMediaRule).conditionText).matches
        )
          continue;
        visit((rule as CSSGroupingRule).cssRules);
      }
    }
  }
  for (const sheet of doc().styleSheets)
    try {
      visit(sheet.cssRules);
    } catch {}
  return matches;
}
const tick = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
async function check(req: Request) {
  if (req.width) {
    width = req.width;
    resize();
  }
  const el = req.node || req.selector ? target(req) : null;
  el?.scrollIntoView({ block: 'start' });
  const body = doc().body;
  if ($<HTMLDialogElement>('dialog[open]'))
    throw Error('Close the open dialog before taking a screenshot.');
  $('#toast').textContent = '';
  body.classList.remove('edit');
  try {
    await doc().fonts.ready;
    const images = Array.from(content().querySelectorAll('img'));
    await Promise.allSettled(images.map((img) => img.decode()));
    await tick();
    const r = frame.getBoundingClientRect();
    const png = await api.capture({
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.floor(r.width),
      height: Math.floor(r.height),
    });
    return {
      png,
      width: frame.clientWidth,
      height: frame.clientHeight,
      overflow: Math.max(0, doc().documentElement.scrollWidth - frame.clientWidth),
      broken: images.filter((i) => !i.naturalWidth).map(handle),
      missingAlt: images.filter((i) => !i.alt).map(handle),
    };
  } finally {
    body.classList.toggle('edit', !preview);
  }
}
let busy = false;
async function serve(req: Request) {
  if (req.name.startsWith('gallery')) return serveGallery(req);
  if (loading) await paint;
  if (loading || busy || isSaving()) throw Error('Editor busy, retry shortly');
  const generation = h.generation;
  const meta = {
    generation,
    server: info(h),
    selection: selection || null,
    selectedText: doc().getSelection()?.toString(),
    editing: !!active && active.span.textContent !== active.original,
  };
  switch (req.name) {
    case 'history':
    case 'revision':
    case 'revisionDiff': {
      if (!h.remote || req.articleId !== h.remote.base.id) throw Error('Wrong server article');
      if (req.name === 'history') return serverHistory(h);
      if (req.name === 'revision') return readRevision(h, req.revision!);
      const [from, to] = await Promise.all([readRevision(h, req.from!), readRevision(h, req.to!)]);
      return compareRevisions(from, to);
    }
    case 'conflict':
      return conflict(h);
    case 'read': {
      const node = req.selector || req.node ? handle(target(req)) : '';
      if (req.format === 'css')
        return {
          ...meta,
          css: [...article.elements]
            .filter(([, n]) => n.tagName === 'style')
            .map(([id]) => ({ node: id, source: article.html(id) })),
        };
      if (req.format === 'html' || node)
        return { ...meta, node, html: node ? article.html(node) : current(h) };
      return { ...meta, outline: outline(), images: content().querySelectorAll('img').length };
    }
    case 'inspect': {
      const el = target(req),
        id = handle(el);
      const style = frame.contentWindow!.getComputedStyle(el);
      const props = req.properties || [
        'display',
        'color',
        'font-size',
        'font-weight',
        'line-height',
        'width',
        'height',
        'margin',
        'padding',
        'gap',
        'grid-template-columns',
      ];
      const children = Array.from(el.childNodes).map((child, index) =>
        child.nodeType === 3 || child === active?.span
          ? { index, text: child.textContent }
          : {
              index,
              node: handle(child.nodeType === 1 ? (child as Element) : null),
              tag: child.nodeName,
            },
      );
      return {
        ...meta,
        node: id,
        source: article.html(id),
        lineage: lineage(el),
        children,
        box: el.getBoundingClientRect().toJSON(),
        computed: Object.fromEntries(props.map((key) => [key, style.getPropertyValue(key)])),
        rules: rules(el),
      };
    }
    case 'diff':
      return {
        ...meta,
        patch: patch(),
        history: h.entries
          .slice(1, h.cursor + 1)
          .map(({ actor, label, time }) => ({ actor, label, time })),
        audit: auditChanges(h),
      };
    case 'import':
      return api.import(req.path!);
  }
  // A click without typing is a selection, not an unsaved change.
  if (active && active.span.textContent === active.original) finish();
  if (active || typing()) throw Error('Human edit in progress. Wait for save or cancel.');
  if (!linkForm.hidden) throw Error('Link edit in progress.');
  if (document.querySelector('dialog[open]')) throw Error('Close the open dialog first.');
  busy = true;
  try {
    if (req.name === 'check') return { ...meta, ...(await check(req)) };
    if (generation !== req.generation)
      throw Error('Stale generation, current ' + generation + '. Read again.');
    if (
      req.name === 'save' ||
      req.name === 'resolve' ||
      req.name === 'restore' ||
      req.name === 'metadata'
    ) {
      if (!h.remote || req.articleId !== h.remote.base.id) throw Error('Wrong server article');
      if (req.name === 'metadata') {
        const result = await updateMetadata(h, req.metadata!);
        if (result.changed) notify('MCP · Updated ' + result.updated.join(', '));
        return result;
      }
      if (req.name === 'save') {
        const result = await saveDraft(h);
        notify('MCP · Saved draft r' + result.server!.head);
        return result;
      }
      if (req.name === 'restore') {
        const result = await restoreDraft(h, req.revision!, 'MCP');
        notify('MCP · Restored r' + req.revision + ' as draft r' + result.server!.head);
        return result;
      }
      return await resolveConflict(h, req.fields!);
    }
    let ops = req.operations;
    if (req.name === 'replaceImage') {
      const el = target(req);
      const img = await api.import(req.path!);
      ops = article.image(handle(el), img, el.getAttribute('alt') || '');
    }
    if (active || typing()) throw Error('Human edit in progress.');
    const next = commit(h, generation, ops!, 'MCP', req.label || 'Replace image');
    if (next !== h) {
      api.persist(next);
      h = next;
      article = new Article(current(h));
      selection = '';
      await render();
      notify('MCP · ' + h.entries[h.cursor].label);
    }
    return {
      generation: h.generation,
      changed: generation !== h.generation,
      label: h.entries[h.cursor].label,
    };
  } finally {
    busy = false;
  }
}
createIcons({
  icons: {
    Bold,
    Italic,
    Code,
    Link2,
    Unlink,
    RemoveFormatting,
    Check,
    Monitor,
    Tablet,
    Smartphone,
    PanelRight,
    ChevronRight,
    Cable,
    X,
    BookOpen,
    FileText,
    ChevronDown,
    Undo2,
    Redo2,
    Images,
    ImagePlus,
  },
  nameAttr: 'data-icon',
});
$('header').classList.toggle('mac', boot.mac);
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-tab]'))
  b.onclick = () => setTab(b.dataset.tab!);
$('nav').onkeydown = (e) => {
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-tab]'));
  const at = tabs.findIndex((b) => b.dataset.tab === tab);
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  const next = tabs.at(to % tabs.length)!;
  setTab(next.dataset.tab!);
  next.focus();
};
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-width]'))
  b.onclick = () => {
    width = Number(b.dataset.width);
    resize();
  };
button('#panel').onclick = () => {
  $('aside').hidden = !$('aside').hidden;
  button('#panel').setAttribute('aria-expanded', String(!$('aside').hidden));
};
const shortcut = (key: string) => (boot.mac ? '⌘' : 'Ctrl+') + key;
button('#undo').title = 'Undo (' + shortcut('Z') + ')';
button('#redo').title = 'Redo (' + (boot.mac ? '⇧⌘Z' : 'Ctrl+Shift+Z') + ')';
button('#save').setAttribute('aria-keyshortcuts', boot.mac ? 'Meta+S' : 'Control+S');
button('#undo').onclick = () => move(-1);
button('#redo').onclick = () => move(1);
button('#read').onclick = () => {
  finish();
  dismiss();
  preview = !preview;
  doc().body.classList.toggle('edit', !preview);
  button('#read').classList.toggle('active', preview);
  button('#read').setAttribute('aria-pressed', String(preview));
  status();
};
button('#connect').onclick = () => $<HTMLDialogElement>('#agent-dialog').showModal();
button('#close-diff').onclick = () => $<HTMLDialogElement>('#changes').close();
button('#close').onclick = () => $<HTMLDialogElement>('#agent-dialog').close();
$('#config').textContent = boot.config;
const config = JSON.parse(boot.config).mcpServers['lt-studio'];
const args = Object.entries(config.env || {}).map(
  ([name, value]) => '--env "' + name + '=' + value + '"',
);
$('#cli').textContent = [
  'codex mcp add lt-studio',
  ...args,
  '--',
  '"' + config.command + '"',
  '"' + config.args[0] + '"',
].join(' ');
for (const b of document.querySelectorAll<HTMLButtonElement>('.copy'))
  b.onclick = () => {
    api.copy($('#' + b.dataset.copy).textContent!);
    const old = b.textContent;
    b.textContent = 'Copied';
    setTimeout(() => (b.textContent = old), 1500);
  };
api.onUpdate((state, version) => {
  const update = button('#update');
  const install = state.phase === 'ready';
  update.hidden = false;
  update.disabled = !['ready', 'current', 'error'].includes(state.phase);
  update.title = install ? 'Restart LT Studio to install the update' : 'Check for updates';
  switch (state.phase) {
    case 'ready':
      update.textContent = 'Restart for v' + state.version;
      break;
    case 'downloading':
      update.textContent = 'Downloading v' + state.version;
      break;
    case 'checking':
      update.textContent = 'Checking…';
      break;
    case 'current':
      update.textContent = 'v' + version;
      break;
    case 'installing':
      update.textContent = 'Installing…';
      break;
    case 'error':
      update.textContent = 'Update failed · Retry';
      break;
  }
  update.onclick = () => {
    if (install) {
      if (busy || loading || document.querySelector('dialog[open]'))
        return notify('Finish the current operation first.');
      finish();
    }
    api.update(install ? 'install' : 'check');
  };
});
api.connected((n) => {
  $('#connection').textContent = n ? 'MCP connected' : 'Connect MCP';
  button('#connect').classList.toggle('online', n > 0);
});
document.onkeydown = keys;
window.onbeforeunload = (e) => {
  try {
    finish();
  } catch {
    e.preventDefault();
  }
};
setupServer({
  origin: boot.origin,
  read: () => h,
  notify,
  settle() {
    if (busy || loading) {
      notify('An agent is working on this article. Try again in a moment.');
      return false;
    }
    dismiss();
    finish();
    const field = document.activeElement;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.blur();
    return true;
  },
  async write(next, repaint) {
    if (active || loading) throw Error('Finish the current edit first.');
    api.persist(next);
    h = next;
    if (repaint) {
      selection = '';
      article = new Article(current(h));
      await render();
    } else {
      updateBar();
      if (tab === 'History' || tab === 'Details') draw();
    }
  },
});
setupGallery(boot.origin, notify);
resize();
setTab(tab);
render().then(() => api.listen(serve));
