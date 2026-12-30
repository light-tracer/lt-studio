import updater from 'electron-updater';
import { updates } from './updates.js';
import { media, origin, remote } from './backend.js';
import { app, BrowserWindow, dialog, protocol, ipcMain, net, clipboard, shell } from 'electron';
import { createServer, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { basename, join, extname, resolve, sep, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { root, work, socketPath, config } from './runtime.js';
import { initial, type History } from './document.js';

const mac = process.platform === 'darwin';
const headless = process.env.LT_STUDIO_HEADLESS === '1';
if (headless && mac) app.setActivationPolicy('accessory');
mkdirSync(join(work, 'uploads'), { recursive: true, mode: 0o700 });
app.name = 'LT Studio';
app.setPath('userData', work);
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'studio',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);
const sample = join(root, 'sample');
const historyPath = join(work, 'history.json');
const read = (path: string) => readFileSync(path, 'utf8');
const history: History = existsSync(historyPath)
  ? JSON.parse(read(historyPath))
  : initial(read(join(sample, 'welcome.html')));
let win: BrowserWindow;
let ready = false;
const clients = new Set<Socket>();
const pending = new Map<string, (result: unknown) => void>();
const server = createServer((client) => {
  clients.add(client);
  const count = () => {
    if (ready && !win.isDestroyed()) win.webContents.send('connections', clients.size);
  };
  count();
  client.on('close', () => {
    clients.delete(client);
    count();
  });
  client.on('error', () => client.destroy());
  const lines = createInterface({ input: client });
  lines.on('error', () => client.destroy());
  lines.on('line', (line) => {
    const id = randomUUID();
    const finish = (result: unknown) => {
      clearTimeout(timeout);
      pending.delete(id);
      if (!client.destroyed) client.write(JSON.stringify(result) + '\n');
    };
    const timeout = setTimeout(() => finish({ error: 'Editor did not respond' }), 20000);
    if (!ready) return finish({ error: 'Editor is not ready' });
    try {
      pending.set(id, finish);
      win.webContents.send('request', id, JSON.parse(line));
    } catch (e) {
      finish({ error: String(e) });
    }
  });
});
let updaterService: ReturnType<typeof updates> | undefined;
ipcMain.on('update', (event, action) => {
  if (event.senderFrame !== win.webContents.mainFrame) return;
  if (action === 'install') updaterService?.install();
  if (action === 'check') void updaterService?.check();
});
ipcMain.on('ready', () => {
  if (updaterService) win.webContents.send('update', updaterService.state(), app.getVersion());
  ready = true;
  win.webContents.send('connections', clients.size);
});
ipcMain.on('result', (_, id, result) => pending.get(id)?.(result));
ipcMain.handle('server', (_, command) => remote(command));
function archive(id: number | 'gallery', site: string) {
  return join(work, createHash('sha256').update(site).digest('hex').slice(0, 12) + '-' + id + '.json');
}
ipcMain.on('load-gallery', (event) => {
  const file = archive('gallery', origin);
  event.returnValue = existsSync(file) ? JSON.parse(read(file)) : null;
});
ipcMain.on('store-gallery', (event, draft) => {
  try {
    const file = archive('gallery', origin);
    writeFileSync(file + '.tmp', JSON.stringify(draft));
    renameSync(file + '.tmp', file);
    event.returnValue = null;
  } catch (e) {
    event.returnValue = String(e);
  }
});
ipcMain.on('recall', (event, id: number) => {
  const file = archive(id, origin);
  event.returnValue = existsSync(file)
    ? JSON.parse(read(file))
    : id === 0
      ? initial(read(join(sample, 'welcome.html')))
      : null;
});
ipcMain.on('open', (event) => {
  event.returnValue = { history, cta: read(join(sample, 'cta.html')), mac, config, origin };
});
ipcMain.on('persist', (event, h: History) => {
  try {
    if (h.generation !== history.generation + 1) throw Error('History changed. Reload the editor.');
    if (history.remote?.base.id !== h.remote?.base.id || history.remote?.origin !== h.remote?.origin) {
      const file = archive(history.remote?.base.id || 0, history.remote?.origin || origin);
      writeFileSync(file + '.tmp', JSON.stringify(history));
      renameSync(file + '.tmp', file);
    }
    writeFileSync(historyPath + '.tmp', JSON.stringify(h));
    renameSync(historyPath + '.tmp', historyPath);
    Object.assign(history, h);
    event.returnValue = null;
  } catch (e) {
    event.returnValue = String(e);
  }
});
ipcMain.on('copy', (_, text) => clipboard.writeText(text));
async function store(bytes: Buffer, ext: string) {
  const name = createHash('sha256').update(bytes).digest('hex') + ext;
  await writeFile(join(work, 'uploads', name), bytes);
  return '/uploads/' + name;
}
async function importFile(path: string) {
  const ext = extname(path).toLowerCase();
  if (!isAbsolute(path) || !['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext))
    throw Error('Choose a local JPEG, PNG, GIF or WebP file');
  return store(await readFile(path), ext);
}
ipcMain.handle('store-webp', (_, data: ArrayBuffer) => {
  const bytes = Buffer.from(data);
  if (bytes.toString('latin1', 0, 4) + bytes.toString('latin1', 8, 12) !== 'RIFFWEBP')
    throw Error('Not a WebP image');
  return store(bytes, '.webp');
});
// Only image files of this site and local uploads. The path goes to the system or to disk.
function imagePath(src: unknown) {
  const { pathname } = new URL(String(src), origin);
  if (!/^\/(media\/(?:[\w.-]+\/)*|uploads\/)[\w.-]+\.(jpe?g|png|webp|gif)$/i.test(pathname))
    throw Error('Not an image file');
  return pathname;
}
ipcMain.handle('open-file', async (_, src) => {
  const path = imagePath(src);
  if (!path.startsWith('/uploads/')) return shell.openExternal(origin + path);
  const error = await shell.openPath(join(work, path));
  if (error) throw Error(error);
});
ipcMain.handle('save-file', async (_, src, name: string) => {
  const path = imagePath(src);
  const extension = extname(path);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: join(app.getPath('downloads'), name.replace(/[^\p{L}\p{N} ._-]+/gu, '-') + extension),
    filters: [{ name: extension.slice(1).toUpperCase(), extensions: [extension.slice(1)] }],
  });
  if (canceled || !filePath) return;
  if (path.startsWith('/uploads/')) await copyFile(join(work, path), filePath);
  else {
    const response = await media(path.slice(1), null);
    if (!response.ok) throw Error('Could not download the image (' + response.status + ').');
    await writeFile(filePath, Buffer.from(await response.arrayBuffer()));
  }
  return filePath;
});
ipcMain.handle('import', (_, path) => importFile(path));
ipcMain.handle('choose', async () => {
  const { filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
  });
  if (filePaths[0]) return importFile(filePaths[0]);
});
ipcMain.handle('choose-images', async () => {
  const { filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  });
  return Promise.all(
    filePaths.map(async (path) => ({ url: await importFile(path), name: basename(path) })),
  );
});
ipcMain.handle('capture', async (_, rect) =>
  (await win.webContents.capturePage(rect)).toPNG().toString('base64'),
);
app.on('second-instance', () => {
  if (headless) return;
  win?.show();
  win?.focus();
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  ready = false;
  server.close();
  for (const c of clients) c.destroy();
});
app.whenReady().then(async () => {
  protocol.handle('studio', (req) => {
    const path = decodeURIComponent(new URL(req.url).pathname).slice(1);
    if (path.startsWith('server-static/')) return media(path.slice(7), null);
    const dir = path.startsWith('uploads/') ? work : /^(media|static)\//.test(path) ? sample : root;
    const file = resolve(dir, path);
    if (
      !file.startsWith(join(dir, sep)) ||
      !/^(uploads\/|static\/|media\/|src\/index.html$|src\/ui.css$|dist\/editor.js$|node_modules\/@fontsource[^/]*\/[^/]+\/files\/[^/]+\.woff2$)/.test(
        path,
      )
    )
      return new Response(null, { status: 404 });
    if (path.startsWith('media/') && !existsSync(file)) return media(path, req.headers.get('range'));
    return net.fetch(pathToFileURL(file).href, { headers: req.headers });
  });
  win = new BrowserWindow({
    ...(headless ? { show: false, focusable: false, skipTaskbar: true } : {}),
    width: 1420,
    height: 940,
    minWidth: 940,
    minHeight: 620,
    backgroundColor: '#eef0f4',
    ...(mac
      ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 18, y: 23 } }
      : { autoHideMenuBar: true }),
    webPreferences: {
      preload: join(root, 'dist', 'preload.cjs'),
      sandbox: true,
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('did-start-loading', () => {
    if (win.webContents.isLoadingMainFrame()) ready = false;
  });
  if (process.platform !== 'win32') rmSync(socketPath, { force: true });
  server.listen(socketPath);
  if (app.isPackaged && !headless && existsSync(join(process.resourcesPath, 'app-update.yml'))) {
    updaterService = updates(updater.autoUpdater, (state) => {
      if (!win.isDestroyed()) win.webContents.send('update', state, app.getVersion());
    });
    setInterval(updaterService.check, 6 * 60 * 60 * 1000).unref();
  }
  await win.loadURL('studio://local/src/index.html');
  void updaterService?.check();
});
