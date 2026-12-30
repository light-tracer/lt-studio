import { setServerPreview } from './image-view.js';
import { current, initial, commit, metadataOf, type History } from './document.js';
import type { Fields, Metadata, MetadataPatch, Library, Version, Command, Snapshot } from './remote.js';
import { diffWordsWithSpace, formatPatch, structuredPatch } from 'diff';
import { decide, mergeText, mergeValue, type Choice, type Clash } from './merge.js';
import { ask } from './confirm.js';

const api = window.studio;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const button = (s: string) => $<HTMLButtonElement>(s);
const modal = $<HTMLDialogElement>('#server-dialog');
const panel = $('#workspace');
let library: Library | undefined;
let running = false;
let saving = false;
export interface Host {
  origin: string;
  read(): History;
  write(next: History, repaint: boolean): Promise<void>;
  notify(message: string): void;
  // Commits text that is still being typed. False while an agent holds the document.
  settle(): boolean;
}
let host: Host;
const get = () => host.read();
const site = () => new URL(host.origin).host;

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
async function run(fn: () => void | Promise<void>, wait = 'Waiting for the server…', cancel = false) {
  if (running) return;
  running = true;
  panel.inert = true;
  $('#server-error').textContent = '';
  $('#server-wait span').textContent = wait;
  $('#server-wait').hidden = false;
  button('#server-cancel').hidden = !cancel;
  modal.setAttribute('aria-busy', 'true');
  try {
    await fn();
  } catch (e) {
    if (signedOut(e)) signIn();
    else if (get().remote?.conflict && !panel.querySelector('.conflict')) resolveView();
    else $('#server-error').textContent = reason(e);
  } finally {
    panel.inert = false;
    running = false;
    $('#server-wait').hidden = true;
    modal.removeAttribute('aria-busy');
  }
}
export const reason = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^(Error: )+/, '');
const signedOut = (e: unknown) => /^Sign in /.test(reason(e));
let resume: () => void | Promise<void> = list;
// Shows a view and returns to it after signing in.
function open(view: () => void | Promise<void>, wait?: string) {
  if (running) return;
  resume = view;
  panel.replaceChildren();
  modal.classList.remove('review', 'wide');
  if (!modal.open) modal.showModal();
  void run(view, wait).then(() => {
    if (!panel.childElementCount) {
      heading('Light Tracer');
      const retry = add('button', 'Try again');
      retry.className = 'primary';
      retry.onclick = () => open(view);
    }
  });
}
async function send(c: Command) {
  const result = await api.remote(c);
  if (result.error) throw Error(reason(result.error));
  return result;
}
function local(h: History) {
  return { ...h.remote!.fields, contents: current(h) };
}
function equal(a: Fields, b: Fields) {
  return (Object.keys(a) as (keyof Fields)[]).every((k) => a[k] === b[k]);
}
export const dirtyArticle = (h: History) => dirty(h);
const dirty = (h: History) => !!h.remote && !equal(local(h), h.remote.base.fields);
function attached(h: History) {
  if (!h.remote || h.remote.origin !== host.origin) throw Error('Open an article on this server first.');
  return h.remote;
}
function adapt(h: History, base: Version): History {
  return { ...h, remote: { base, origin: host.origin, fields: base.fields } };
}
function install(h: History, repaint = true) {
  return host.write({ ...h, generation: get().generation + 1 }, repaint);
}
const live = (base: Version) => base.visibility !== 'draft' && base.live !== null;
export function saveState(h: History): { text: string; saved: boolean } {
  const r = h.remote;
  if (!r) return { text: 'Saved on this computer', saved: true };
  const { base } = r;
  if (r.conflict) return { text: 'Conflict with r' + r.conflict.head, saved: false };
  if (dirty(h)) return { text: 'Unsaved draft · edits are only on this computer', saved: false };
  const place = !live(base)
    ? 'not public'
    : (base.live === base.head ? '' : 'r' + base.live + ' ') +
      (base.visibility === 'unlisted' ? 'live, unlisted' : 'live');
  return { text: 'Draft r' + base.head + ' on the server · ' + place, saved: true };
}
export const isSaving = () => saving;
// Text that is still being typed counts, so Save must be clickable before it is applied.
export function typed() {
  const r = get().remote;
  if (r && !saving) button('#save').disabled = false;
}
export function serverStatus() {
  const h = get();
  const r = h.remote;
  const name = r?.fields.title || 'Local sample';
  $('#article-name').textContent = name;
  button('#articles').title = r
    ? name + ' · /blog/' + r.base.slug + '/ · Open another article'
    : 'Open an article';
  const save = button('#save');
  save.textContent = saving ? 'Saving…' : r?.conflict ? 'Resolve…' : 'Save draft';
  save.disabled = saving || !r || !(dirty(h) || r.conflict);
  save.classList.toggle('dirty', !!r && (dirty(h) || !!r.conflict));
  save.title = !r
    ? 'The local sample stays on this computer'
    : r.conflict
      ? 'Someone else saved this article. Combine both versions.'
      : dirty(h)
        ? 'Save your edits to the server. Readers see them only after publishing.'
        : 'Everything is saved to the server';
  const publish = button('#publish');
  publish.disabled = saving || !r;
  publish.title = r
    ? 'See the article in the site template, then publish it'
    : 'Open a server article first';
  document.title = name + ' · LT Studio';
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
export async function resolveConflict(h: History, merged: Fields, actor: 'You' | 'MCP' = 'MCP') {
  const remote = attached(h).conflict;
  if (!remote) throw Error('Read the conflict first.');
  const next = commit(
    h,
    h.generation,
    [{ op: 'replaceDocument', html: merged.contents }],
    actor,
    'Merge server changes',
    metadataOf(merged),
  );
  await install({ ...next, remote: { origin: host.origin, base: remote, fields: merged } });
  return { generation: get().generation, server: info(get()) };
}
function verify(h: History) {
  if (h.generation !== get().generation)
    throw Error('The article changed while waiting for the server. Try again.');
}
async function stale(h: History, conflict: Version): Promise<never> {
  verify(h);
  await install({ ...h, remote: { ...attached(h), conflict } }, false);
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
    metadataOf(saved.fields),
  );
  await install(adapt(next, saved));
  return { generation: get().generation, server: info(get()), restoredFrom: number };
}
export const fieldNames: Record<keyof Metadata, string> = {
  title: 'Title',
  tags: 'Tags',
  description: 'Description',
  meta_title: 'SEO title',
  meta_description: 'SEO description',
  preview_image: 'Cover',
};
const metadataKeys: (keyof Metadata)[] = [
  'title',
  'tags',
  'description',
  'meta_title',
  'meta_description',
  'preview_image',
];

