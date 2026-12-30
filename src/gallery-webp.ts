const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const modal = $<HTMLDialogElement>('#webp-dialog');
const stage = $<HTMLCanvasElement>('#webp-stage');
const map = $<HTMLCanvasElement>('#webp-map');
const quality = $<HTMLInputElement>('#webp-quality');
const size = $<HTMLSelectElement>('#webp-size');
const custom = $<HTMLInputElement>('#webp-width');
const split = $<HTMLInputElement>('#webp-split');
const use = $<HTMLButtonElement>('#webp-use');

// The largest slide on the homepage, in CSS pixels.
const slide = { width: 1184, height: 790 };
const smallest = 320;
export const defaultQuality = 82;
export type Picture = { bitmap: ImageBitmap; bytes: number };
export type Webp = Picture & { blob: Blob };

export const kind = (src: string) => {
  const extension = src.replace(/^.*\./, '').toUpperCase();
  return extension === 'JPG' ? 'JPEG' : extension;
};
export const weight = (bytes: number) =>
  bytes < 1e6 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
export function saving(before: number, after: number) {
  const percent = Math.round((1 - after / before) * 100);
  return percent > 0 ? percent + '% smaller' : percent < 0 ? -percent + '% larger' : 'same size';
}

export async function loadPicture(src: string): Promise<Picture> {
  const response = await fetch(src);
  if (!response.ok) throw Error('Could not load the image (' + response.status + ').');
  const blob = await response.blob();
  return { bitmap: await createImageBitmap(blob), bytes: blob.size };
}
type Box = { width: number; height: number };
const scaled = ({ width, height }: Box, scale: number) => ({
  width: Math.round(width * scale),
  height: Math.round(height * scale),
});
// Sizes that cover a slide at a given density. A picture is never enlarged.
export function slideSizes(picture: Box) {
  return [
    { density: 2, note: 'sharp on every screen' },
    { density: 1.5, note: 'lighter' },
    { density: 1, note: 'soft on dense screens' },
  ].flatMap(({ density, note }) => {
    const scale = Math.max(
      (slide.width * density) / picture.width,
      (slide.height * density) / picture.height,
    );
    return scale < 1 ? [{ density, note, ...scaled(picture, scale) }] : [];
  });
}
export async function encodeWebp(bitmap: ImageBitmap, percent: number, target?: number): Promise<Webp> {
  const { width, height } = target ? scaled(bitmap, Math.min(1, target / bitmap.width)) : bitmap;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality: percent / 100 });
  if (blob.type !== 'image/webp') throw Error('This image is too large to encode as WebP.');
  return { blob, bytes: blob.size, bitmap: await createImageBitmap(blob) };
}
// The centre of the area that encoding changed most, in pixels of the original.
export function mostChanged(before: ImageBitmap, after: ImageBitmap) {
  const { width, height } = before;
  const pixels = (bitmap: ImageBitmap) => {
    const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
    context.drawImage(bitmap, 0, 0, width, height);
    return context.getImageData(0, 0, width, height).data;
  };
  const a = pixels(before),
    b = pixels(after);
  const cell = 160;
  const columns = Math.ceil(width / cell);
  const sums = new Float64Array(columns * Math.ceil(height / cell));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      sums[Math.floor(y / cell) * columns + Math.floor(x / cell)] += d * d;
    }
  const best = sums.indexOf(Math.max(...sums));
  return {
    x: Math.min(width, ((best % columns) + 0.5) * cell),
    y: Math.min(height, (Math.floor(best / columns) + 0.5) * cell),
  };
}
// One picture for an agent: the same area at 100%, the original on the left.
export function closeUp(before: ImageBitmap, after: ImageBitmap, side = 480) {
  const { x, y } = mostChanged(before, after);
  const canvas = document.createElement('canvas');
  canvas.width = side * 2 + 8;
  canvas.height = side;
  const context = canvas.getContext('2d')!;
  const left = Math.max(0, Math.min(before.width - side, x - side / 2));
  const top = Math.max(0, Math.min(before.height - side, y - side / 2));
  [before, after].forEach((bitmap, i) => {
    const scale = bitmap.width / before.width;
    const box = [left * scale, top * scale, side * scale, side * scale] as const;
    context.drawImage(bitmap, ...box, i * (side + 8), 0, side, side);
  });
  return canvas.toDataURL('image/png').replace(/^.*,/, '');
}

