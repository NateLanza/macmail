import { join } from 'node:path';
import { BrowserWindow, type Size, screen } from 'electron';
import { placeBeside, placeFree, placeOver } from './placement.ts';
import { windowOrigin } from './security.ts';

const built = join(import.meta.dirname, '..');

/** A window with one of the app's own pages. It shows itself when there is something to see. */
export function makeWindow(
  page: string,
  options: Electron.BrowserWindowConstructorOptions,
): BrowserWindow {
  const window = new BrowserWindow({
    ...options,
    show: false,
    webPreferences: {
      preload: join(built, 'preload', 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  window.once('ready-to-show', () => window.show());
  // It fails only when the window is closed before its page is there.
  window.loadURL(`${windowOrigin}/${page}`).catch(() => {});
  return window;
}

/** How far a new window stands from one of its kind. */
const step = 24;

/** Whether the user can see where it is. One that prints is never shown. */
const isShown = (window: BrowserWindow) => window.isVisible() || window.isMinimized();

interface Placing {
  main: BrowserWindow | undefined;
  /** The open windows of the same kind. A new one stands a step beside the one it is opened from. */
  same?: readonly BrowserWindow[];
}

/**
 * For the options of a new window: where it stands, and its size when the display is small. Without
 * a place Electron takes the middle of the primary display, wherever the app is. The new one belongs
 * to the window in front, or to the main window, or to any other that is there. When there is none,
 * it opens where the mouse is.
 */
export function placeFor(size: Size, { main, same = [] }: Placing) {
  const displays = screen.getAllDisplays();
  const front = BrowserWindow.getFocusedWindow();
  const near = front ?? main ?? BrowserWindow.getAllWindows().find(isShown);
  const over =
    near?.getBounds() ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const place =
    front && same.includes(front)
      ? placeBeside(size, over, displays, step)
      : placeOver(size, over, displays);
  const taken = same.map((one) => one.getBounds());
  return place ? placeFree(place, taken, displays, step) : size;
}

/** A page that has loaded listens already. */
export function whenLoaded(contents: Electron.WebContents, tell: () => void): void {
  if (contents.isLoading()) contents.once('did-finish-load', tell);
  else tell();
}

export function bringForward(window: BrowserWindow): void {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
