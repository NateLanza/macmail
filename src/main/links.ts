import { BrowserWindow, shell, type WebContents } from 'electron';
import type { LinkTarget } from '../shared/bridge.ts';

/** How long after a click its link still counts as clicked, in milliseconds. */
const clickCounts = 1_000;

/** The address in full when it is one that a click may open. */
export function outsideAddress(address: string): string | undefined {
  if (!URL.canParse(address)) return undefined;
  const { protocol, href } = new URL(address);
  return ['http:', 'https:', 'mailto:'].includes(protocol) ? href : undefined;
}

/**
 * No window is ever opened from inside a page. When the user clicked a link, its address goes to
 * the system instead, once for each click, or to this app's own window when it is one for mail. The
 * page cannot make up a click: this looks at what the mouse and the keyboard sent to the window.
 */
export function openLinksOutside(
  contents: WebContents,
  onTarget: (target: LinkTarget) => void,
  onMailLink: (link: string) => void,
): void {
  let clickedAt = Number.NEGATIVE_INFINITY;
  contents.on('before-mouse-event', (_, { type, clickCount = 1 }) => {
    if (type === 'mouseUp' && clickCount <= 1) clickedAt = performance.now();
  });
  contents.on('before-input-event', (_, { type, key, isAutoRepeat }) => {
    if (type === 'keyDown' && key === 'Enter' && !isAutoRepeat) clickedAt = performance.now();
  });
  contents.setWindowOpenHandler(({ url }) => {
    const address = outsideAddress(url);
    const isClicked = performance.now() - clickedAt < clickCounts;
    if (address && isClicked && BrowserWindow.fromWebContents(contents)?.isFocused()) {
      clickedAt = Number.NEGATIVE_INFINITY;
      if (/^mailto:/i.test(address)) onMailLink(address);
      // It fails when no program opens such addresses, and macOS says so itself.
      else shell.openExternal(address).catch(() => {});
    }
    return { action: 'deny' };
  });
  let hasLink = false;
  let mouse = { x: -1, y: -1 };
  contents.on('update-target-url', (_, url) => {
    const address = outsideAddress(url) ?? '';
    hasLink = address !== '';
    onTarget({ address, ...mouse });
  });
  contents.on('before-mouse-event', (_, { type, globalX, globalY }) => {
    if (type !== 'mouseMove' || globalX === undefined || globalY === undefined) return;
    // `x` and `y` count from the corner of the frame that the mouse is in.
    const inside = BrowserWindow.fromWebContents(contents)?.getContentBounds();
    if (!inside) return;
    mouse = { x: globalX - inside.x, y: globalY - inside.y };
    if (hasLink) onTarget({ address: null, ...mouse });
  });
}
