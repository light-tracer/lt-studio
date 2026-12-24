const viewer = document.querySelector<HTMLDialogElement>('#image-view')!;
const title = viewer.querySelector('strong')!;
const zoom = viewer.querySelector<HTMLButtonElement>('#image-zoom')!;
const stage = viewer.querySelector<HTMLDivElement>('.image-stage')!;
const image = viewer.querySelector('img')!;
const error = viewer.querySelector('p')!;

function setZoom(full: boolean, x = 0.5, y = 0.5) {
  image.classList.toggle('full', full);
  zoom.textContent = full ? 'Fit' : '100%';
  if (full)
    stage.scrollTo(image.width * x - stage.clientWidth / 2, image.height * y - stage.clientHeight / 2);
}

function updateZoom() {
  if (image.hidden || !viewer.open) return;
  zoom.hidden = image.naturalWidth <= stage.clientWidth && image.naturalHeight <= stage.clientHeight;
  image.classList.toggle('zoomable', !zoom.hidden);
  if (zoom.hidden) setZoom(false);
}
new ResizeObserver(updateZoom).observe(stage);

zoom.onclick = () => setZoom(!image.classList.contains('full'));
image.onclick = (event) => {
  if (zoom.hidden) return;
  setZoom(!image.classList.contains('full'), event.offsetX / image.width, event.offsetY / image.height);
};
image.onload = () => {
  image.hidden = false;
  updateZoom();
};
image.onerror = () => {
  if (viewer.open) error.hidden = false;
};
viewer.onclose = () => {
  if (!viewer.open) image.removeAttribute('src');
};

export function openLinkedImage(link: Element) {
  const href = link.getAttribute('href');
  if (!href || !/^\/(media|uploads)\//.test(href)) return false;
  const url = new URL(href, document.baseURI);
  if (!/^\/(media|uploads)\/.+\.(avif|gif|jpe?g|png|webp)$/i.test(url.pathname)) return false;

  title.textContent =
    link.getAttribute('title') || link.textContent?.trim() || link.querySelector('img')?.alt || 'Image';
  error.hidden = zoom.hidden = image.hidden = true;
  setZoom(false);
  image.src = url.href;
  viewer.showModal();
  return true;
}

// The article supplies the clipping CSS. Keep scripts in its sandbox disabled.
export function bindComparisons(doc: Document) {
  doc.addEventListener('input', (event) => {
    const slider = event.target as HTMLInputElement;
    if (slider.matches('[data-compare] > input[type="range"]'))
      slider.parentElement!.style.setProperty('--split', slider.value + '%');
  });
}

// Same sandbox as the editor. Only the parent handles clicks, article scripts stay disabled.
export function setServerPreview(frame: HTMLIFrameElement, html: string) {
  frame.setAttribute('sandbox', 'allow-same-origin');
  // The article is interactive before load, which waits for every image and stylesheet.
  const blank = frame.contentDocument;
  function bind() {
    if (!frame.isConnected) return;
    const doc = frame.contentDocument;
    if (doc === blank) {
      requestAnimationFrame(bind);
      return;
    }
    if (!doc) return;
    bindComparisons(doc);
    doc.addEventListener('click', (event) => {
      const link = (event.target as Element).closest('a');
      if (link && openLinkedImage(link)) event.preventDefault();
    });
  }
  frame.srcdoc = html.replaceAll('href="/static/', 'href="/server-static/');
  requestAnimationFrame(bind);
}
