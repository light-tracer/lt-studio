import {
  adoptOriginals,
  adoptPublished,
  applyGallery,
  describeChanges,
  galleryChanges,
  imageFile,
  mergeGallery,
  needsAlt,
  rememberOriginal,
  textFields,
  textLimits,
  titleOf,
  type GalleryOperation,
} from './gallery.js';
import { ask } from './confirm.js';
import {
  closeUp,
  compareWebp,
  defaultQuality,
  encodeWebp,
  kind,
  loadPicture,
  saving,
  weight,
} from './gallery-webp.js';
import type { Request } from './bridge.js';
import type { Command, Gallery, GalleryDraft, GalleryFile, GalleryItem } from './remote.js';

const api = window.studio;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const button = (s: string) => $<HTMLButtonElement>(s);
const modal = $<HTMLDialogElement>('#gallery-dialog');
const body = $('#gallery-body');
const grid = $('#gallery-grid');
const details = $('#gallery-details');
const gate = $('#gallery-gate');
const cards = new Map<string, HTMLLIElement>();
let origin = '';
let notify: (message: string) => void;
let draft: GalleryDraft | null = null;
let past: GalleryItem[][] = [];
let future: GalleryItem[][] = [];
let selected = '';
let dragged = '';
let busy = false;
let signingIn = false;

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
const say = (text: string, failed = false) => {
  $('#gallery-message').textContent = text;
  $('#gallery-message').classList.toggle('failed', failed);
};
const reason = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^(Error: )+/, '');
const pending = () => (draft ? describeChanges(draft.base.items, draft.items) : '');
const itemOf = (key: string) => draft?.items.find((item) => item.key === key);

async function send(command: Command) {
  const result = await api.remote(command);
  if (result.error) throw Error(result.error.replace(/^Error: /, ''));
  return result;
}
function store(next: GalleryDraft) {
  api.storeGallery(next);
  draft = next;
}
const originals = () => draft!.originals || {};
const originalOf = (item: GalleryItem): GalleryFile | undefined => originals()[item.key];
function setItems(items: GalleryItem[], base = draft!.base, from = originals()) {
  store({ version: draft!.version + 1, base, items, originals: from });
}
function change(operations: GalleryOperation[], from = originals()) {
  const before = draft!.items;
  const items = applyGallery(before, operations);
  if (JSON.stringify(items) === JSON.stringify(before)) return false;
  setItems(items, draft!.base, from);
  past.push(before);
  future = [];
  return true;
}
function travel(from: GalleryItem[][], to: GalleryItem[][]) {
  const items = from.at(-1);
  if (!items || busy) return;
  to.push(draft!.items);
  from.pop();
  setItems(items);
  draw();
}
function rebase(server: Gallery) {
  const before = draft!;
  const items = mergeGallery(before.base.items, before.items, server.items);
  const edited = !!pending();
  // Earlier steps predate the server's changes and would silently revert them.
  past = [];
  future = [];
  setItems(items, server);
  return edited;
}
async function refresh() {
  const server = (await send({ op: 'gallery' })).gallery!;
  draft ??= api.loadGallery();
  if (!draft) store({ version: 1, base: server, items: server.items });
  else if (draft.base.etag === server.etag) draft.base.publisher = server.publisher;
  else if (rebase(server))
    return 'The gallery changed on the server. Your draft now includes those changes.';
  return '';
}

