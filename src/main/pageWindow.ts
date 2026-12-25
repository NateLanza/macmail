import { join } from 'node:path';
import { BrowserWindow } from 'electron';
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
