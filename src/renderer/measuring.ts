import { measuringFrame } from '../shared/bridge.ts';
import { messageStyle } from '../shared/messageStyle.ts';
import { leastScale, paperWidth } from '../shared/print.ts';
import type { CleanedMessage } from './messageFrame.ts';

/** In CSS pixels. A message that says it is higher scrolls inside its frame. */
export const heights = { least: 40, most: 100_000 } as const;

/** Long enough for the page in the frame to be laid out, in milliseconds. */
const settlingTime = 300;

/**
 * Lays a message out a second time, in a frame that nobody sees. The frame that shows a message
 * tells nothing about it, not even its height. This one is a page of the app's own, so the window
 * can look into it, and as in the other, no script runs in it and nothing is loaded.
 */
async function layOut(place: Element, { kind, html }: CleanedMessage): Promise<HTMLIFrameElement> {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.inert = true;
  frame.className = 'measuring-frame';
  const isLoaded = new Promise((resolve) => {
    frame.addEventListener('load', resolve, { once: true });
  });
  frame.src = measuringFrame;
  place.append(frame);
  await isLoaded;
  const inside = frame.contentDocument;
  const around = frame.contentWindow as (Window & typeof globalThis) | null;
  if (!inside || !around) return frame;
  const root = inside.documentElement;
  // All of it is read inside the frame, because the policy of the window allows it no styles.
  const { attributes } = new around.DOMParser().parseFromString(html, 'text/html').documentElement;
  root.innerHTML = html;
  for (const { name, value } of attributes) root.setAttribute(name, value);
  const style = inside.createElement('style');
  // Without a bar at the side, which the frame that shows the message does not have either.
  style.textContent = `${messageStyle(kind)} html { overflow: hidden !important }`;
  inside.head.prepend(style);
  return frame;
}

/** How thick a scroll bar is where it takes room, and zero where it lies over the page. */
function barThickness(): number {
  const box = document.createElement('div');
  box.className = 'scroll-bar-probe';
  document.body.append(box);
  const thickness = box.offsetHeight - box.clientHeight;
  box.remove();
  return thickness;
}

/** Whatever a message says, its height is a number with limits. */
export const heightWithin = (height: number) =>
  Number.isFinite(height)
    ? Math.min(heights.most, Math.max(heights.least, Math.ceil(height)))
    : heights.least;

/**
 * Says how high a message is, in pixels of the window, and again whenever that changes: a picture
 * is there, or the window or the size of the text is another. `place` is what the message fills.
 */
export function followHeight(
  place: Element,
  message: CleanedMessage,
  onHeight: (height: number) => void,
): () => void {
  let isWanted = true;
  let frame: HTMLIFrameElement | undefined;
  let observer: ResizeObserver | undefined;
  let settling: ReturnType<typeof setTimeout> | undefined;
  /**
   * A frame that was too low for a moment has got a bar at the side. The bar takes room, so there
   * are more lines, and those need the bar: it stays although the message would fit without it. It
   * goes when the frame is much higher for a moment, which nobody sees.
   */
  const settle = () => {
    if (!isWanted || barThickness() === 0) return;
    clearTimeout(settling);
    place.classList.add('is-settling');
    settling = setTimeout(() => place.classList.remove('is-settling'), settlingTime);
  };
  // The frame that shows the message can come later than the height. It also has moments of its own
  // when the window gets another width, without another height at their end.
  place.addEventListener('load', settle, true);
  window.addEventListener('resize', settle);
  const placeObserver = new ResizeObserver(settle);
  placeObserver.observe(place);
  void layOut(place, message).then((element) => {
    frame = element;
    if (!isWanted) element.remove();
    const root = element.contentDocument?.documentElement;
    if (!isWanted || !root) return;
    const bar = barThickness();
    observer = new ResizeObserver(() => {
      // Only what stands out to the right gets a bar below it.
      const more = root.scrollWidth > root.clientWidth ? bar : 0;
      const height = Math.max(root.getBoundingClientRect().height, contentBottom(root));
      onHeight(heightWithin(height * element.currentCSSZoom + more));
    });
    observer.observe(root);
  });
  return () => {
    isWanted = false;
    observer?.disconnect();
    frame?.remove();
    placeObserver.disconnect();
    window.removeEventListener('resize', settle);
    place.removeEventListener('load', settle, true);
    clearTimeout(settling);
    place.classList.remove('is-settling');
  };
}

/** The end of everything in it, also of what stands out of the elements around it. */
const contentBottom = (root: Element) =>
  root.scrollHeight > root.clientHeight ? root.scrollHeight : 0;

/** How much smaller a message has to be printed to fit on the paper from side to side. */
export async function printScale(message: CleanedMessage): Promise<number> {
  if (message.kind === 'text') return 1;
  const place = document.createElement('div');
  place.className = 'paper';
  place.style.width = `${paperWidth}px`;
  document.body.append(place);
  try {
    const { contentDocument: inside } = await layOut(place, message);
    if (!inside) return 1;
    await Promise.all([...inside.images].map((picture) => picture.decode().catch(() => {})));
    const { scrollWidth } = inside.documentElement;
    return Math.max(leastScale, Math.min(1, paperWidth / scrollWidth));
  } finally {
    place.remove();
  }
}
