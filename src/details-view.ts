import {
  dirtyArticle,
  discardEdits,
  fieldNames,
  reason,
  refreshArticle,
  save,
  typed,
  updateMetadata,
} from './workspace.js';
import type { History } from './document.js';
import type { Metadata } from './remote.js';

const api = window.studio;
type Field = HTMLInputElement | HTMLTextAreaElement;
type Key = keyof Metadata;
let sync: ((h: History) => void) | undefined;

function add<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  tag: K,
  text = '',
  className = '',
) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  parent.append(el);
  return el;
}

const options: Record<Key, { area?: boolean; limit?: number; aim?: number; hint?: string }> = {
  title: { limit: 512, hint: 'Shown on the blog card.' },
  description: { area: true, hint: 'Shown on the blog card.' },
  tags: { limit: 512 },
  preview_image: { limit: 512, hint: 'Image address. New files upload with the draft.' },
  meta_title: { limit: 512, aim: 60, hint: 'Empty uses the title. The site name is added after it.' },
  meta_description: { area: true, aim: 160, hint: 'Empty uses the description.' },
};

export function drawDetails(sidebar: HTMLElement, read: () => History, notify: (text: string) => void) {
  const h = read();
  const id = String(h.remote?.base.id ?? '');
  const shown = sidebar.querySelector<HTMLElement>('.details');
  // Updating in place keeps the focus while someone tabs through the fields.
  if (shown && shown.dataset.article === id) return sync!(h);
  sidebar.replaceChildren();
  const pane = add(sidebar, 'div', '', 'details');
  pane.dataset.article = id;
  if (!h.remote) {
    add(pane, 'h3', 'Article details');
    add(pane, 'p', 'Open a server article to edit its blog card and search snippet.');
    sync = () => {};
    return;
  }
  const inputs = new Map<Key, Field>();
  const counters = new Map<Key, HTMLElement>();
  const cover = document.createElement('div');
  cover.className = 'cover';
  const image = add(cover, 'img');
  image.alt = 'Cover';
  const missing = add(cover, 'p');
  image.onerror = () => {
    image.hidden = true;
    missing.hidden = false;
    missing.textContent = 'This image could not be loaded.';
  };
  image.onload = () => (missing.hidden = true);
  async function change(key: Key, value: string) {
    try {
      await updateMetadata(read(), { [key]: value }, 'You');
    } catch (e) {
      notify(reason(e));
    }
    const saved = read().remote?.fields[key];
    const el = inputs.get(key)!;
    if (saved !== undefined) el.value = el.dataset.saved = saved;
    sync!(read());
  }
  const pick = async (file: Promise<{ url: string } | undefined>) => {
    try {
      const asset = await file;
      if (asset && pane.isConnected) await change('preview_image', asset.url);
    } catch (e) {
      notify(reason(e));
    }
  };
  function field(key: Key) {
    const { area, limit, hint } = options[key];
    if (key === 'preview_image') pane.append(cover);
    const row = add(pane, 'div', '', 'label-row');
    const label = add(row, 'label', key === 'preview_image' ? 'Cover address' : fieldNames[key]);
    counters.set(key, add(row, 'small'));
    const el: Field = area ? add(pane, 'textarea') : add(pane, 'input');
    el.id = label.htmlFor = 'field-' + key;
    if (limit) el.maxLength = limit;
    if (el instanceof HTMLTextAreaElement) el.rows = 3;
    if (hint) {
      const note = add(pane, 'small', hint);
      note.id = 'hint-' + key;
      el.setAttribute('aria-describedby', note.id);
    }
    el.oninput = () => {
      count(key);
      typed();
    };
    el.onchange = () => void change(key, el.value);
    el.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter' && !area) el.blur();
    });
    inputs.set(key, el);
  }
  function count(key: Key) {
    const { aim } = options[key];
    if (!aim) return;
    const { length } = inputs.get(key)!.value.trim();
    const el = counters.get(key)!;
    el.textContent = length + ' / ' + aim;
    el.title = 'Search engines usually cut the text after about ' + aim + ' characters';
    el.classList.toggle('over', length > aim);
  }
  const state = add(pane, 'div', '', 'draft-state');
  const note = add(state, 'p');
  const tools = add(state, 'div', '', 'row');
  const discard = add(tools, 'button', 'Discard local edits');
  discard.title = 'Return to the last draft saved on the server. Undo brings your edits back.';
  discard.onclick = () => discardEdits().catch((e) => notify(reason(e)));
  const check = add(tools, 'button', 'Check for updates');
  check.title = 'Load the latest draft from the server';
  check.onclick = refreshArticle;
  const resolve = add(tools, 'button', 'Resolve conflict…');
  resolve.onclick = () => void save();

  add(pane, 'h3', 'Blog card');
  for (const key of ['title', 'description', 'tags'] as const) field(key);
  field('preview_image');
  const buttons = add(pane, 'div', '', 'row');
  const upload = add(buttons, 'button', 'Choose cover…');
  upload.onclick = () => void pick(api.choose());
  const clear = add(buttons, 'button', 'Remove cover');
  clear.onclick = () => void change('preview_image', '');
  cover.ondragover = (e) => e.preventDefault();
  cover.ondrop = (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files[0];
    if (file && !upload.disabled) void pick(api.file(file));
  };
  add(pane, 'h3', 'Search results');
  for (const key of ['meta_title', 'meta_description'] as const) field(key);

  sync = (now) => {
    const remote = now.remote!;
    const locked = !!remote.conflict;
    const edited = dirtyArticle(now);
    note.textContent =
      '/blog/' +
      remote.base.slug +
      '/' +
      (locked
        ? ' · Resolve the conflict to edit these fields.'
        : edited
          ? ' · Edited since draft r' + remote.base.head
          : ' · Same as draft r' + remote.base.head);
    discard.hidden = locked || !edited;
    check.hidden = locked;
    resolve.hidden = !locked;
    for (const [key, el] of inputs) {
      const value = remote.fields[key];
      // Someone may still be typing here while an agent changes another field.
      const typing = el === document.activeElement && el.value !== el.dataset.saved;
      if (!typing && el.value !== value) el.value = value;
      el.dataset.saved = value;
      el.disabled = locked;
      count(key);
    }
    upload.disabled = clear.disabled = locked;
    const url = remote.fields.preview_image.trim();
    clear.hidden = !url;
    const src = !url || /^(https?:|\/)/.test(url) ? url : '/' + url;
    if (!src) {
      image.hidden = true;
      image.removeAttribute('src');
      missing.hidden = false;
      missing.textContent = 'No cover yet. Drop an image here or choose a file.';
    } else if (image.getAttribute('src') !== src) {
      image.hidden = false;
      image.src = src;
    }
  };
  sync(h);
}
