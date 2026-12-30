import { setServerPreview } from './image-view.js';
import { diffWordsWithSpace } from 'diff';
import type { History } from './document.js';
import type { Revision, RevisionList, Snapshot } from './remote.js';
import { highlight } from './highlight.js';
import { ask } from './confirm.js';
import {
  revisionPatches,
  readRevision,
  reason as message,
  refreshArticle,
  showArticles,
  restoreBlocker,
  restoreDraft,
  serverHistory,
} from './workspace.js';
import { ChevronRight, RefreshCw, X, createElement } from 'lucide';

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
function byline(item: Revision) {
  const author = item.author || (item.number === 0 ? 'Original' : 'Unknown author');
  return item.created
    ? author +
        ' · ' +
        new Date(item.created).toLocaleString(undefined, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
    : author;
}

export async function drawHistory(
  sidebar: HTMLElement,
  h: History,
  refresh: () => void,
  notify: (text: string) => void,
) {
  const pane = add(sidebar, 'div', '', 'revisions');
  const top = add(pane, 'div', '', 'row');
  add(top, 'h3', 'Server revisions');
  if (!h.remote) {
    add(
      pane,
      'p',
      'Open a server article to see its saved revisions. Local edits are available through Undo and Redo.',
    );
    add(pane, 'button', 'Open an article', 'primary').onclick = showArticles;
    return;
  }
  const reload = add(top, 'button');
  reload.title = 'Refresh history';
  reload.append(createElement(RefreshCw));
  reload.onclick = refresh;
  const status = add(pane, 'p', 'Loading revisions…');
  try {
    const data = await serverHistory(h);
    if (!pane.isConnected) return;
    const stale = data.etag !== h.remote.base.etag;
    if (stale) {
      status.textContent = 'Someone saved a newer draft. Load it before restoring.';
      add(pane, 'button', 'Load the newer draft', 'primary').onclick = refreshArticle;
    } else status.remove();
    for (const [i, item] of data.revisions.entries()) {
      const row = add(pane, 'button', '', 'revision-row');
      row.dataset.revision = String(item.number);
      const title = add(row, 'span');
      add(title, 'strong', 'r' + item.number);
      if (item.number === data.head) add(title, 'span', 'Draft', 'draft-tag');
      if (item.number === data.live)
        add(title, 'span', data.visibility === 'unlisted' ? 'Live · Unlisted' : 'Live', 'live-tag');
      add(row, 'small', byline(item));
      row.append(createElement(ChevronRight));
      row.onclick = () => openRevision(h, data, i, notify);
    }
  } catch (e) {
    status.textContent = message(e);
    const login = /^Sign in /.test(message(e));
    add(pane, 'button', login ? 'Sign in' : 'Try again', 'primary').onclick = login
      ? showArticles
      : refresh;
  }
}

function renderDiff(body: HTMLElement, before: Snapshot, after: Snapshot) {
  const patches = revisionPatches(before, after);
  if (!patches.length) {
    add(body, 'p', 'These revisions have identical content and metadata.');
    return;
  }
  for (const { key, patch } of patches) {
    for (const hunk of patch.hunks) {
      const label =
        key === 'contents' ? 'Article HTML · line ' + hunk.oldStart : key.replaceAll('_', ' ');
      add(body, 'div', label, 'diff-label');
      const code = add(body, 'pre');
      const lines = hunk.lines.filter((line) => key === 'contents' || !line.startsWith('\\'));
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        // Highlight edits within a single replaced line, e.g. one caption
        // inside a long figure with srcset. Bound work for unrelated lines.
        if (
          line.startsWith('-') &&
          lines[i + 1]?.startsWith('+') &&
          !lines[i - 1]?.startsWith('-') &&
          !lines[i + 2]?.startsWith('+')
        ) {
          const parts = diffWordsWithSpace(line.slice(1), lines[i + 1].slice(1), {
            maxEditLength: 300,
            timeout: 50,
          });
          if (parts) {
            for (const sign of ['-', '+']) {
              const row = add(code, 'span', sign, sign === '-' ? 'hljs-deletion' : 'hljs-addition');
              for (const part of parts) {
                if (sign === '-' ? part.added : part.removed) continue;
                if (part.added || part.removed) add(row, 'mark', part.value);
                else row.append(part.value);
              }
              row.append('\n');
            }
            i++;
            continue;
          }
        }
        add(
          code,
          'span',
          line + '\n',
          line.startsWith('-') ? 'hljs-deletion' : line.startsWith('+') ? 'hljs-addition' : '',
        );
      }
    }
  }
}