// Resolves with the chosen encoding, or nothing when the person keeps the original.
export async function compareWebp(name: string, src: string) {
  const original = await loadPicture(src);
  const { bitmap } = original;
  const { width, height } = bitmap;
  let result: Webp | undefined;
  let failed = '';
  let zoom = 1;
  let centre = { x: width / 2, y: height / 2 };
  let pending = 0;
  let job = 0;

  $('#webp-title').textContent = 'Convert “' + name + '” to WebP';
  $('#webp-before').textContent = kind(src) + ' · ' + weight(original.bytes);
  quality.value = String(defaultQuality);
  split.value = '50';
  const presets = slideSizes(bitmap);
  size.replaceChildren(new Option('Keep ' + width + ' × ' + height, ''));
  for (const { width, height, density, note } of presets)
    size.add(new Option(width + ' × ' + height + ' · ' + density + '× slide, ' + note, String(width)));
  size.add(new Option('Other width…', 'custom'));
  size.disabled = width <= smallest;
  custom.hidden = true;
  custom.min = String(smallest);
  custom.max = String(width);
  custom.value = String(presets[0]?.width || width);
  const target = () => {
    if (size.value !== 'custom') return Number(size.value) || width;
    return Math.max(smallest, Math.min(width, Math.round(Number(custom.value)) || width));
  };

  function draw() {
    if (!modal.open) return;
    const ratio = devicePixelRatio;
    const w = Math.round(stage.clientWidth * ratio),
      h = Math.round(stage.clientHeight * ratio);
    if (stage.width !== w) stage.width = w;
    if (stage.height !== h) stage.height = h;
    const hold = (value: number, whole: number, visible: number) =>
      visible >= whole ? whole / 2 : Math.max(visible / 2, Math.min(whole - visible / 2, value));
    centre = { x: hold(centre.x, width, w / zoom), y: hold(centre.y, height, h / zoom) };
    const context = stage.getContext('2d')!;
    context.clearRect(0, 0, w, h);
    // Real pixels tell more than smoothed ones in a close-up.
    context.imageSmoothingEnabled = zoom < 2;
    const line = Math.round((w * Number(split.value)) / 100);
    const x = Math.round(w / 2 - centre.x * zoom),
      y = Math.round(h / 2 - centre.y * zoom);
    for (const [picture, from, to] of [
      [bitmap, 0, line],
      [result?.bitmap || bitmap, line, w],
    ] as const) {
      context.save();
      context.beginPath();
      context.rect(from, 0, to - from, h);
      context.clip();
      context.drawImage(picture, x, y, width * zoom, height * zoom);
      context.restore();
    }
    context.fillStyle = 'white';
    context.fillRect(line - ratio, 0, 2 * ratio, h);

    const small = map.getContext('2d')!;
    map.width = Math.round(map.clientWidth * ratio);
    map.height = Math.round((map.width * height) / width);
    const scale = map.width / width;
    small.drawImage(bitmap, 0, 0, map.width, map.height);
    small.strokeStyle = 'white';
    small.lineWidth = 2 * ratio;
    small.shadowColor = 'black';
    small.shadowBlur = 3 * ratio;
    small.strokeRect(
      (centre.x - w / zoom / 2) * scale,
      (centre.y - h / zoom / 2) * scale,
      (w / zoom) * scale,
      (h / zoom) * scale,
    );
  }
  function report() {
    const stats = $('#webp-stats');
    const larger = !!result && result.bytes >= original.bytes;
    use.disabled = !result || larger;
    stats.classList.toggle('failed', larger || !!failed);
    $('#webp-quality-value').textContent = quality.value;
    $('#webp-after').textContent = 'WebP · ' + (result ? weight(result.bytes) : '…');
    stats.textContent =
      failed ||
      (!result
        ? 'Encoding…'
        : weight(original.bytes) +
          ' → ' +
          weight(result.bytes) +
          ', ' +
          saving(original.bytes, result.bytes) +
          (result.bitmap.width < width
            ? '. ' +
              result.bitmap.width +
              ' × ' +
              result.bitmap.height +
              ' instead of ' +
              width +
              ' × ' +
              height
            : '') +
          (larger ? '. Lower the quality or keep the original.' : ''));
  }
  async function encode() {
    const id = ++job;
    try {
      const next = await encodeWebp(bitmap, Number(quality.value), target());
      if (id !== job) return next.bitmap.close();
      const first = !result;
      result?.bitmap.close();
      result = next;
      if (first) centre = mostChanged(bitmap, next.bitmap);
    } catch (e) {
      if (id !== job) return;
      result = undefined;
      failed = e instanceof Error ? e.message : String(e);
    }
    report();
    draw();
  }
  function schedule() {
    clearTimeout(pending);
    // Until the new encoding is ready, the button must not take the previous one.
    job++;
    failed = '';
    use.disabled = true;
    $('#webp-quality-value').textContent = quality.value;
    $('#webp-stats').textContent = 'Encoding…';
    pending = window.setTimeout(encode, 120);
  }
  function drag(element: HTMLElement, move: (e: PointerEvent, start: PointerEvent) => void) {
    element.onpointerdown = (start) => {
      element.setPointerCapture(start.pointerId);
      element.onpointermove = (e) => {
        move(e, start);
        draw();
      };
      move(start, start);
      draw();
    };
    element.onpointerup = element.onpointercancel = () => (element.onpointermove = null);
  }
  let mode: 'split' | 'pan' = 'pan';
  let last = { x: 0, y: 0 };
  drag(stage, (e, start) => {
    const at = e.offsetX / stage.clientWidth;
    if (e === start) {
      mode = Math.abs(at * 100 - Number(split.value)) * stage.clientWidth < 1400 ? 'split' : 'pan';
      last = { x: e.offsetX, y: e.offsetY };
    }
    if (mode === 'split') split.value = String(at * 100);
    else {
      centre.x -= ((e.offsetX - last.x) * devicePixelRatio) / zoom;
      centre.y -= ((e.offsetY - last.y) * devicePixelRatio) / zoom;
      last = { x: e.offsetX, y: e.offsetY };
    }
  });
  drag(map, (e) => {
    centre = { x: (e.offsetX / map.clientWidth) * width, y: (e.offsetY / map.clientHeight) * height };
  });
  stage.onkeydown = (e) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!step) return;
    e.preventDefault();
    centre = { x: centre.x + (step[0] * 80) / zoom, y: centre.y + (step[1] * 80) / zoom };
    draw();
  };
  const zooms = document.querySelectorAll<HTMLButtonElement>('[data-webp-zoom]');
  const setZoom = (value: number) => {
    zoom = value;
    for (const b of zooms) b.setAttribute('aria-pressed', String(Number(b.dataset.webpZoom) === zoom));
    draw();
  };
  for (const b of zooms) b.onclick = () => setZoom(Number(b.dataset.webpZoom));
  $('#webp-changed').onclick = () => {
    if (result) centre = mostChanged(bitmap, result.bitmap);
    draw();
  };
  split.oninput = draw;
  quality.oninput = custom.oninput = schedule;
  custom.onchange = () => (custom.value = String(target()));
  size.onchange = () => {
    custom.hidden = size.value !== 'custom';
    if (!custom.hidden) custom.select();
    schedule();
  };

  const observer = new ResizeObserver(draw);
  modal.showModal();
  observer.observe(stage);
  report();
  setZoom(1);
  void encode();
  const accepted = await new Promise<boolean>((resolve) => {
    use.onclick = () => resolve(true);
    $('#webp-cancel').onclick = $('#webp-close').onclick = () => resolve(false);
    modal.oncancel = (e) => {
      e.preventDefault();
      resolve(false);
    };
  });
  clearTimeout(pending);
  job++;
  observer.disconnect();
  modal.close();
  return accepted && result
    ? { blob: result.blob, before: original.bytes, after: result.bytes }
    : undefined;
}
