import type { AppUpdater } from 'electron-updater';

export type UpdateState =
  | { phase: 'checking' | 'current' | 'error' | 'installing' }
  | { phase: 'downloading' | 'ready'; version: string };

export function updates(updater: AppUpdater, notify: (state: UpdateState) => void) {
  updater.autoInstallOnAppQuit = false;
  updater.autoDownload = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;

  let state: UpdateState = { phase: 'current' };
  function set(next: UpdateState) {
    state = next;
    notify(next);
  }
  function failed(error: unknown) {
    console.error('LT Studio update failed', error);
    set({ phase: 'error' });
  }
  updater.on('error', failed);
  updater.on('update-downloaded', ({ version }) => set({ phase: 'ready', version }));

  async function check() {
    if (state.phase !== 'current' && state.phase !== 'error') return;
    set({ phase: 'checking' });
    try {
      const result = await updater.checkForUpdates();
      if (!result?.isUpdateAvailable) return set({ phase: 'current' });
      set({ phase: 'downloading', version: result.updateInfo.version });
      await updater.downloadUpdate();
    } catch (error) {
      failed(error);
    }
  }

  function install() {
    if (state.phase !== 'ready') return;
    set({ phase: 'installing' });
    try {
      updater.quitAndInstall();
    } catch (error) {
      failed(error);
    }
  }

  return { check, install, state: () => state };
}
