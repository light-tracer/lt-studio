import type { UpdateState } from './updates.js';
import type { Asset, History, Operation } from './document.js';
export interface Request {
  name: string;
  fields?: import('./remote.js').Fields;
  metadata?: import('./remote.js').MetadataPatch;
  articleId?: number;
  revision?: number;
  from?: number;
  to?: number;
  selector?: string;
  node?: string;
  generation?: number;
  operations?: Operation[];
  label?: string;
  width?: number;
  properties?: string[];
  path?: string;
  format?: string;
  version?: number;
  key?: string;
  quality?: number;
  preview?: boolean;
  galleryOperations?: import('./gallery.js').GalleryOperation<{ path: string }, unknown>[];
}
export interface Bootstrap {
  history: History;
  cta: string;
  config: string;
  mac: boolean;
  origin: string;
}
export interface Bridge {
  open(): Bootstrap;
  update(action: 'check' | 'install'): void;
  onUpdate(callback: (state: UpdateState, version: string) => void): void;
  remote(command: import('./remote.js').Command): Promise<import('./remote.js').Result>;
  recall(id: number): History | undefined;
  loadGallery(): import('./remote.js').GalleryDraft | null;
  storeGallery(draft: import('./remote.js').GalleryDraft): void;
  chooseImages(): Promise<(Asset & { name: string })[]>;
  storeWebp(bytes: ArrayBuffer): Promise<string>;
  openFile(src: string): Promise<void>;
  // Resolves with the path, or nothing when the person cancels.
  saveFile(src: string, name: string): Promise<string | undefined>;

  persist(history: History): void;
  choose(): Promise<Asset | undefined>;
  file(file: File): Promise<Asset>;
  import(path: string): Promise<Asset>;
  capture(rect: Electron.Rectangle): Promise<string>;
  listen(callback: (req: Request) => Promise<unknown>): void;
  connected(callback: (count: number) => void): void;
  copy(text: string): void;
}
declare global {
  interface Window {
    studio: Bridge;
  }
}
