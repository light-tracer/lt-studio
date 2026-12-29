import { setServerPreview } from './image-view.js';
import { current, initial, commit, type History } from './document.js';
import type { Fields, Metadata, MetadataPatch, Library, Version, Command, Snapshot } from './remote.js';
import { createPatch, formatPatch, structuredPatch } from 'diff';

const api = window.studio;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const button = (s: string) => $<HTMLButtonElement>(s);
const modal = $<HTMLDialogElement>('#server-dialog');
const panel = $('#workspace');
let library: Library | undefined;
let running = false;
let get: () => History;
let set: (next: History, repaint: boolean) => Promise<void>;
let origin: string;

function add<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', parent: HTMLElement = panel) {
  const el = document.createElement(tag);
  el.textContent = text;
  parent.append(el);
  return el;
}
function action(text: string, handler: () => void | Promise<void>, parent = panel, primary = false) {
  const b = add('button', text, parent);
  if (primary) b.className = 'primary';
  b.onclick = () => run(handler);
  return b;
}
async function run(fn: () => void | Promise<void>) {
  if (running) return;
  running = true;
  panel.inert = true;
  $('#server-error').textContent = '';
  $('#server-dialog').setAttribute('aria-busy', 'true');
  try {
    await fn();
  } catch (e) {
    $('#server-error').textContent = String(e);
  } finally {
    panel.inert = false;
    running = false;
    $('#server-dialog').removeAttribute('aria-busy');
  }
}
async function send(c: Command) {
  const result = await api.remote(c);
  if (result.error) throw Error(result.error);
  return result;
}
function local(h: History) {
  return { ...h.remote!.fields, contents: current(h) };
}
function equal(a: Fields, b: Fields) {
  return (Object.keys(a) as (keyof Fields)[]).every((k) => a[k] === b[k]);
}
const dirty = (h: History) => !!h.remote && !equal(local(h), h.remote.base.fields);
function attached(h: History) {
  if (!h.remote || h.remote.origin !== origin) throw Error('Open an article on this server first.');
  return h.remote;
}
function adapt(h: History, base: Version): History {
  return { ...h, remote: { base, origin, fields: base.fields } };
}
function install(h: History, repaint = true) {
  return set({ ...h, generation: get().generation + 1 }, repaint);
}
export function serverStatus() {
  const h = get();
  const r = h.remote;
  button('#server').textContent = r
    ? r.conflict
      ? 'Conflict'
      : dirty(h)
        ? 'Save draft…'
        : 'Server · r' + r.base.head
    : 'Server';
  button('#server').classList.toggle('dirty', dirty(h));
  document.title = (r?.fields.title || 'Local sample') + ' · LT Studio';
}
export function info(h: History) {
  if (!h.remote) return null;
  const { base, conflict } = h.remote;
  const { contents, ...metadata } = h.remote.fields;
  return {
    id: base.id,
    slug: base.slug,
    head: base.head,
    live: base.live,
    visibility: base.visibility,
    dirty: dirty(h),
    conflict: !!conflict,
    metadata,
  };
}
export function conflict(h: History) {
  const { base, conflict } = attached(h);
  if (!conflict) throw Error('No pending conflict');
  return {
    generation: h.generation,
    base: base.fields,
    local: local(h),
    remote: conflict.fields,
    remoteHead: conflict.head,
  };
}
export async function resolveConflict(h: History, merged: Fields) {
  const remote = attached(h).conflict;
  if (!remote) throw Error('Read the conflict first.');
  const next = commit(
    h,
    h.generation,
    [{ op: 'replaceDocument', html: merged.contents }],
    'MCP',
    'Merge server changes',
  );
  await install({ ...next, remote: { origin, base: remote, fields: merged } });
  return { generation: get().generation, server: info(get()) };
}
function verify(h: History) {
  if (h.generation !== get().generation) throw Error('Local edits changed. Reopen Server to reconcile.');
}
async function stale(h: History, conflict: Version): Promise<never> {
  verify(h);
  await install({ ...h, remote: { ...attached(h), conflict } }, false);
  if (modal.open) home();
  throw Error('The server changed. Local work is intact. Review the conflict before saving.');
}
export async function serverHistory(h: History) {
  const { base } = attached(h);
  return (await send({ op: 'history', id: base.id })).history!;
}
export async function readRevision(h: History, number: number, preview = false) {
  const { base } = attached(h);
  return (await send({ op: 'revision', id: base.id, number, preview })).snapshot!;
}
export function revisionPatches(from: Snapshot, to: Snapshot) {
  return (Object.keys(from.fields) as (keyof Fields)[])
    .filter((key) => from.fields[key] !== to.fields[key])
    .map((key) => {
      const file = key === 'contents' ? 'article.html' : key;
      return {
        key,
        patch: structuredPatch(
          file,
          file,
          from.fields[key],
          to.fields[key],
          'r' + from.number,
          'r' + to.number,
          { context: 1 },
        ),
      };
    });
}
export function compareRevisions(from: Snapshot, to: Snapshot) {
  const patches = revisionPatches(from, to);
  return {
    from: from.number,
    to: to.number,
    changed: patches.map((p) => p.key),
    patch: patches.map((p) => formatPatch(p.patch)).join('\n'),
  };
}
export function restoreBlocker(h: History) {
  const r = attached(h);
  if (r.conflict) return 'Resolve the conflict before restoring.';
  if (dirty(h)) return 'Save local changes as a draft before restoring.';
  return '';
}
export async function restoreDraft(h: History, number: number, actor: 'You' | 'MCP') {
  verify(h);
  const reason = restoreBlocker(h);
  if (reason) throw Error(reason);
  const { base } = attached(h);
  const response = await send({ op: 'restore', id: base.id, number, etag: base.etag });
  if (response.conflict) return stale(h, response.conflict);
  verify(h);
  const saved = response.article!;
  const next = commit(
    h,
    h.generation,
    [{ op: 'replaceDocument', html: saved.fields.contents }],
    actor,
    'Restore r' + number + ' as draft r' + saved.head,
  );
  await install(adapt(next, saved));
  return { generation: get().generation, server: info(get()), restoredFrom: number };
}
const metadataKeys: (keyof Metadata)[] = [
  'title',
  'tags',
  'description',
  'meta_title',
  'meta_description',
  'preview_image',
];