export async function updateMetadata(h: History, patch: MetadataPatch, actor: 'You' | 'MCP' = 'MCP') {
  const r = attached(h);
  if (r.conflict) throw Error('Resolve the conflict first.');
  const changes: MetadataPatch = {};
  let provided = false;
  for (const key of metadataKeys) {
    const value = patch[key];
    if (value === undefined) continue;
    provided = true;
    if (key === 'title' && !value.trim()) throw Error('Title is required.');
    if (value !== r.fields[key]) changes[key] = value;
  }
  if (!provided) throw Error('Provide at least one metadata field.');
  const updated = Object.keys(changes) as (keyof Metadata)[];
  if (updated.length) {
    const label = 'Edit ' + updated.map((key) => fieldNames[key].toLowerCase()).join(', ');
    await install(commit(h, h.generation, [], actor, label, changes), false);
  }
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
    metadataOf(saved.fields),
  );
  await install(adapt(next, saved), current(next) !== current(h));
  return { generation: get().generation, server: info(get()) };
}
async function openArticle(id: number) {
  const h = get();
  const base = (await send({ op: 'get', id })).article!;
  verify(h);
  const opened = h.remote?.base.id === id && h.remote.origin === host.origin;
  const stored = opened ? h : api.recall(id);
  let next = adapt(initial(base.fields.contents), base);
  let message = opened ? 'Updated to r' + base.head + '.' : '';
  if (stored?.remote) {
    const edited = dirty(stored);
    if (stored.remote.base.etag === base.etag) {
      next = stored;
      message = opened ? 'Draft r' + base.head + ' is up to date.' : '';
      if (edited)
        message = opened
          ? message + ' Your unsaved edits are untouched.'
          : 'Your unsaved edits from this computer are back.';
    } else if (edited) next = { ...stored, remote: { ...stored.remote, conflict: base } };
  }
  if (next !== h) await install(next);
  if (next.remote!.conflict) return resolveView();
  modal.close();
  if (message) host.notify(message);
}
export const showArticles = () => open(list, 'Loading articles…');
export const refreshArticle = () => open(() => openArticle(attached(get()).base.id));
export async function discardEdits() {
  const h = get();
  const { base } = attached(h);
  const html = base.fields.contents;
  const repaint = html !== current(h);
  await install(
    commit(
      h,
      h.generation,
      [{ op: 'replaceDocument', html }],
      'You',
      'Discard local edits',
      metadataOf(base.fields),
    ),
    repaint,
  );
  host.notify('Back to draft r' + base.head + '. Undo returns your edits.');
}