function drawCards() {
  const items = draft!.items;
  for (const [key, card] of cards)
    if (!itemOf(key)) {
      card.remove();
      cards.delete(key);
    }
  items.forEach((item, index) => {
    let card = cards.get(item.key);
    if (!card) {
      card = document.createElement('li');
      card.dataset.key = item.key;
      card.draggable = true;
      const b = add(card, 'button');
      b.type = 'button';
      const img = add(b, 'img');
      img.draggable = false;
      img.loading = 'lazy';
      add(b, 'span', '', 'gallery-position');
      add(b, 'strong');
      add(b, 'small');
      b.onclick = () => choose(item.key);
      b.onkeydown = (e) => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (!step || !e.altKey) return;
        e.preventDefault();
        reposition(item.key, draft!.items.findIndex((other) => other.key === item.key) + 1 + step);
        b.focus();
      };
      cards.set(item.key, card);
    }
    const isNew = item.id === null;
    const b = card.querySelector('button')!;
    b.setAttribute('aria-pressed', String(item.key === selected));
    b.setAttribute(
      'aria-label',
      index + 1 + '. ' + item.name + (needsAlt(item) ? ', needs alt text' : ''),
    );
    const img = card.querySelector('img')!;
    if (img.getAttribute('src') !== item.thumb) img.src = item.thumb;
    img.alt = '';
    card.querySelector('.gallery-position')!.textContent = String(index + 1);
    card.querySelector('strong')!.textContent = item.name;
    const note = card.querySelector('small')!;
    note.textContent = [isNew && 'New', needsAlt(item) && 'Needs alt text'].filter(Boolean).join(' · ');
    // Moving a focused card drops its focus, so only touch cards that are out of place.
    if (grid.children[index] !== card) grid.insertBefore(card, grid.children[index] || null);
  });
}
function drawBar() {
  const summary = pending();
  const open = button('#gallery');
  open.classList.toggle('dirty', !!summary);
  open.title = 'Homepage gallery' + (summary ? ' · Unpublished: ' + summary : '');
  if (!draft) return;
  const { items, base } = draft;
  $('#gallery-summary').textContent =
    items.length + (items.length === 1 ? ' image' : ' images') + ' on ' + new URL(origin).host;
  $('#gallery-status').textContent = !summary
    ? 'No unpublished changes'
    : 'Draft: ' + summary + (base.publisher ? '' : '. Publishing requires the Blog Publishers role');
  button('#gallery-undo').disabled = !past.length;
  button('#gallery-redo').disabled = !future.length;
  button('#gallery-discard').disabled = !summary;
  button('#gallery-publish').disabled = !summary || !base.publisher;
}
function drawDetails() {
  // An agent or the server may update the draft while someone is typing.
  if (humanEditing()) return;
  details.replaceChildren();
  const item = itemOf(selected);
  if (!item) {
    add(
      details,
      'p',
      'Select an image to edit it. Drag images to reorder them, or drop files here to add them.',
    );
    return;
  }
  const key = item.key;
  const picture = add(details, 'img');
  picture.src = item.src;
  picture.alt = item.alt;
  const file = add(details, 'div', '', 'gallery-file');
  const about = add(file, 'small', kind(item.src));
  void describeFile(item).then((text) => (about.textContent = text));
  const tools = add(file, 'div', '', 'row');
  const open = add(tools, 'button', 'Open file');
  open.title =
    item.id === null ? 'Open in the default image app' : 'Open the published file in the browser';
  open.onclick = () => run(() => api.openFile(item.src));
  add(tools, 'button', 'Download…').onclick = () =>
    run(async () => {
      const path = await api.saveFile(item.src, titleOf(item.id === null ? item.name : item.src));
      if (path) say('Saved to ' + path);
    });
  const source = originalOf(item);
  const convert = add(tools, 'button', source ? 'Adjust WebP…' : 'Convert to WebP…');
  convert.onclick = () => void toWebp(key);
  if (source) {
    const back = add(tools, 'button', 'Return original ' + kind(source.src));
    back.onclick = () => {
      if (!edit([{ op: 'return', key, file: source }])) return;
      selected = source.key;
      draw();
      say('The original ' + kind(source.src) + ' is back in the draft.');
    };
  }
  const field = (label: string, tag: 'input' | 'textarea', value: string, hint: string) => {
    const wrapper = add(details, 'label', label);
    const el = add(wrapper, tag);
    el.value = value;
    if (hint) add(wrapper, 'small', hint);
    return el;
  };
  const place = field(
    'Position',
    'input',
    String(draft!.items.indexOf(item) + 1),
    '',
  ) as HTMLInputElement;
  place.type = 'number';
  place.min = '1';
  place.max = String(draft!.items.length);
  place.onchange = () => reposition(key, Number(place.value));
  const labels = { name: 'Name', alt: 'Alt text', description: 'Caption' };
  const hints = {
    name: 'Internal, helps you find the image.',
    alt: 'Describe the render, not its file name. Slides built into the Webflow page keep the alt text set there.',
    description: 'Public. Sent to the site with the image.',
  };
  for (const name of textFields) {
    const el = field(labels[name], name === 'name' ? 'input' : 'textarea', item[name], hints[name]);
    el.dataset.field = name;
    el.maxLength = textLimits[name];
    el.onchange = () => {
      if (edit([{ op: 'update', key, [name]: el.value }])) drawCards();
      el.value = itemOf(key)?.[name] ?? el.value;
      drawBar();
    };
  }
  const row = add(details, 'div', '', 'row');
  add(row, 'button', 'Replace image…').onclick = () =>
    run(async () => {
      const [file] = await api.chooseImages();
      if (file && edit([{ op: 'replace', key, url: file.url }] as GalleryOperation[])) {
        selected = draft!.items.find((other) => other.src === file.url)!.key;
        draw();
      }
    });
  add(row, 'button', 'Remove', 'danger').onclick = () => {
    const index = draft!.items.findIndex((other) => other.key === key);
    if (!edit([{ op: 'remove', key }])) return;
    selected = (draft!.items[index] || draft!.items[index - 1]).key;
    draw();
    cards.get(selected)?.querySelector('button')!.focus();
    say('Removed ' + item.name + ' from the draft. Undo brings it back.');
  };
}
const weights = new Map<string, number>();
async function describeFile(item: GalleryItem) {
  const { src } = item;
  const place =
    item.id === null
      ? 'not published yet'
      : draft!.base.items.some((other) => other.key === item.key)
        ? 'on the site now'
        : 'not in the live gallery';
  try {
    const image = new Image();
    image.src = src;
    if (!weights.has(src)) weights.set(src, (await (await fetch(src)).blob()).size);
    await image.decode();
    const box = image.naturalWidth + ' × ' + image.naturalHeight;
    return [kind(src), box, weight(weights.get(src)!), place].join(' · ');
  } catch {
    return kind(src) + ' · could not be loaded';
  }
}
// Always encodes the first original, so adjusting never compounds the loss.
function useWebp(item: GalleryItem, url: string) {
  const key = applyGallery([item], [{ op: 'replace', key: item.key, url, name: item.name }])[0].key;
  return change(
    [{ op: 'replace', key: item.key, url, name: item.name }],
    rememberOriginal(originals(), item, key),
  )
    ? key
    : item.key;
}
async function toWebp(key: string) {
  await run(async () => {
    const item = itemOf(key)!;
    const chosen = await compareWebp(item.name, (originalOf(item) || item).src);
    if (!chosen) return;
    const url = await api.storeWebp(await chosen.blob.arrayBuffer());
    if (url === item.src) return;
    selected = useWebp(item, url);
    say(
      'WebP is in the draft: ' +
        weight(chosen.before) +
        ' → ' +
        weight(chosen.after) +
        '. Undo or “Return original” brings the old file back.' +
        (needsAlt(item) ? ' Write alt text: a new file no longer gets it from the Webflow page.' : ''),
    );
  }, 'Loading the original…');
  draw();
}
function draw() {
  drawBar();
  if (!modal.open || !draft) return;
  drawCards();
  drawDetails();
}
function choose(key: string) {
  selected = key;
  drawCards();
  drawDetails();
}
// Reports a rejected edit in the dialog, where a toast would stay behind it.
function edit(operations: GalleryOperation[]) {
  try {
    say('');
    return change(operations);
  } catch (e) {
    say(reason(e), true);
    return false;
  }
}
function reposition(key: string, position: number) {
  const target = Math.max(1, Math.min(Math.round(position) || 1, draft!.items.length));
  edit([{ op: 'move', key, position: target }]);
  selected = key;
  draw();
}
async function run(task: () => Promise<void>, label = '') {
  if (busy) return;
  busy = true;
  body.inert = true;
  modal.setAttribute('aria-busy', 'true');
  for (const id of ['undo', 'redo', 'add', 'discard', 'publish'])
    button('#gallery-' + id).disabled = true;
  say(label);
  try {
    await task();
    if ($('#gallery-message').textContent === label) say('');
  } catch (e) {
    say(reason(e), true);
  } finally {
    busy = false;
    body.inert = false;
    modal.removeAttribute('aria-busy');
    button('#gallery-add').disabled = !draft || !gate.hidden;
    if (gate.hidden) drawBar();
  }
}
async function addFiles(files: { url: string; name: string }[]) {
  if (!files.length) return;
  const count = draft!.items.length;
  change(files.map(({ url, name }) => ({ op: 'add', url, name: titleOf(name) })));
  selected = draft!.items[count].key;
  draw();
  cards.get(selected)?.scrollIntoView({ block: 'nearest' });
  say('Added ' + files.length + ' to the end of the draft. Write alt text before publishing.');
}
function block(text: string, action: string, handler: () => Promise<void>) {
  gate.replaceChildren();
  add(gate, 'p', text);
  add(gate, 'button', action, 'primary').onclick = handler;
  gate.hidden = false;
  body.hidden = true;
  for (const id of ['undo', 'redo', 'discard', 'publish']) button('#gallery-' + id).disabled = true;
}
async function load() {
  await run(async () => {
    try {
      const message = await refresh();
      gate.hidden = true;
      body.hidden = false;
      draw();
      say(message);
    } catch (e) {
      const text = reason(e);
      if (!/^Sign in/.test(text)) return block(text, 'Try again', load);
      block('Sign in in your browser to edit the gallery.', 'Sign in with Light Tracer', async () => {
        let ok = false;
        signingIn = true;
        await run(async () => {
          await send({ op: 'login' });
          ok = true;
        }, 'Finish signing in in your browser…');
        signingIn = false;
        if (ok) await load();
      });
    }
  }, 'Loading the gallery…');
}
async function publish() {
  const { base, items } = draft!;
  const missing = items.filter(
    (item) => needsAlt(item) && !base.items.some((old) => old.key === item.key),
  );
  if (
    !(await ask(
      'Publish to the homepage of ' + new URL(origin).host + '?',
      pending() +
        '. Visitors see the change right away.' +
        (missing.length ? ' ' + missing.length + ' new without alt text.' : ''),
      'Publish',
    ))
  )
    return;
  await run(async () => {
    const reply = await send({ op: 'publishGallery', etag: base.etag, items });
    if (reply.galleryConflict) {
      rebase(reply.galleryConflict);
      draw();
      return say(
        'The gallery changed on the server. Nothing was published. Review the merged draft.',
        true,
      );
    }
    const published = reply.gallery!;
    const index = items.findIndex((item) => item.key === selected);
    past = [...past.map((s) => adoptPublished(s, items, published)), base.items];
    future = [];
    setItems(published.items, published, adoptOriginals(originals(), items, published));
    selected = published.items[index]?.key || '';
    draw();
    say('Published. The homepage gallery now has ' + published.items.length + ' images.');
  }, 'Uploading and publishing…');
}

