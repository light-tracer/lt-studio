import type { Gallery, GalleryFile, GalleryItem } from './remote.js';

export const imageFile = /\.(png|jpe?g|webp)$/i;
export const textFields = ['name', 'alt', 'description'] as const;
export const textLimits = { name: 150, alt: 150, description: 10000 };
export type GalleryText = Partial<Pick<GalleryItem, (typeof textFields)[number]>>;
export type LocalImage = { url: string; name: string };
export type GalleryOperation<Source = LocalImage, Original = { file: GalleryFile }> =
  | ({ op: 'add'; position?: number } & Source & GalleryText)
  | ({ op: 'replace'; key: string } & Source)
  | ({ op: 'update'; key: string } & GalleryText)
  | ({ op: 'return'; key: string } & Original)
  | { op: 'move'; key: string; position: number }
  | { op: 'remove'; key: string };

// The homepage treats an alt that repeats the name as missing.
export const needsAlt = (item: GalleryItem) => !item.alt.trim() || item.alt.trim() === item.name.trim();
export const titleOf = (file: string) =>
  file
    .replace(/^.*[\\/]/, '')
    .replace(/\.[^.]+$/, '')
    .slice(0, textLimits.name) || 'render';

const keys = (items: GalleryItem[]) => items.map((item) => item.key);
const byKey = (items: GalleryItem[]) => new Map(items.map((item) => [item.key, item]));
const sameText = (a: GalleryItem, b: GalleryItem) => textFields.every((field) => a[field] === b[field]);
function reordered(from: GalleryItem[], to: GalleryItem[]) {
  const before = byKey(from),
    after = byKey(to);
  const kept = keys(to).filter((key) => before.has(key));
  return keys(from)
    .filter((key) => after.has(key))
    .some((key, index) => key !== kept[index]);
}

function local(items: GalleryItem[], image: LocalImage) {
  if (!imageFile.test(image.url)) throw Error('Use a JPEG, PNG or WebP image.');
  const key = 'new-' + image.url.replace(/^.*\//, '').slice(0, 12);
  if (items.some((item) => item.key === key)) throw Error('This image is already in the draft.');
  return { key, id: null, src: image.url, thumb: image.url };
}
function withText(item: GalleryItem, text: GalleryText) {
  const next = { ...item };
  for (const field of textFields) {
    const value = text[field];
    if (value === undefined) continue;
    if (value.length > textLimits[field])
      throw Error('Keep ' + field + ' within ' + textLimits[field] + ' characters.');
    next[field] = value.trim();
  }
  if (!next.name) throw Error('Name is required.');
  return next;
}

export function applyGallery(items: GalleryItem[], operations: GalleryOperation[]) {
  const next = [...items];
  const insert = (item: GalleryItem, position = next.length + 1) => {
    if (position < 1 || position > next.length + 1)
      throw Error('Position must be between 1 and ' + (next.length + 1) + '.');
    next.splice(position - 1, 0, item);
  };
  for (const operation of operations) {
    if (operation.op === 'add') {
      const { url, name, alt = '', description = '', position } = operation;
      insert(
        withText({ ...local(next, { url, name }), name, alt, description }, { name, alt, description }),
        position,
      );
      continue;
    }
    const index = next.findIndex((item) => item.key === operation.key);
    if (index < 0) throw Error('No gallery image ' + operation.key + '. Read the gallery again.');
    if (operation.op === 'update') next[index] = withText(next[index], operation);
    if (operation.op === 'replace') next[index] = { ...next[index], ...local(next, operation) };
    if (operation.op === 'return') {
      if (next.some((item) => item.key === operation.file.key))
        throw Error('The original is already in the draft.');
      next[index] = { ...next[index], ...operation.file };
    }
    if (operation.op === 'remove') next.splice(index, 1);
    if (operation.op === 'move') insert(next.splice(index, 1)[0], operation.position);
  }
  if (!next.length) throw Error('Keep at least one image in the gallery.');
  return next;
}

export function galleryChanges(base: GalleryItem[], items: GalleryItem[]) {
  const before = byKey(base),
    after = byKey(items);
  return {
    added: keys(items).filter((key) => !before.has(key)),
    removed: keys(base).filter((key) => !after.has(key)),
    edited: items.filter((i) => before.has(i.key) && !sameText(i, before.get(i.key)!)).map((i) => i.key),
    reordered: reordered(base, items),
  };
}
export function describeChanges(base: GalleryItem[], items: GalleryItem[]) {
  const { added, removed, edited, reordered } = galleryChanges(base, items);
  return [
    added.length && added.length + ' added',
    removed.length && removed.length + ' removed',
    edited.length && edited.length + ' edited',
    reordered && 'order changed',
  ]
    .filter(Boolean)
    .join(', ');
}

// Add what is missing from a list, next to the neighbour it has in its own list.
function weave(items: GalleryItem[], source: GalleryItem[]) {
  const result = [...items];
  source.forEach((item, index) => {
    if (result.some((other) => other.key === item.key)) return;
    const neighbour = source[index - 1]?.key;
    result.splice(result.findIndex((other) => other.key === neighbour) + 1, 0, item);
  });
  return result;
}

// Three-way merge. Local edits win where both sides changed the same field.
export function mergeGallery(base: GalleryItem[], mine: GalleryItem[], theirs: GalleryItem[]) {
  const before = byKey(base),
    server = byKey(theirs),
    kept = byKey(mine);
  const ours = mine
    .filter((item) => {
      const was = before.get(item.key);
      return !was || server.has(item.key) || !sameText(item, was);
    })
    .map((item) => {
      const was = before.get(item.key),
        now = server.get(item.key);
      if (!was || !now) return item;
      const merged = { ...now };
      for (const field of textFields) if (item[field] !== was[field]) merged[field] = item[field];
      return merged;
    });
  const merged = byKey(ours);
  const remote = theirs
    .filter((item) => kept.has(item.key) || !before.has(item.key))
    .map((item) => merged.get(item.key) || item);
  return reordered(base, mine) ? weave(ours, remote) : weave(remote, ours);
}

// After publishing, local images have server ids. Keep earlier undo steps valid.
export function adoptPublished(snapshot: GalleryItem[], sent: GalleryItem[], published: Gallery) {
  const ids = new Map(sent.map((item, index) => [item.key, published.items[index]]));
  return snapshot.map((item) => {
    const saved = item.id === null && ids.get(item.key);
    return saved ? { ...item, key: saved.key, id: saved.id, src: saved.src, thumb: saved.thumb } : item;
  });
}

export const fileOf = ({ key, id, src, thumb }: GalleryItem): GalleryFile => ({ key, id, src, thumb });
type Originals = Record<string, GalleryFile>;
// Converting twice still points to the first file.
export function rememberOriginal(originals: Originals, from: GalleryItem, to: string): Originals {
  return { ...originals, [to]: originals[from.key] || fileOf(from) };
}
// Published images get server keys, both the converted ones and their originals.
export function adoptOriginals(
  originals: Originals,
  sent: GalleryItem[],
  published: Gallery,
): Originals {
  const next = { ...originals };
  sent.forEach((item, index) => {
    const saved = published.items[index];
    if (item.id === null && originals[item.key]) next[saved.key] = originals[item.key];
    for (const [key, file] of Object.entries(next)) if (file.key === item.key) next[key] = fileOf(saved);
  });
  return next;
}
