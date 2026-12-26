import { join } from 'node:path';
import { BrowserWindow, type Size, screen } from 'electron';
import { placeBeside, placeOver } from './placement.ts';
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

/**
 * For the options of a new window: where it stands, and its size when the display is small. Without
 * a place Electron takes the middle of the primary display, wherever the app is. `isBeside` is for
 * one that is opened from a window of its kind.
 */
export function placeFor(size: Size, near: BrowserWindow | undefined, isBeside = false) {
  if (!near || near.isDestroyed()) return size;
  const displays = screen.getAllDisplays();
  const place = isBeside
    ? placeBeside(size, near.getBounds(), displays, step)
    : placeOver(size, near.getBounds(), displays);
  return place ?? size;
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