function heading(title: string, detail = '') {
  panel.replaceChildren();
  modal.classList.remove('review', 'wide');
  $('#server-error').textContent = '';
  add('h2', title).id = 'server-title';
  if (detail) add('p', detail);
  if (library?.warning) add('p', library.warning);
}
function signIn() {
  library = undefined;
  heading('Sign in to ' + site());
  add('p', 'Approve LT Studio in your browser. Your password stays on the website.');
  const login = add('button', 'Sign in with Light Tracer');
  login.className = 'primary';
  login.onclick = () =>
    run(
      async () => {
        library = (await send({ op: 'login' })).library;
        if (get().remote) await install(get());
        await resume();
      },
      'Finish signing in in your browser. LT Studio continues on its own.',
      true,
    );
}
async function list() {
  library = (await send({ op: 'list' })).library!;
  heading('Articles', library.account + ' · ' + site());
  const row = add('div');
  row.className = 'row';
  action('New article', create, row, true);
  action(
    'Local sample',
    async () => {
      if (get().remote) await install({ ...api.recall(0)!, remote: null });
      modal.close();
    },
    row,
  );
  action(
    'Sign out',
    async () => {
      await send({ op: 'logout' });
      resume = list;
      signIn();
    },
    row,
  );

  const filter = add('input');
  filter.type = 'search';
  filter.placeholder = 'Search by title or slug';
  filter.setAttribute('aria-label', 'Search articles');
  const results = add('div');
  results.className = 'articles';
  const now = get().remote;
  const draw = () => {
    results.replaceChildren();
    const query = filter.value.trim().toLowerCase();
    for (const item of library!.articles) {
      if (!(item.title + ' ' + item.slug).toLowerCase().includes(query)) continue;
      const b = action(item.title, () => openArticle(item.id), results);
      const open = now?.base.id === item.id && now.origin === host.origin;
      if (open) b.setAttribute('aria-current', 'true');
      const visible = { published: 'Listed', unlisted: 'Unlisted', draft: 'Not public' }[
        item.visibility
      ];
      const waiting = item.visibility !== 'draft' && item.live !== item.head;
      add(
        'small',
        [open && 'Open now', visible, 'r' + item.head, waiting && 'draft is newer than the live page']
          .filter(Boolean)
          .join(' · '),
        b,
      );
    }
    if (results.childElementCount) return;
    if (!query) add('p', 'No articles yet. Create the first one.', results);
    else {
      add('p', 'No articles match “' + filter.value.trim() + '”.', results);
      add('button', 'Clear search', results).onclick = () => {
        filter.value = '';
        draw();
        filter.focus();
      };
    }
  };
  filter.oninput = draw;
  draw();
}
function input(label: string) {
  return add('input', '', add('label', label));
}
function create() {
  heading('New article', 'Only the team sees it until you publish.');
  const title = input('Title'),
    slug = input('URL slug');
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

// The first Studio save closes the old editing paths for good, so it needs consent.
async function adopts({ base }: { base: Version }) {
  return (
    !!base.head ||
    base.live !== 0 ||
    (await ask(
      'Move this article to LT Studio?',
      'This is its first save here. The legacy web editor and push_blog_post will stop accepting edits for it. The public page does not change.',
      'Save draft',
    ))
  );
}
// Nothing may change locally until the server answers, or its revision would look foreign.
async function store() {
  saving = true;
  for (const part of document.querySelectorAll<HTMLElement>('header, main')) part.inert = true;
  serverStatus();
  try {
    return await saveDraft(get());
  } finally {
    saving = false;
    for (const part of document.querySelectorAll<HTMLElement>('header, main')) part.inert = false;
    serverStatus();
  }
}
export async function save() {
  if (saving || modal.open || !host.settle()) return;
  const h = get();
  if (!h.remote) return host.notify('Saved on this computer. The local sample has no server draft.');
  if (h.remote.conflict) return open(resolveView);
  if (!dirty(h)) return host.notify('Everything is already saved as draft r' + h.remote.base.head + '.');
  try {
    if (!(await adopts(attached(h)))) return;
    const { server } = await store();
    host.notify(
      'Saved as draft r' +
        server!.head +
        '.' +
        (live(attached(get()).base) ? ' The live page is unchanged.' : ''),
    );
  } catch (e) {
    if (signedOut(e)) {
      open(signIn);
      resume = () => {
        modal.close();
        void save();
      };
    } else if (get().remote?.conflict) open(resolveView);
    else host.notify('Not saved. ' + reason(e));
  }
}

function resolveView() {
  const h = get();
  const { base, conflict: server } = attached(h);
  if (!server) return modal.close();
  const mine = local(h);
  heading(
    'Combine your edits with r' + server.head,
    'Someone saved r' + server.head + ' while you were editing r' + base.head + '. Nothing is lost yet.',
  );
  modal.classList.add('wide');
  const parts: [keyof Fields, (string | Clash)[]][] = metadataKeys.map((key) => [
    key,
    [mergeValue(base.fields[key], mine[key], server.fields[key])],
  ]);
  parts.push(['contents', mergeText(base.fields.contents, mine.contents, server.fields.contents)]);
  const clashes = parts.flatMap(([key, list]) =>
    list.filter((p): p is Clash => typeof p !== 'string').map((clash) => ({ key, clash })),
  );
  const choices = new Map<Clash, Choice>();
  const box = add('div');
  box.className = 'conflict';
  add(
    'p',
    clashes.length
      ? 'Edits in different places are combined already. Choose a version for ' +
          (clashes.length === 1 ? 'the place' : clashes.length + ' places') +
          ' you both changed.'
      : 'You edited different places, so both sets of changes fit together.',
    box,
  );
  const radios: HTMLInputElement[] = [];
  const names = { mine: 'Yours', server: 'Server · r' + server.head, both: 'Both, yours first' };
  clashes.forEach(({ key, clash }, index) => {
    const group = add('fieldset', '', box);
    add('legend', key === 'contents' ? 'Article HTML · line ' + clash.line : fieldNames[key], group);
    const diff = diffWordsWithSpace(clash.mine, clash.server, { maxEditLength: 300, timeout: 50 });
    for (const choice of ['mine', 'server', 'both'] as const) {
      if (choice === 'both' && (key !== 'contents' || !clash.mine || !clash.server)) continue;
      const label = add('label', '', group);
      const radio = add('input', '', label);
      radio.type = 'radio';
      radio.name = 'clash-' + index;
      radio.value = choice;
      radio.onchange = () => {
        choices.set(clash, choice);
        apply.disabled = choices.size < clashes.length;
      };
      radios.push(radio);
      add('strong', names[choice], label);
      if (choice === 'both') continue;
      const text = add('pre', '', label);
      if (!clash[choice]) text.textContent = key === 'contents' ? '(removed)' : '(empty)';
      else if (!diff) text.textContent = clash[choice];
      else
        for (const part of diff) {
          if (choice === 'mine' ? part.added : part.removed) continue;
          if (part.added || part.removed) add('mark', part.value, text);
          else text.append(part.value);
        }
    }
  });
  if (clashes.length > 1) {
    const all = add('div', '', box);
    all.className = 'row';
    for (const choice of ['mine', 'server'] as const)
      add('button', choice === 'mine' ? 'Choose all mine' : 'Choose all from server', all).onclick =
        () => {
          for (const radio of radios) if (radio.value === choice) radio.click();
        };
  }
  const row = add('div');
  row.className = 'row';
  const apply = action(
    'Combine and check',
    async () => {
      const merged = Object.fromEntries(
        parts.map(([key, list]) => [
          key,
          list.map((p) => (typeof p === 'string' ? p : decide(p, choices.get(p)!))).join(''),
        ]),
      ) as Fields;
      await resolveConflict(h, merged, 'You');
      modal.close();
      host.notify('Combined with r' + server.head + '. Check the article, then save the draft.');
    },
    row,
    true,
  );
  apply.disabled = !!clashes.length;
  const drop = add('button', 'Drop my edits…', row);
  drop.className = 'danger';
  drop.onclick = async () => {
    const agreed = await ask(
      'Drop your edits?',
      'The article becomes exactly r' + server.head + ' from the server. Undo returns your text.',
      'Drop my edits',
      true,
    );
    if (!agreed) return;
    await run(async () => {
      verify(h);
      await resolveConflict(h, server.fields, 'You');
      modal.close();
      host.notify('Now at draft r' + server.head + '.');
    });
  };
}

export function showPublish() {
  if (saving || !host.settle()) return;
  open(publishView, 'Preparing the site preview…');
}
async function publishView(): Promise<void> {
  const h = get();
  const { base, conflict } = attached(h);
  if (conflict) return resolveView();
  if (dirty(h)) {
    heading(
      'Save your edits first',
      'The site preview and publishing use the draft on the server. Your latest edits are only on this computer.',
    );
    const row = add('div');
    row.className = 'row';
    add('button', 'Cancel', row).onclick = () => modal.close();
    action(
      'Save draft and continue',
      async () => {
        if (!(await adopts(attached(get())))) return;
        await store();
        await publishView();
      },
      row,
      true,
    );
    return;
  }
  library ??= (await send({ op: 'list' })).library!;
  const res = await send({ op: 'preview', id: base.id, etag: base.etag });
  if (res.conflict) return stale(h, res.conflict);
  const proof = res.review!;
  const url = host.origin + '/blog/' + base.slug + '/';
  const isLive = live(base);
  heading(
    'Draft r' + base.head + ' as it looks on the site',
    '/blog/' +
      base.slug +
      '/ · ' +
      (!isLive
        ? 'Not public'
        : (base.live === base.head ? 'This draft is live' : 'Readers see r' + base.live) +
          (base.visibility === 'unlisted' ? ', by link only' : ', listed in the blog')),
  );
  modal.classList.add('review');
  const row = add('div');
  row.className = 'row';
  const iframe = add('iframe');
  iframe.title = 'Site preview';
  if (!library.publisher) {
    add(
      'p',
      'Publishing needs the Blog Publishers role. Ask someone who has it to publish this draft.',
      row,
    );
  } else {
    let visibility = base.visibility === 'unlisted' ? 'unlisted' : 'published';
    const audience = add('fieldset', '', row);
    audience.className = 'audience';
    add('legend', 'Who can find it', audience);
    async function release(target: string, message: string) {
      await run(async () => {
        verify(h);
        const reply = await send({
          op: 'release',
          id: base.id,
          etag: base.etag,
          fingerprint: proof.fingerprint,
          visibility: target,
        });
        if (reply.conflict) return stale(h, reply.conflict);
        await install(adapt(h, reply.article!), false);
        modal.close();
        host.notify(message);
      }, 'Updating the site…');
    }
    if (isLive) {
      const remove = add('button', 'Remove from site…', row);
      remove.className = 'danger';
      remove.onclick = async () => {
        const agreed = await ask(
          'Remove the page from ' + site() + '?',
          url +
            ' stops opening for everyone, old links included. The draft stays here, so you can publish it again.',
          'Remove from site',
          true,
        );
        if (agreed) await release('draft', 'Removed from the site. The draft is kept.');
      };
    }
    const publish = add('button', '', row);
    publish.className = 'primary';
    let loaded = false;
    const same = () => isLive && base.live === base.head && visibility === base.visibility;
    const sync = () => {
      publish.textContent = same()
        ? 'r' + base.head + ' is live'
        : isLive && base.live === base.head
          ? 'Change visibility…'
          : 'Publish r' + base.head + '…';
      publish.disabled = !loaded || same();
    };
    for (const [value, name] of [
      ['published', 'Everyone, listed in the blog'],
      ['unlisted', 'Anyone with the link'],
    ]) {
      const label = add('label', '', audience);
      const radio = add('input', '', label);
      radio.type = 'radio';
      radio.name = 'audience';
      radio.value = value;
      radio.checked = visibility === value;
      label.append(name);
      radio.onchange = () => {
        visibility = value;
        sync();
      };
    }
    publish.onclick = async () => {
      const target = visibility;
      const agreed = await ask(
        (base.live === base.head && isLive ? 'Change visibility of r' : 'Publish r') + base.head + '?',
        url +
          (isLive && base.live !== base.head
            ? ' switches from r' + base.live + ' to r' + base.head
            : ' shows r' + base.head) +
          ' right away. ' +
          (target === 'published'
            ? 'It is listed in the blog.'
            : 'It opens by link and is not listed in the blog.'),
        'Publish',
      );
      if (agreed) await release(target, 'r' + base.head + ' is live at ' + url);
    };
    iframe.onload = () => {
      loaded = true;
      sync();
    };
    sync();
  }
  setServerPreview(iframe, proof.html);
}

export function setupServer(options: Host) {
  host = options;
  button('#articles').onclick = showArticles;
  button('#save').onclick = () => void save();
  button('#publish').onclick = showPublish;
  button('#server-close').onclick = () => modal.close();
  button('#server-cancel').onclick = () => void api.remote({ op: 'cancelLogin' });
  modal.onclose = () => {
    if (running) void api.remote({ op: 'cancelLogin' });
  };
  modal.oncancel = () => {
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
  };
}
