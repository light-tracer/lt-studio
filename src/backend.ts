import { app, shell } from 'electron';
import { StudioSession } from './session.js';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { work } from './runtime.js';
import type {
  Command,
  Fields,
  Gallery,
  GalleryItem,
  Result,
  Version,
  Library,
  Review,
  RevisionList,
  Snapshot,
} from './remote.js';

const site = new URL(
  process.env.LT_STUDIO_URL || (app.isPackaged ? 'https://lighttracer.org' : 'http://127.0.0.1:8000'),
);
if (
  site.protocol !== 'https:' &&
  !(site.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(site.hostname))
)
  throw Error('Use HTTPS for non-local servers.');
export const origin = site.origin;
const session = new StudioSession(origin);
let signingIn = false;
let cancelLogin: (() => void) | undefined;
function nonce() {
  return randomBytes(32).toString('base64url');
}
async function login() {
  if (signingIn) throw Error('Sign-in already in progress.');
  signingIn = true;
  try {
    const state = nonce(),
      verifier = nonce();
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const { code, redirect_uri } = await new Promise<{ code: string; redirect_uri: string }>(
      (resolve, reject) => {
        let redirect_uri = '';
        const server = createServer((req, res) => {
          const url = new URL(req.url || '/', redirect_uri);
          if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
            res.writeHead(400).end('Unexpected callback');
            return;
          }
          const code = url.searchParams.get('code');
          res
            .writeHead(200, {
              'Content-Type': 'text/plain',
              'Cache-Control': 'no-store',
              Connection: 'close',
            })
            .end(code ? 'Return to LT Studio to continue.' : 'Sign-in cancelled.');
          stop();
          if (code) resolve({ code, redirect_uri });
          else reject(Error('Sign-in cancelled'));
        });
        const stop = () => {
          clearTimeout(timer);
          server.close();
        };
        const fail = (e: unknown) => {
          stop();
          reject(e);
        };
        const timer = setTimeout(() => fail(Error('Sign-in timed out.')), 180000);
        cancelLogin = () => fail(Error('Sign-in cancelled'));
        server.on('error', fail);
        server.listen(0, '127.0.0.1', () => {
          const address = server.address();
          if (!address || typeof address === 'string') return fail(Error('No callback address'));
          redirect_uri = 'http://127.0.0.1:' + address.port + '/callback';
          const query = new URLSearchParams({
            response_type: 'code',
            client_id: 'lt-studio',
            scope: 'studio',
            state,
            redirect_uri,
            code_challenge: challenge,
            code_challenge_method: 'S256',
          });
          shell.openExternal(origin + '/auth/authorize?' + query).catch(fail);
        });
      },
    );
    await session.login(code, redirect_uri, verifier);
  } finally {
    signingIn = false;
    cancelLogin = undefined;
  }
}
export async function media(path: string, range: string | null) {
  const privateAsset = path.match(/^media\/studio\/([a-f0-9]{64}\.(?:png|webp|jpg|gif))$/);
  if (privateAsset) {
    const res = await session.request('assets/' + privateAsset[1]).catch(() => undefined);
    if (res?.ok) return res;
  }
  return fetch(origin + '/' + path, {
    headers: range ? { range } : {},
    signal: AbortSignal.timeout(20000),
  });
}
async function upload(url: string) {
  const file = new FormData();
  file.append('image', new Blob([new Uint8Array(await readFile(join(work, url)))]), url.slice(9));
  const response = await session.request('assets', {
    method: 'POST',
    body: file,
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) {
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    throw Error('Could not upload image (' + response.status + '). ' + (error || ''));
  }
  return ((await response.json()) as { url: string }).url;
}
async function stage(fields: Fields) {
  const result = { ...fields };
  for (const key of ['contents', 'preview_image'] as const) {
    const urls = new Set(result[key].match(/\/uploads\/[a-f0-9]{64}\.(?:png|jpe?g|gif|webp)/gi));
    for (const url of urls) result[key] = result[key].replaceAll(url, await upload(url));
  }
  return result;
}
async function gallery(change?: { etag: string; items: GalleryItem[] }): Promise<Result> {
  let options: RequestInit = {};
  if (change) {
    const items = [];
    for (const { id, name, alt, description, src } of change.items) {
      const image = id === null ? { asset: (await upload(src)).replace(/^.*\//, '') } : { id };
      items.push({ ...image, name, alt, description });
    }
    options = {
      method: 'PUT',
      headers: { 'If-Match': change.etag, 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
      // The server derives medium and thumbnail files before it answers.
      signal: AbortSignal.timeout(120000),
    };
  }
  const res = await session.request('gallery', options);
  if (!res.headers.get('content-type')?.includes('application/json'))
    throw Error(
      res.status === 404
        ? 'This server does not support gallery editing yet. Update lt-back on ' + origin + '.'
        : 'Unexpected response from ' + origin + ' (' + res.status + ')',
    );
  const data = (await res.json()) as Gallery & { error?: string };
  if (!res.ok && res.status !== 412) throw Error(data.error || 'Server error ' + res.status);
  const state = { ...data, items: data.items.map((item) => ({ ...item, key: String(item.id) })) };
  return res.status === 412 ? { galleryConflict: state } : { gallery: state };
}
export async function remote(c: Command): Promise<Result> {
  try {
    if (c.op === 'gallery') return await gallery();
    if (c.op === 'publishGallery') return await gallery(c);
    if (c.op === 'cancelLogin') {
      cancelLogin?.();
      return {};
    }
    if (c.op === 'logout') {
      await session.logout();
      return {};
    }
    if (c.op === 'login') await login();
    let path = 'articles';
    const hdr: Record<string, string> = {};
    let method = 'GET',
      body: string | undefined;
    if ('id' in c) path += '/' + c.id;
    if ('etag' in c) hdr['If-Match'] = c.etag;
    if (c.op === 'history') path += '/revisions';
    if (c.op === 'revision' || c.op === 'restore') {
      path += '/revisions/' + c.number;
      if (c.op === 'restore') {
        method = 'POST';
        path += '/restore';
      } else if (c.preview) path += '?preview=1';
    }
    if (c.op === 'create' || c.op === 'save') {
      method = c.op === 'create' ? 'POST' : 'PUT';
      body = JSON.stringify({
        fields: await stage(c.fields),
        slug: c.op === 'create' ? c.slug : undefined,
      });
    }
    if (c.op === 'release' || c.op === 'preview') {
      method = 'POST';
      path += '/' + c.op;
      body = JSON.stringify(
        c.op === 'preview' ? {} : { visibility: c.visibility, fingerprint: c.fingerprint },
      );
    }
    if (body) hdr['Content-Type'] = 'application/json';
    const res = await session.request(path, { method, headers: hdr, body });
    if (!res.headers.get('content-type')?.includes('application/json'))
      throw Error('Unexpected response from ' + origin + ' (' + res.status + ')');
    const data: unknown = await res.json();
    if (res.status === 412) return { conflict: data as Version };
    if (!res.ok) throw Error((data as { error?: string }).error || 'Server error ' + res.status);
    if (c.op === 'login' || c.op === 'list')
      return { library: { ...(data as Library), warning: session.warning } };
    if (c.op === 'history') return { history: data as RevisionList };
    if (c.op === 'revision') return { snapshot: data as Snapshot };
    return c.op === 'preview' ? { review: data as Review } : { article: data as Version };
  } catch (e) {
    const offline = e instanceof Error && (e.message === 'fetch failed' || e.name === 'TimeoutError');
    return {
      error: offline
        ? 'Could not reach ' + site.host + '. Check the connection and try again.'
        : String(e),
    };
  }
}