function describe(item: GalleryItem, index: number) {
  const { key, id, name, alt, description } = item;
  return {
    key,
    position: index + 1,
    name,
    alt,
    description,
    new: id === null,
    needsAlt: needsAlt(item),
    file: item.id === null ? 'local, not published' : new URL(item.src, origin).href,
    format: kind(item.src),
    ...(originalOf(item) ? { original: kind(originalOf(item)!.src) } : {}),
  };
}
function humanEditing() {
  const el = document.activeElement as HTMLInputElement | null;
  const field = el?.dataset.field as (typeof textFields)[number] | undefined;
  return !!field && details.contains(el) && el!.value !== itemOf(selected)?.[field];
}
function state() {
  const { version, base, items } = draft!;
  return {
    version,
    server: origin,
    canPublish: base.publisher,
    unpublished: pending() ? galleryChanges(base.items, items) : null,
  };
}
async function convertForAgent(req: Request, stale: () => void) {
  const item = itemOf(req.key!);
  if (!item) throw Error('No gallery image ' + req.key + '. Read the gallery again.');
  const source = originalOf(item) || item;
  const percent = req.quality ?? defaultQuality;
  const before = await loadPicture(source.src);
  const after = await encodeWebp(before.bitmap, percent, req.width);
  const report = {
    from: {
      format: kind(source.src),
      bytes: before.bytes,
      width: before.bitmap.width,
      height: before.bitmap.height,
    },
    to: {
      format: 'WEBP',
      quality: percent,
      bytes: after.bytes,
      width: after.bitmap.width,
      height: after.bitmap.height,
    },
    saving: saving(before.bytes, after.bytes),
    png: closeUp(before.bitmap, after.bitmap),
  };
  if (req.preview) return { applied: false, ...report };
  if (after.bytes >= before.bytes)
    throw Error('WebP would be ' + report.saving + '. Lower the quality.');
  const url = await api.storeWebp(await after.blob.arrayBuffer());
  stale();
  if (busy || humanEditing()) throw Error('Human edit in progress. Read again.');
  const chosen = selected === item.key;
  const key = url === item.src ? item.key : useWebp(item, url);
  if (chosen) selected = key;
  draw();
  const text = 'MCP · Converted ' + item.name + ' to WebP';
  if (modal.open) say(text);
  else notify(text + '. Review it in Gallery.');
  return { applied: true, key, needsAlt: needsAlt(item), version: draft!.version, ...report };
}
export async function serveGallery(req: Request) {
  // The draft must stay as the confirmation describes it.
  if (busy || document.querySelector('#confirm[open]')) throw Error('Gallery busy, retry shortly.');
  if (humanEditing()) throw Error('Human edit in progress. Wait for save or cancel.');
  if (req.name === 'galleryRead') {
    let message = '';
    // A plain lock: run() would report the failure in the dialog instead of to the agent.
    busy = true;
    try {
      const version = draft?.version;
      message = await refresh();
      if (draft!.version !== version && gate.hidden) draw();
    } finally {
      busy = false;
    }
    return { ...state(), ...(message ? { message } : {}), items: draft!.items.map(describe) };
  }
  if (!draft) throw Error('Call gallery_read first.');
  if (req.name === 'galleryImage') {
    const item = itemOf(req.key!);
    if (!item) throw Error('No gallery image ' + req.key + '. Read the gallery again.');
    const image = new Image();
    image.src = item.src;
    await image.decode();
    const scale = Math.min(1, 768 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return {
      key: item.key,
      name: item.name,
      alt: item.alt,
      width: image.naturalWidth,
      height: image.naturalHeight,
      png: canvas.toDataURL('image/png').replace(/^.*,/, ''),
    };
  }
  const stale = () => {
    if (req.version !== draft!.version)
      throw Error('Stale gallery version, current ' + draft!.version + '. Read again.');
  };
  stale();
  if (req.name === 'galleryWebp') return convertForAgent(req, stale);
  const operations: GalleryOperation[] = [];
  for (const operation of req.galleryOperations!) {
    if (operation.op === 'return') {
      const item = itemOf(operation.key);
      const file = item && originalOf(item);
      if (!file) throw Error('Image ' + operation.key + ' has no original to return to.');
      operations.push({ ...operation, file });
      continue;
    }
    if (!('path' in operation)) {
      operations.push(operation);
      continue;
    }
    const { path, ...rest } = operation;
    if (!imageFile.test(path)) throw Error('Use a JPEG, PNG or WebP image.');
    const { url } = await api.import(path);
    operations.push({
      ...rest,
      url,
      name: ('name' in rest && rest.name) || titleOf(path),
    } as GalleryOperation);
  }
  stale();
  if (busy || humanEditing()) throw Error('Human edit in progress. Read again.');
  const changed = change(operations);
  if (changed) {
    if (!itemOf(selected)) selected = '';
    draw();
    if (modal.open) say('MCP · ' + req.label);
    else notify('MCP · ' + req.label + '. Review it in Gallery.');
  }
  return { ...state(), changed, items: draft!.items.map(describe) };
}

export function setupGallery(site: string, toast: (message: string) => void) {
  origin = site;
  notify = toast;
  draft = api.loadGallery();
  drawBar();
  button('#gallery').onclick = () => {
    modal.showModal();
    if (!busy) void load();
  };
  button('#gallery-close').onclick = () => modal.close();
  modal.onclose = () => {
    if (signingIn) void api.remote({ op: 'cancelLogin' });
  };
  // Escape closes the dialog before the browser reports the edited field.
  modal.oncancel = () => (document.activeElement as HTMLElement | null)?.blur();
  modal.onkeydown = (e) => {
    const typing = (e.target as HTMLElement).matches('input,textarea');
    if (typing || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
    e.preventDefault();
    travel(...((e.shiftKey ? [future, past] : [past, future]) as [GalleryItem[][], GalleryItem[][]]));
  };
  button('#gallery-undo').onclick = () => travel(past, future);
  button('#gallery-redo').onclick = () => travel(future, past);
  button('#gallery-add').onclick = () => run(async () => addFiles(await api.chooseImages()));
  button('#gallery-discard').onclick = async () => {
    const agreed = await ask(
      'Discard the gallery draft?',
      'Not published: ' + pending() + '. Undo brings it back while LT Studio is open.',
      'Discard draft',
      true,
    );
    if (!agreed) return;
    past.push(draft!.items);
    future = [];
    setItems(draft!.base.items);
    draw();
    say('Draft discarded.');
  };
  button('#gallery-publish').onclick = () => void publish();

  const unmark = () =>
    grid.querySelectorAll('.before,.after').forEach((el) => el.classList.remove('before', 'after'));
  const slot = (e: DragEvent) => {
    const card = (e.target as HTMLElement).closest<HTMLLIElement>('li');
    if (!card) return;
    const box = card.getBoundingClientRect();
    return { card, after: e.clientX > box.left + box.width / 2 };
  };
  grid.ondragstart = (e) => {
    dragged = (e.target as HTMLElement).closest<HTMLLIElement>('li')?.dataset.key || '';
    e.dataTransfer!.effectAllowed = 'move';
    e.dataTransfer!.setData('text/plain', itemOf(dragged)?.name || '');
  };
  grid.ondragend = () => {
    dragged = '';
    unmark();
  };
  body.ondragover = (e) => {
    e.preventDefault();
    unmark();
    e.dataTransfer!.dropEffect = dragged ? 'move' : 'copy';
    const target = dragged && slot(e);
    if (target && target.card.dataset.key !== dragged)
      target.card.classList.add(target.after ? 'after' : 'before');
  };
  body.ondragleave = unmark;
  body.ondrop = (e) => {
    e.preventDefault();
    unmark();
    if (!dragged) {
      const files = Array.from(e.dataTransfer?.files || []);
      if (!files.length) return;
      if (!files.every((file) => imageFile.test(file.name)))
        return say('Use JPEG, PNG or WebP images.', true);
      void run(async () =>
        addFiles(await Promise.all(files.map(async (f) => ({ ...(await api.file(f)), name: f.name })))),
      );
      return;
    }
    const target = slot(e);
    if (!target || target.card.dataset.key === dragged) return;
    const others = draft!.items.filter((item) => item.key !== dragged);
    const index = others.findIndex((item) => item.key === target.card.dataset.key);
    reposition(dragged, index + 1 + Number(target.after));
  };
}
