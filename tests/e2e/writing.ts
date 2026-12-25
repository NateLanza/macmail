/** Helpers for the tests of the windows in which mail is written. */
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BrowserWindow } from 'electron';
import type { ElectronApplication, Page } from 'playwright/test';
import { expect } from 'playwright/test';
import PostalMime, { type Email } from 'postal-mime';
import { defaultPasting } from '../../src/shared/pasting.ts';
import type { Settings } from '../../src/shared/settings.ts';
import type { WritingBridge, WritingCalls } from '../../src/shared/writing.ts';
import {
  asOtherProgram,
  chooseMenuItem,
  command,
  type DemoAccount,
  launchApp,
  press,
  upToDate,
} from './app.ts';

/** The two demo accounts can write to each other. */
export const own = 'alex@gmail-like.test';
export const other = 'alex@studio.example';

/** What stands around the user's own text in every message. */
export const usual = 'font-family: Helvetica, Arial, sans-serif; font-size: 14px;';
export const around = (html: string) => `<div style="${usual}">${html}</div>`;

/** Starts the demo with these settings. Messages are sent at once unless a test says otherwise. */
export async function launchDemo(
  userData: string,
  changes: Partial<Settings> = {},
  ...args: string[]
): Promise<{ app: ElectronApplication; window: Page }> {
  const settings = { showsDemo: true, undoSending: 0, pasting: defaultPasting, ...changes };
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({ version: 1, settings, accounts: [] }),
  );
  const app = await launchApp(userData, ...args);
  const window = await app.firstWindow();
  await upToDate(window);
  return { app, window };
}

/** Does something that opens a window for writing, and waits until one can write in it. */
export async function writer(app: ElectronApplication, open: () => Promise<unknown>) {
  const opened = app.waitForEvent('window');
  await open();
  const page = await ready(await opened);
  await inFront(app, page);
  return page;
}

/** Until then the menus are still those of another window, and keys go nowhere. */
async function inFront(app: ElectronApplication, page: Page): Promise<void> {
  const window = await app.browserWindow(page);
  await expect
    .poll(() => window.evaluate((window: BrowserWindow) => window.isFocused()))
    .toBe(true);
}

export async function ready(page: Page): Promise<Page> {
  await expect(page.locator('main.writing')).toHaveAttribute('aria-busy', 'false');
  return page;
}

export const newMessage = (app: ElectronApplication, window: Page) =>
  writer(app, () => window.evaluate(() => macmail.newMessage('demo-gmail')));

/** Closes a window as its red button does. What Playwright calls closing asks nobody. */
export const close = async (app: ElectronApplication, page: Page) =>
  (await app.browserWindow(page)).evaluate((window: BrowserWindow) => window.close());

/** Gives a window the keyboard. What Playwright calls bringing to the front does not on a Mac. */
export async function toFront(app: ElectronApplication, page: Page): Promise<void> {
  await (await app.browserWindow(page)).evaluate((window: BrowserWindow) => window.focus());
  await inFront(app, page);
}

/** Without a window manager, nothing comes forward by itself when a window has closed. */
export async function toMainWindow(app: ElectronApplication): Promise<void> {
  const main = app.windows().find((one) => one.url().endsWith('/index.html'));
  if (!main) throw new Error('There is no main window');
  await toFront(app, main);
}

export const text = (page: Page) => page.frameLocator('iframe').locator('#text');

/** What a writing window can ask for. */
export const ask = <T>(page: Page, work: (macmail: WritingBridge) => Promise<T>): Promise<T> =>
  page.evaluate(`(${work})(macmail)`) as Promise<T>;

/** Selects these words in the text, or puts the cursor behind them. */
export async function select(page: Page, words: string, isCursor = false): Promise<void> {
  await page.evaluate(`(async () => {
    const { contentDocument, contentWindow } = document.querySelector('iframe');
    const root = contentDocument.getElementById('text');
    const words = ${JSON.stringify(words)};
    const walker = contentDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const at = node.nodeValue.indexOf(words);
      if (at < 0) continue;
      const end = at + words.length;
      contentWindow.focus();
      root.focus();
      contentWindow.getSelection().setBaseAndExtent(node, ${isCursor} ? end : at, node, end);
      // The editor hears of it a moment later, on the page's own time.
      await new Promise((resolve) => setTimeout(resolve, 30));
      return;
    }
    throw new Error('The text has no ' + words);
  })()`);
}

/** A field of the head of the message, by its label. */
export const field = (page: Page, label: 'To' | 'Cc' | 'Bcc' | 'Subject') =>
  page.getByRole(label === 'Subject' ? 'textbox' : 'combobox', { name: `${label}:`, exact: true });

