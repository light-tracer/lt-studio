export type Fields = {
  title: string;
  tags: string;
  description: string;
  meta_title: string;
  meta_description: string;
  preview_image: string;
  contents: string;
};
export type Metadata = Omit<Fields, 'contents'>;
export type MetadataPatch = Partial<Metadata>;
export type Summary = {
  id: number;
  slug: string;
  head: number;
  live: number | null;
  etag: string;
  visibility: 'draft' | 'unlisted' | 'published';
};
export type Revision = { number: number; author: string | null; created: string | null };
export type RevisionList = Summary & { revisions: Revision[] };
export type Snapshot = Revision & { fields: Fields; html?: string };
export type Version = Summary & { fields: Fields };
export type Library = {
  warning?: string;
  articles: (Summary & { title: string })[];
  account: string;
  publisher: boolean;
};
export type Remote = { origin: string; base: Version; fields: Fields; conflict?: Version };
export type Review = { html: string; fingerprint: string };
// The key is the server id, or a local handle until a new image is published.
export type GalleryItem = {
  key: string;
  id: number | null;
  name: string;
  alt: string;
  description: string;
  src: string;
  thumb: string;
};
export type Gallery = { etag: string; publisher: boolean; items: GalleryItem[] };
export type GalleryFile = Pick<GalleryItem, 'key' | 'id' | 'src' | 'thumb'>;
export type GalleryDraft = {
  version: number;
  base: Gallery;
  items: GalleryItem[];
  // What each converted image was made from, by the key of the converted one.
  originals?: Record<string, GalleryFile>;
};
export type Command =
  | { op: 'gallery' }
  | { op: 'publishGallery'; etag: string; items: GalleryItem[] }
  | { op: 'login' | 'list' | 'logout' | 'cancelLogin' }
  | { op: 'get' | 'history'; id: number }
  | { op: 'revision'; id: number; number: number; preview?: boolean }
  | { op: 'restore'; id: number; number: number; etag: string }
  | { op: 'create'; slug: string; fields: Fields }
  | { op: 'save'; id: number; etag: string; fields: Fields }
  | { op: 'preview'; id: number; etag: string }
  | { op: 'release'; id: number; etag: string; visibility: string; fingerprint: string };
export type Result = {
  history?: RevisionList;
  snapshot?: Snapshot;
  library?: Library;
  article?: Version;
  review?: Review;
  conflict?: Version;
  gallery?: Gallery;
  galleryConflict?: Gallery;
  error?: string;
};