function openRevision(h: History, list: RevisionList, index: number, notify: (text: string) => void) {
  const item = list.revisions[index];
  const number = item.number;
  const dialog = add(document.body, 'dialog');
  dialog.id = 'revision-view';
  dialog.setAttribute('aria-labelledby', 'revision-title');
  const header = add(dialog, 'div', '', 'row');
  const title = add(header, 'div');
  add(title, 'h2', 'Revision r' + number).id = 'revision-title';
  add(title, 'p', byline(item));
  const close = add(header, 'button');
  close.title = 'Close';
  close.append(createElement(X));
  close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();

  const tabs = add(dialog, 'div', '', 'revision-tabs');
  const preview = add(tabs, 'button', 'Preview');
  const source = add(tabs, 'button', 'Source');
  const diff = add(tabs, 'button', 'Diff');
  diff.disabled = list.revisions.length < 2;
  const comparison = add(tabs, 'label', 'Compare ');
  const from = add(comparison, 'select');
  from.setAttribute('aria-label', 'Compare from');
  for (const other of list.revisions) {
    if (other.number === number) continue;
    add(from, 'option', 'r' + other.number).value = String(other.number);
  }
  from.value = String(list.revisions[index + 1]?.number ?? list.head);
  comparison.append(' → r' + number);
  const body = add(dialog, 'div', '', 'revision-body');
  const bottom = add(dialog, 'div', '', 'row');
  const reason =
    number === list.head
      ? 'This is the current server draft.'
      : list.etag !== h.remote!.base.etag
        ? 'Load the newer draft before restoring.'
        : restoreBlocker(h);
  const status = add(
    bottom,
    'p',
    reason || 'Restores the article and its metadata. Visibility stays unchanged.',
  );
  status.setAttribute('role', 'status');
  const restore = add(bottom, 'button', 'Restore as draft', 'restore');
  restore.disabled = true;

  let current: Snapshot | undefined;
  let request = 0;
  let restoring = false;
  async function show(mode: HTMLButtonElement) {
    const id = ++request;
    for (const b of [preview, source, diff]) b.setAttribute('aria-pressed', String(mode === b));
    comparison.hidden = mode !== diff;
    body.replaceChildren();
    add(body, 'p', 'Loading…');
    try {
      if (!current || (mode === preview && current.html === undefined)) {
        const response = await readRevision(h, number, mode === preview);
        if (id !== request || !dialog.open) return;
        current = response;
      }
      restore.disabled = !!reason;
      const before = mode === diff ? await readRevision(h, Number(from.value)) : null;
      if (id !== request || !dialog.open) return;
      body.replaceChildren();
      if (before) {
        renderDiff(body, before, current);
      } else if (mode === preview) {
        const frame = add(body, 'iframe');
        frame.title = 'Revision preview';
        setServerPreview(frame, current.html!);
      } else {
        const { contents, ...meta } = current.fields;
        add(body, 'pre', JSON.stringify(meta, null, 2));
        highlight(add(body, 'pre'), contents, 'xml');
      }
    } catch (e) {
      if (id === request) body.textContent = message(e);
    }
  }
  for (const mode of [preview, source, diff]) mode.onclick = () => show(mode);
  from.onchange = () => show(diff);
  dialog.oncancel = (e) => {
    if (restoring) e.preventDefault();
  };
  restore.onclick = async () => {
    if (
      !(await ask(
        'Restore r' + number + ' as a new draft?',
        'Text, cover, tags and SEO of /blog/' +
          list.slug +
          '/ return to r' +
          number +
          '. The live page stays unchanged.',
        'Restore as draft',
      ))
    )
      return;
    restoring = true;
    restore.disabled = close.disabled = tabs.inert = true;
    status.textContent = 'Restoring…';
    try {
      const result = await restoreDraft(h, number, 'You');
      dialog.close();
      notify('Restored r' + number + ' as draft r' + result.server!.head);
    } catch (e) {
      status.textContent = message(e);
    } finally {
      restoring = close.disabled = tabs.inert = false;
    }
  };
  dialog.showModal();
  void show(preview);
}
