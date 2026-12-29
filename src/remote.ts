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
export type Command =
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
  error?: string;
};
