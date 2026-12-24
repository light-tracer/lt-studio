import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { updates } from '../dist/updates.js';

test('background updates wait for a verified download and an explicit restart', async () => {
  const updater = new EventEmitter();
  let checks = 0,
    installs = 0;
  updater.checkForUpdates = async () => {
    checks++;
    return { isUpdateAvailable: true, updateInfo: { version: '0.2.0' } };
  };
  updater.downloadUpdate = async () => {};
  updater.quitAndInstall = () => installs++;
  const states = [];
  const service = updates(updater, (state) => states.push(state.phase));
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.allowPrerelease, false);
  assert.equal(updater.allowDowngrade, false);
  await Promise.all([service.check(), service.check()]);
  service.install();
  assert.equal(installs, 0);
  updater.emit('update-downloaded', { version: '0.2.0' });
  assert.equal(service.state().version, '0.2.0');
  await service.check();
  assert.equal(checks, 1);
  service.install();
  service.install();
  assert.equal(installs, 1);
  assert.deepEqual(states, ['checking', 'downloading', 'ready', 'installing']);
});

test('a failed update check can be retried without closing the editor', async (t) => {
  t.mock.method(console, 'error', () => {});
  const updater = new EventEmitter();
  updater.checkForUpdates = async () => {
    throw Error('offline');
  };
  const service = updates(updater, () => {});
  await service.check();
  assert.equal(service.state().phase, 'error');
  updater.checkForUpdates = async () => ({ isUpdateAvailable: false });
  await service.check();
  assert.equal(service.state().phase, 'current');
});