export async function updateMetadata(h: History, patch: MetadataPatch) {
  const r = attached(h);
  if (r.conflict) throw Error('Resolve the conflict first.');
  const nextFields: Fields = { ...r.fields };
  let provided = false;
  const updated: (keyof Metadata)[] = [];
  for (const key of metadataKeys) {
    const value = patch[key];
    if (value === undefined) continue;
    provided = true;
    if (key === 'title' && !value.trim()) throw Error('Title is required.');
    if (value !== nextFields[key]) {
      nextFields[key] = value;
      updated.push(key);
    }
  }
  if (!provided) throw Error('Provide at least one metadata field.');
  if (updated.length) await install({ ...h, remote: { ...r, fields: nextFields } }, false);
  return {
    generation: get().generation,
    changed: updated.length > 0,
    updated,
    server: info(get()),
  };
}
export async function saveDraft(h: History) {
  const r = attached(h);
  if (r.conflict) throw Error('Resolve the conflict first.');
  const response = await send({ op: 'save', id: r.base.id, etag: r.base.etag, fields: local(h) });
  if (response.conflict) return stale(h, response.conflict);
  verify(h);
  const saved = response.article!;
  const next = commit(
    h,
    h.generation,
    [{ op: 'replaceDocument', html: saved.fields.contents }],
    'You',
    'Use server image URLs',
  );
  await install(adapt(next, saved), next !== h);
  return { generation: get().generation, server: info(get()) };
}
async function openArticle(id: number) {
  const h = get();
  const base = (await send({ op: 'get', id })).article!;
  verify(h);
  const stored = h.remote?.base.id === id && h.remote.origin === origin ? h : api.recall(id);
  let next = adapt(initial(base.fields.contents), base);
  if (stored?.remote) {
    if (stored.remote.base.etag === base.etag) next = stored;
    else if (dirty(stored)) next = { ...stored, remote: { ...stored.remote, conflict: base } };
  }
  await install(next);
  home();
}
function heading(title: string) {
  panel.replaceChildren();
  $('#server-dialog').classList.remove('review');
  add('h2', title);
  add('p', (library ? library.account + ' · ' : '') + origin);
  if (library?.warning) add('p', library.warning);
}
function signIn() {
  heading('Connect to Django');
  add('p', 'Sign in in your browser and approve LT Studio. Your password stays on the website.');
  action(
    'Sign in with Light Tracer',
    async () => {
      library = (await send({ op: 'login' })).library;
      await home();
      if (get().remote) await install(get());
    },
    panel,
    true,
  );
}
async function list() {
  library = (await send({ op: 'list' })).library;
  heading('Articles');
  const row = add('div');
  row.className = 'row';
  action('New article', create, row, true);
  action(
    'Sign out',
    async () => {
      await send({ op: 'logout' });
      library = undefined;
      signIn();
    },
    row,
  );
  action(
    'Local sample',
    async () => {
      if (get().remote) await install({ ...api.recall(0)!, remote: null });
      modal.close();
    },
    row,
  );

  const filter = add('input');
  filter.placeholder = 'Search by title or slug';
  const results = add('div');
  results.className = 'articles';
  const draw = () => {
    results.replaceChildren();
    for (const item of library!.articles) {
      if (!(item.title + ' ' + item.slug).toLowerCase().includes(filter.value.toLowerCase())) continue;
      const b = action(item.title, () => openArticle(item.id), results);
      add(
        'small',
        item.visibility + ' · r' + item.head + (item.live !== item.head ? ' · unpublished changes' : ''),
        b,
      );
    }
  };
  filter.oninput = draw;
  draw();
}
function input(label: string, value: string, parent = panel) {
  const l = add('label', label, parent);
  const field = add('input', '', l);
  field.value = value;
  return field;
}
function create() {
  heading('New article');
  const title = input('Title', ''),
    slug = input('URL slug', '');
  title.oninput = () =>
    (slug.value = title.value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50));
  action(
    'Create private draft',
    async () => {
      const text = title.value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
      const fields = {
        title: title.value,
        tags: '',
        meta_title: '',
        meta_description: '',
        description: '',
        preview_image: '',
        contents: '<h1>' + text + '</h1>\n<p>Start writing here.</p>',
      };
      const doc = (await send({ op: 'create', slug: slug.value, fields })).article!;
      await install(adapt(initial(doc.fields.contents), doc));
      modal.close();
    },
    panel,
    true,
  );
  action('Back', list);
}
function home() {
  const h = get();
  if (!h.remote || h.remote.origin !== origin) {
    return list();
  }
  const r = h.remote,
    base = r.base;
  heading(r.fields.title);
  add('strong', '/blog/' + base.slug + '/');
  add(
    'p',
    base.visibility +
      ' · ' +
      (base.live === null ? 'No live version' : 'Live r' + base.live) +
      ' · Draft r' +
      base.head +
      (dirty(h) ? ' · Local changes' : ''),
  );
  if (r.conflict) {
    add('h2', 'Conflict with r' + r.conflict.head);
    add(
      'p',
      'Close this panel and ask the agent to run page_conflict and page_resolve. Review the merged draft before saving.',
    );
    const describe = ({ contents, ...meta }: Fields) => JSON.stringify(meta, null, 2) + '\n' + contents;
    add(
      'pre',
      createPatch(
        'local → server',
        describe(local(h)),
        describe(r.conflict.fields),
        undefined,
        undefined,
        { context: 1 },
      ),
    );
    action('Use server version', async () => {
      if (!confirm('Replace local edits with the server version?')) return;
      const next = commit(
        h,
        h.generation,
        [{ op: 'replaceDocument', html: r.conflict!.fields.contents }],
        'You',
        'Use server version',
      );
      await install(adapt(next, r.conflict!));
      home();
    });
  } else {
    const labels = {
      title: 'Card title',
      description: 'Description',
      tags: 'Tags',
      preview_image: 'Cover URL',
      meta_title: 'SEO title',
      meta_description: 'SEO description',
    };
    const fields = local(h);
    const controls = add('div');
    controls.className = 'metadata';
    const save = action(
      'Save draft',
      async () => {
        await saveDraft(get());
        home();
      },
      panel,
      true,
    );
    const review = action('Server preview & visibility', () => showReview(get()));
    review.disabled = dirty(h);
    for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
      const el = input(labels[key], fields[key], controls);
      el.oninput = () => {
        fields[key] = el.value;
        review.disabled = !equal(fields, base.fields);
      };
      el.onchange = async () => {
        const now = get();
        await install({ ...now, remote: { ...attached(now), fields: { ...fields } } }, false);
      };
    }
    save.title = 'Only a release changes the public page.';
    if (!base.head && base.live === 0)
      add(
        'p',
        'Saving changes moves this article to LT Studio. The legacy web editor and push_blog_post will stop accepting edits for it.',
      );
  }
  const row = add('div');
  row.className = 'row';
  action('All articles', list, row);
  action('Refresh from server', () => openArticle(base.id), row);
}
async function showReview(h: History) {
  verify(h);
  const { base } = attached(h);
  const res = await send({ op: 'preview', id: base.id, etag: base.etag });
  if (res.conflict) return stale(h, res.conflict);
  const proof = res.review!;
  heading('Review r' + base.head + ' · /blog/' + base.slug + '/');
  modal.classList.add('review');
  const row = add('div');
  row.className = 'row';
  action('Back', home, row);
  const iframe = add('iframe');
  iframe.title = 'Django preview';
  if (library?.publisher) {
    const actions = add('div', '', row);
    actions.className = 'row';
    const select = add('select', '', actions);
    for (const visibility of ['published', 'unlisted', 'draft'] as const) {
      const option = add(
        'option',
        visibility === 'draft'
          ? 'Draft · remove from site'
          : visibility === 'unlisted'
            ? 'Unlisted · anyone with link'
            : 'Published · listed',
        select,
      );
      option.value = visibility;
      option.selected = base.visibility === visibility;
    }
    const release = action(
      'Apply visibility',
      async () => {
        verify(h);
        if (
          !confirm(
            'Set /blog/' +
              base.slug +
              '/ to ' +
              select.value +
              ' using r' +
              base.head +
              ' on ' +
              origin +
              '?',
          )
        )
          return;
        const reply = await send({
          op: 'release',
          id: base.id,
          etag: base.etag,
          fingerprint: proof.fingerprint,
          visibility: select.value,
        });
        if (reply.conflict) return stale(h, reply.conflict);
        await install(adapt(h, reply.article!), false);
        home();
      },
      actions,
      true,
    );
    release.disabled = true;
    iframe.onload = () => (release.disabled = false);
  }
  setServerPreview(iframe, proof.html);
}
export function setupServer(
  site: string,
  read: () => History,
  write: (h: History, repaint: boolean) => Promise<void>,
) {
  origin = site;
  get = read;
  set = write;
  button('#server').onclick = () => {
    modal.showModal();
    run(async () => {
      try {
        library = (await send({ op: 'list' })).library;
        await home();
      } catch (error) {
        library = undefined;
        signIn();
        if (error instanceof Error && !error.message.includes('Sign in with the Server button'))
          $('#server-error').textContent = error.message;
      }
    });
  };
  button('#server-close').onclick = () => modal.close();
  modal.onclose = () => {
    if (running) void api.remote({ op: 'cancelLogin' });
  };
  modal.oncancel = () => {
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
  };
}
