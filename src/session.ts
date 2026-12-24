import { safeStorage } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { work } from './runtime.js';

type Tokens = { access_token: string; refresh_token: string; expires_in: number };
const signIn = 'Sign in with the Server button.';

async function secureStorage() {
  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
    return false;
  return safeStorage.isAsyncEncryptionAvailable();
}

// Only the Electron main process handles credentials. The access token stays
// in memory. An origin-bound refresh token is the only persistent credential.
export class StudioSession {
  private file: string;
  private refresh = '';
  private access = '';
  private deadline = 0;
  private queue = Promise.resolve();
  warning?: string;

  constructor(private origin: string) {
    const key = createHash('sha256').update(origin).digest('hex');
    this.file = join(work, 'session-' + key + '.bin');
  }

  // All consumers, including concurrent image requests, must share one
  // rotation. A second use of a refresh token revokes the whole session.
  private serial<T>(fn: () => Promise<T>) {
    const result = this.queue.then(fn);
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private async load() {
    if (this.refresh) return;
    let encrypted: Buffer;
    try {
      encrypted = await readFile(this.file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw e;
    }
    if (!(await secureStorage()))
      throw Error('Unlock your system credential store to resume LT Studio.');
    const { result } = await safeStorage.decryptStringAsync(encrypted);
    const saved = JSON.parse(result);
    if (saved.origin !== this.origin || typeof saved.refresh !== 'string')
      throw Error('Saved session does not match this server.');
    this.refresh = saved.refresh;
  }

  private async clear() {
    this.access = this.refresh = '';
    this.deadline = 0;
    this.warning = undefined;
    await rm(this.file, { force: true });
  }

  private async exchange(fields: Record<string, string>) {
    const response = await fetch(this.origin + '/auth/token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ client_id: 'lt-studio', ...fields }),
    });
    if (!response.ok) {
      if (response.status === 400 && fields.grant_type === 'refresh_token') {
        await this.clear();
        throw Error(signIn);
      }
      throw Error('Studio sign-in failed (' + response.status + '). Check your account permissions.');
    }
    const tokens = (await response.json()) as Tokens;
    if (!tokens.access_token || !tokens.refresh_token || !(tokens.expires_in > 0))
      throw Error('The server does not support persistent LT Studio sessions.');
    this.access = tokens.access_token;
    this.deadline = Date.now() + (tokens.expires_in - 60) * 1000;
    this.refresh = tokens.refresh_token;
    const tmp = this.file + '.' + randomUUID();
    try {
      if (!(await secureStorage())) throw Error('Credential storage unavailable');
      const encrypted = await safeStorage.encryptStringAsync(
        JSON.stringify({ origin: this.origin, refresh: this.refresh }),
      );
      await writeFile(tmp, encrypted, { mode: 0o600, flag: 'wx' });
      await rename(tmp, this.file);
      this.warning = undefined;
    } catch {
      this.warning = 'Secure storage unavailable. Sign in again after closing LT Studio.';
      await rm(tmp, { force: true }).catch(() => {});
      await rm(this.file, { force: true }).catch(() => {});
    }
  }

  login(code: string, redirect_uri: string, code_verifier: string) {
    return this.serial(() =>
      this.exchange({ grant_type: 'authorization_code', code, redirect_uri, code_verifier }),
    );
  }

  logout() {
    return this.serial(async () => {
      const refresh_token = this.refresh;
      await this.clear();
      if (!refresh_token) return;
      const res = await fetch(this.origin + '/api/studio/logout', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({ refresh_token }),
      });
      if (!res.ok) throw Error('Signed out locally. Server revocation failed.');
    });
  }

  private bearer() {
    return this.serial(async () => {
      if (!this.access || Date.now() >= this.deadline) {
        await this.load();
        if (!this.refresh) throw Error(signIn);
        await this.exchange({ grant_type: 'refresh_token', refresh_token: this.refresh });
      }
      return this.access;
    });
  }

  async request(path: string, options: RequestInit = {}) {
    const token = await this.bearer();
    const headers = new Headers(options.headers);
    headers.set('Authorization', 'Bearer ' + token);
    const response = await fetch(this.origin + '/api/studio/' + path, {
      signal: AbortSignal.timeout(20000),
      ...options,
      headers,
      redirect: 'error',
    });
    if (response.status === 401 && token === this.access) this.deadline = 0;
    return response;
  }
}
