import { BrowserWindow, type WebContents } from 'electron';
import { CallError } from '../shared/callError.ts';
import type { PrintedMessage } from '../shared/print.ts';
import type { MessagePages } from './messagePages.ts';

/** Opens the system's window for printing, with its preview. Resolves when that is closed. */
export function printOnPaper(contents: WebContents): Promise<void> {
  return new Promise((resolve, reject) => {
    contents.print({}, (isDone, reason) => {
      // To cancel is no failure.
      if (isDone || /cancel/i.test(reason)) resolve();
      else reject(new CallError('failed', 'The message could not be printed.'));
    });
  });
}

/**
 * Lays a message out for paper in a window that nobody sees and that is gone afterwards. No script
 * runs in it, it has no preload script, and its page has the policy of the frame that shows mail.
 */
export async function printMessage(
  message: PrintedMessage,
  pages: MessagePages,
  print: (contents: WebContents) => Promise<unknown>,
): Promise<void> {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      javascript: false,
      spellcheck: false,
    },
  });
  try {
    await window.loadURL(pages.showPrint(window.webContents.id, message));
    await print(window.webContents);
  } finally {
    window.destroy();
  }
}
