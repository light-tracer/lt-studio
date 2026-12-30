import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Bridge, Request } from './bridge.js';
async function dimensions(url: string) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return { url, width: img.naturalWidth, height: img.naturalHeight };
}
const api: Bridge = {
  update: (action) => ipcRenderer.send('update', action),
  onUpdate: (callback) => ipcRenderer.on('update', (_, state, version) => callback(state, version)),
  remote: (c) => ipcRenderer.invoke('server', c),
  recall: (id) => ipcRenderer.sendSync('recall', id),
  loadGallery: () => ipcRenderer.sendSync('load-gallery'),
  storeGallery: (draft) => {
    const err = ipcRenderer.sendSync('store-gallery', draft);
    if (err) throw Error(err);
  },
  chooseImages: async () => {
    const files: { url: string; name: string }[] = await ipcRenderer.invoke('choose-images');
    return Promise.all(files.map(async ({ url, name }) => ({ ...(await dimensions(url)), name })));
  },
  storeWebp: (bytes) => ipcRenderer.invoke('store-webp', bytes),
  openFile: (src) => ipcRenderer.invoke('open-file', src),
  saveFile: (src, name) => ipcRenderer.invoke('save-file', src, name),
  open: () => ipcRenderer.sendSync('open'),
  persist: (h) => {
    const err = ipcRenderer.sendSync('persist', h);
    if (err) throw Error(err);
  },
  choose: async () => {
    const url = await ipcRenderer.invoke('choose');
    if (url) return dimensions(url);
  },
  file: (f) => ipcRenderer.invoke('import', webUtils.getPathForFile(f)).then(dimensions),
  import: (path) => ipcRenderer.invoke('import', path).then(dimensions),
  copy: (text) => ipcRenderer.send('copy', text),
  capture: (rect) => ipcRenderer.invoke('capture', rect),
  connected: (cb) => ipcRenderer.on('connections', (_, count) => cb(count)),
  listen: (cb) => {
    ipcRenderer.on('request', async (_, id, req: Request) => {
      try {
        ipcRenderer.send('result', id, { data: await cb(req) });
      } catch (e) {
        ipcRenderer.send('result', id, { error: String(e) });
      }
    });
    ipcRenderer.send('ready');
  },
};
contextBridge.exposeInMainWorld('studio', api);