export async function address(page: Page, subject: string, to = other): Promise<void> {
  await field(page, 'To').fill(to);
  await field(page, 'Subject').fill(subject);
}

/** Presses Send. The window is gone when this resolves. */
export async function send(page: Page): Promise<void> {
  const closed = page.waitForEvent('close');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await closed;
}

export interface Received extends Email {
  raw: string;
  /** Without the line break that ends every part. */
  html: string;
}

/** Everything with this subject that the server of an account has in a folder. */
export const stored = (
  app: ElectronApplication,
  subject: string,
  account: DemoAccount = 'demo-zoho',
  folder = 'INBOX',
): Promise<Received[]> =>
  asOtherProgram(app, account, async (client) => {
    await client.mailboxOpen(folder);
    const uids = (await client.search({ all: true }, { uid: true })) || [];
    const found: Received[] = [];
    if (uids.length === 0) return found;
    for await (const { source, envelope } of client.fetch(
      uids.slice(-12),
      { source: true, envelope: true },
      { uid: true },
    )) {
      if ((envelope?.subject ?? '') !== subject || !source) continue;
      const email = await PostalMime.parse(source);
      const html = (email.html ?? '').replace(/\n$/, '');
      found.push({ ...email, html, raw: source.toString() });
    }
    return found;
  });

/** Waits for the one message with this subject. */
export async function received(app: ElectronApplication, subject: string): Promise<Received> {
  let found: Received[] = [];
  await expect
    .poll(async () => {
      found = await stored(app, subject);
      return found.length;
    })
    .toBe(1);
  return found[0] as Received;
}

/** Puts something on the clipboard and pastes it, with the keyboard or with an item of the menu. */
export async function paste(
  app: ElectronApplication,
  content: { html?: string; text?: string },
  item?: string,
): Promise<void> {
  const items = {
    ...(content.html === undefined ? {} : { 'text/html': content.html }),
    ...(content.text === undefined ? {} : { 'text/plain': content.text }),
  };
  await app.evaluate(
    ({ clipboard, ClipboardItem }, items) => clipboard.write([new ClipboardItem(items)]),
    items,
  );
  const heard = app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getFocusedWindow()?.webContents.executeJavaScript(`new Promise((resolve) => {
      const inText = document.querySelector('iframe')?.contentDocument;
      for (const one of [document, inText]) {
        one?.addEventListener('paste', resolve, { capture: true, once: true });
      }
      // Where nothing can be pasted, there is nothing to hear.
      setTimeout(resolve, 2000);
    }).then(() => {})`),
  );
  if (item) await chooseMenuItem(app, item);
  else await press(app, 'v', command);
  await heard;
  // What is pasted is read after that.
  await new Promise((resolve) => setTimeout(resolve, 100));
}

/** Ends the app as a crash does, with no time to save anything. */
export async function kill(app: ElectronApplication): Promise<void> {
  const ended = new Promise((resolve) => app.process().once('exit', resolve));
  app.process().kill('SIGKILL');
  await ended;
}

/**
 * Has the main process answer a call of the writing windows in another way, until it is undone.
 * `never` does not do what was asked either.
 */
export const answerWith = (
  app: ElectronApplication,
  name: keyof WritingCalls,
  how: 'failure' | 'late' | 'never' | 'as-before',
) =>
  app.evaluate(
    ({ ipcMain }, [name, how]) => {
      type Handler = (...values: unknown[]) => Promise<unknown>;
      const { _invokeHandlers: handlers } = ipcMain as unknown as {
        _invokeHandlers: Map<string, Handler & { before?: Handler }>;
      };
      const channel = `call:${name}`;
      const now = handlers.get(channel);
      const before = now?.before ?? now;
      if (!before) throw new Error(`There is no ${name}`);
      const failure = { code: 'failed', message: 'The disk is full.' };
      const changed = async (...values: unknown[]) => {
        if (how === 'failure') return { ok: false, failure };
        if (how === 'never') return new Promise(() => {});
        await new Promise((resolve) => setTimeout(resolve, 800));
        return before(...values);
      };
      handlers.set(channel, how === 'as-before' ? before : Object.assign(changed, { before }));
    },
    [name, how] as const,
  );

/** Changes the engine's database of drafts and messages under its hands. */
export function inOutbox(userData: string, sql: string): void {
  const path = readdirSync(userData, { recursive: true, encoding: 'utf8' }).find((one) =>
    one.endsWith('outbox.db'),
  );
  const database = new DatabaseSync(join(userData, path ?? ''));
  database.exec(sql);
  database.close();
}
