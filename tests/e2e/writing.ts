/** Helpers for the tests of the windows in which mail is written. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import type { ElectronApplication, Page } from 'playwright/test';
import { expect } from 'playwright/test';
import PostalMime, { type Email } from 'postal-mime';
import { defaultPasting } from '../../src/shared/pasting.ts';
import type { Settings } from '../../src/shared/settings.ts';
import type { WritingBridge } from '../../src/shared/writing.ts';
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
  return ready(await opened);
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

/** Without a window manager, nothing comes forward by itself when a window has closed. */
export const toMainWindow = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((one) => one.webContents.getURL().endsWith('/index.html'))
      ?.focus(),
  );

export const text = (page: Page) => page.frameLocator('iframe').locator('#text');

/** What a writing window can ask for. */
export const ask = <T>(page: Page, work: (macmail: WritingBridge) => Promise<T>): Promise<T> =>
  page.evaluate(`(${work})(macmail)`) as Promise<T>;

/** Selects these words in the text, or puts the cursor behind them. */
export async function select(page: Page, words: string, isCursor = false): Promise<void> {
  await page.evaluate(`(() => {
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
      return;
    }
    throw new Error('The text has no ' + words);
  })()`);
  // The editor hears of it a moment later.
  await page.waitForTimeout(30);
}

/** A field of the head of the message, by its label. */
export const field = (page: Page, label: 'To' | 'Cc' | 'Bcc' | 'Subject') =>
  page.getByRole('textbox', { name: `${label}:`, exact: true });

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
  if (item) await chooseMenuItem(app, item);
  else await press(app, 'v', command);
  // The page hears of it a moment later.
  await new Promise((resolve) => setTimeout(resolve, 100));
}
