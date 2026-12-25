/** Helpers for the whole-app tests. */
import { join } from 'node:path';
import {
  _electron,
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
} from 'playwright/test';
import { otherClient } from '../../src/engine/testing.ts';
import type { Bridge } from '../../src/shared/bridge.ts';
import type { DemoServer } from '../../src/shared/engineCalls.ts';

export const root = join(import.meta.dirname, '..', '..');

export type DemoAccount = 'demo-gmail' | 'demo-zoho';

/** What a page has. Functions given to `evaluate` run there. */
declare global {
  var macmail: Bridge;
  /** Only in builds with test hooks, in the main process. */
  var setDemoServer: (account: string, isRunning: boolean) => Promise<DemoServer>;
}

export function launchApp(userData: string, ...args: string[]): Promise<ElectronApplication> {
  return _electron.launch({
    // Linux test machines do not let Chromium set up its sandbox, and have no graphics card.
    args: [
      ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : []),
      `--user-data-dir=${userData}`,
      ...args,
      root,
    ],
    env: { ...process.env, NODE_OPTIONS: '' },
  });
}

/** Chooses an item of the menu bar by its label, with the mouse or as its shortcut does it. */
export function chooseMenuItem(
  app: ElectronApplication,
  label: string,
  triggeredByAccelerator = false,
): Promise<void> {
  const choice = [label, triggeredByAccelerator] as const;
  return app.evaluate(({ Menu }, [wanted, triggeredByAccelerator]) => {
    const items = Menu.getApplicationMenu()?.items.flatMap(({ submenu }) => submenu?.items ?? []);
    const item = items?.find((one) => one.label === wanted);
    if (!item) throw new Error(`The menu has no ${wanted}`);
    item.click({ triggeredByAccelerator });
  }, choice);
}

export async function openSelfTest(app: ElectronApplication): Promise<Page> {
  await app.firstWindow();
  const opened = app.waitForEvent('window');
  await chooseMenuItem(app, 'Check This Mac…');
  return opened;
}

/** Starts or stops the fake server of an account, and says how to reach it. */
export const setServer = (app: ElectronApplication, account: DemoAccount, isRunning = true) =>
  app.evaluate((_, [id, isOn]) => globalThis.setDemoServer(id, isOn), [
    account,
    isRunning,
  ] as const);

/** Does something as another mail program of the same account. */
export async function asOtherProgram<T>(
  app: ElectronApplication,
  account: DemoAccount,
  work: (client: Awaited<ReturnType<typeof otherClient>>) => Promise<T>,
): Promise<T> {
  const client = await otherClient(await setServer(app, account));
  try {
    return await work(client);
  } finally {
    await client.logout();
  }
}

export const deliver = (app: ElectronApplication, account: DemoAccount, raw: string) =>
  asOtherProgram(app, account, (client) => client.append('INBOX', Buffer.from(raw)));

/** The subjects of a folder as a window sees them, newest first. */
export const subjects = (window: Page, account: DemoAccount, folder: string) =>
  window.evaluate(
    async ([id, path]) =>
      (await macmail.page(id, path, 0, 1_000)).messages.map(({ subject }) => subject),
    [account, folder] as const,
  );

export async function upToDate(window: Page): Promise<void> {
  await expect
    .poll(
      () =>
        window.evaluate(async () => (await macmail.accounts()).map(({ status }) => status.state)),
      { timeout: 20_000 },
    )
    .toEqual(['up-to-date', 'up-to-date']);
}

/** Waits until the window has a message with this subject and returns its id. */
export async function idOf(window: Page, account: DemoAccount, subject: string): Promise<number> {
  let id: number | undefined;
  await expect
    .poll(async () => {
      id = await window.evaluate(
        async ([account, subject]) =>
          (await macmail.page(account, 'INBOX', 0, 1_000)).messages.find(
            (one) => one.subject === subject,
          )?.id,
        [account, subject] as const,
      );
      return id;
    })
    .toBeDefined();
  return id ?? 0;
}

/** What a person sees and uses of the main window, found by what it is called. */
export const list = (window: Page) => window.getByRole('listbox', { name: 'Messages' });

export const rows = (window: Page) => list(window).getByRole('option');

/** The rows with this subject. */
export const row = (window: Page, subject: string) =>
  rows(window).filter({ has: window.getByText(subject, { exact: true }) });

export const selectedRows = (window: Page) => list(window).getByRole('option', { selected: true });

const accountNames = { 'demo-gmail': 'Gmail demo', 'demo-zoho': 'Zoho demo' } as const;

export const accountGroup = (window: Page, account: DemoAccount) =>
  window.getByRole('group', { name: accountNames[account], exact: true });

/** By its name alone, with or without a number behind it. */
export const folder = (window: Page, account: DemoAccount, name: string): Locator =>
  accountGroup(window, account).getByRole('treeitem', { name: new RegExp(`^${name}(,|$)`) });

export async function openFolder(window: Page, account: DemoAccount, name: string): Promise<void> {
  await folder(window, account, name).click();
  await expect(window.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

/**
 * Presses keys the way the system does: the page hears them first, and then the menu bar. A Mac does
 * not pass keys that no keyboard made on to the menu bar, so there this chooses the item itself.
 */
export async function press(
  app: ElectronApplication,
  keyCode: string,
  ...modifiers: ('control' | 'shift' | 'alt' | 'meta')[]
): Promise<void> {
  const isMac = process.platform === 'darwin';
  await app.evaluate(
    async ({ BrowserWindow, Menu }, { keyCode, modifiers, isMac, command }) => {
      const contents = BrowserWindow.getFocusedWindow()?.webContents;
      if (!contents) throw new Error('No window has the keyboard');
      if (isMac) {
        await contents.executeJavaScript(`globalThis.isTaken = new Promise((resolve) => {
          addEventListener('keydown', (event) => resolve(event.defaultPrevented), { once: true });
          // Keys that are pressed inside a frame are not heard here.
          setTimeout(() => resolve(false), 300);
        }); undefined`);
      }
      contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: [...modifiers] });
      contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: [...modifiers] });
      if (!isMac || (await contents.executeJavaScript('isTaken'))) return;
      const names: Record<string, string> = { cmdorctrl: command, ctrl: 'control' };
      const inOrder = (keys: string[]) =>
        keys
          .map((key) => names[key.toLowerCase()] ?? key.toLowerCase())
          .sort()
          .join();
      const wanted = inOrder([...modifiers, keyCode]);
      const items = Menu.getApplicationMenu()?.items.flatMap(({ submenu }) => submenu?.items ?? []);
      const item = items?.find((one) => inOrder(one.accelerator?.split('+') ?? []) === wanted);
      if (!item?.enabled) throw new Error(`Nothing takes ${wanted}`);
      item.click({ triggeredByAccelerator: true });
    },
    { keyCode, modifiers, isMac, command },
  );
}

/** The Command key on a Mac, and the Control key elsewhere. */
export const command = process.platform === 'darwin' ? 'meta' : 'control';
