/** Helpers for the whole-app tests. */
import { join } from 'node:path';
import type { Notification } from 'electron';
import {
  _electron,
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
} from 'playwright/test';
import { otherClient } from '../../src/engine/testing.ts';
import type { EngineClient } from '../../src/main/engineClient.ts';
import type { Bridge, SettingsBridge } from '../../src/shared/bridge.ts';
import type { DemoServer, EngineMethod, EngineRequests } from '../../src/shared/engineCalls.ts';
import type { ListRow } from '../../src/shared/lists.ts';
import type { NewAccount } from '../../src/shared/settings.ts';

export const root = join(import.meta.dirname, '..', '..');

export type DemoAccount = 'demo-gmail' | 'demo-zoho';

/** What a page has. Functions given to `evaluate` run there. */
declare global {
  var macmail: Bridge;
  /** Only in builds with test hooks, in the main process. */
  var setDemoServer: (account: string, isRunning: boolean) => Promise<DemoServer>;
  var testEngine: Pick<EngineClient, 'request'>;
  /** Every notification of the system that was shown. */
  var testNotices: Notification[];
  var testMailNotices: Notification[];
  /** Every message that was printed, as a PDF in base64. */
  var testPrints: string[];
  /** The number at the icon in the Dock. */
  var testBadge: number;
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

export async function openSettings(app: ElectronApplication): Promise<Page> {
  const opened = app.waitForEvent('window');
  await chooseMenuItem(app, 'Settings…');
  const settings = await opened;
  await settings.waitForLoadState();
  return settings;
}

/** What the settings window can ask for. */
export const askSettings = <T, V>(
  settings: Page,
  work: (macmail: SettingsBridge, value: V) => Promise<T>,
  value: V,
): Promise<T> => settings.evaluate(`(${work})(macmail, ${JSON.stringify(value)})`) as Promise<T>;

/** Adds an account of the user without its form, and waits until it is there. Returns its id. */
export async function addOwnAccount(
  app: ElectronApplication,
  window: Page,
  account: NewAccount,
  password: string,
): Promise<string> {
  const settings = await openSettings(app);
  const problems = await askSettings(
    settings,
    (macmail, { account, password }) => macmail.addAccount(account, password),
    { account, password },
  );
  expect(problems).toEqual([]);
  await settings.close();
  let id = '';
  await expect
    .poll(async () => {
      const all = await window.evaluate(() => macmail.accounts());
      const found = all.find(({ address }) => address === account.address);
      id = found?.id ?? '';
      return found?.status.state;
    })
    .toBe('up-to-date');
  return id;
}

/** Starts or stops the fake server of an account, and says how to reach it. */
export const setServer = (app: ElectronApplication, account: DemoAccount, isRunning = true) =>
  app.evaluate((_, [id, isOn]) => globalThis.setDemoServer(id, isOn), [
    account,
    isRunning,
  ] as const);

/** Asks the engine itself, also for what only tests can ask. */
export const engine = <M extends EngineMethod>(
  app: ElectronApplication,
  method: M,
  params: EngineRequests[M]['params'],
): Promise<EngineRequests[M]['result']> =>
  app.evaluate((_, [method, params]) => globalThis.testEngine.request(method, params), [
    method,
    params,
  ] as const) as Promise<EngineRequests[M]['result']>;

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

/** Puts messages into any folder of the server, as they would have come at that time. */
export const appendTo = (
  app: ElectronApplication,
  account: DemoAccount,
  path: string,
  mails: readonly string[],
  { flags = [], date = Date.now() }: { flags?: string[]; date?: number } = {},
) =>
  asOtherProgram(app, account, async (client) => {
    for (const mail of mails) await client.append(path, Buffer.from(mail), flags, new Date(date));
  });

/** What the server has in a folder. */
export const onServer = (app: ElectronApplication, account: DemoAccount, path: string) =>
  asOtherProgram(app, account, async (client) => {
    await client.mailboxOpen(path);
    const found: { subject: string; flags: string[] }[] = [];
    for await (const { envelope, flags } of client.fetch('1:*', { envelope: true, flags: true })) {
      found.push({ subject: envelope?.subject ?? '', flags: [...(flags ?? [])] });
    }
    return found;
  });

/**
 * Chooses from the next small menu that opens, such as that of a message. A test cannot reach the
 * system's menu, so it does not open.
 */
export const chooseFromMenu = (app: ElectronApplication, label: string) =>
  app.evaluate(({ Menu }, label) => {
    const { popup } = Menu.prototype;
    Menu.prototype.popup = function (options) {
      Menu.prototype.popup = popup;
      const item = this.items.find((one) => one.label === label);
      if (item?.enabled) item.click();
      options?.callback?.();
    };
  }, label);

/** The messages of a folder as a window sees them, a row for each, newest first. */
export const messagesIn = (window: Page, account: string, folder: string): Promise<ListRow[]> =>
  window.evaluate(
    async ([account, folder]) => {
      const query = { account, folder, text: null, isEverywhere: false, isByConversation: false };
      const ids = await macmail.list({ ...query, filters: [], found: [], kept: [] });
      return macmail.rows(ids.map((id) => [id].flat()));
    },
    [account, folder] as const,
  );

export const subjects = async (window: Page, account: DemoAccount, folder: string) =>
  (await messagesIn(window, account, folder)).map(({ subject }) => subject);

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
      const all = await messagesIn(window, account, 'INBOX');
      id = all.find((one) => one.subject === subject)?.id;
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

/** Turns `Organize by Conversation` on or off. */
export async function organize(app: ElectronApplication, isOn: boolean): Promise<void> {
  const isChecked = () =>
    app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('organize')?.checked);
  if ((await isChecked()) !== isOn) await chooseMenuItem(app, 'Organize by Conversation');
  await expect.poll(isChecked).toBe(isOn);
}

/** The main window for a test about single messages: the Inbox of one account, a row for each. */
export async function showSingleMessages(app: ElectronApplication, window: Page): Promise<void> {
  await openFolder(window, 'demo-gmail', 'Inbox');
  await organize(app, false);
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
          // Before anybody else, because whoever takes a key can keep it from the others.
          const heard = (event) => setTimeout(() => resolve(event.defaultPrevented));
          const options = { once: true, capture: true };
          addEventListener('keydown', heard, options);
          // Keys that are pressed in the frame in which mail is written are heard only there.
          for (const { contentDocument: inside } of document.querySelectorAll('iframe')) {
            inside?.defaultView.addEventListener('keydown', heard, options);
          }
          // Keys that are pressed inside a message are not heard here.
          setTimeout(() => resolve(false), 300);
        }); undefined`);
      }
      contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: [...modifiers] });
      contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: [...modifiers] });
      if (!isMac || (await contents.executeJavaScript('isTaken'))) return;
      const names = new Map([
        ['cmdorctrl', command],
        ['commandorcontrol', command],
        ['ctrl', 'control'],
      ]);
      const inOrder = (keys: string[]) =>
        keys
          .map((key) => names.get(key.toLowerCase()) ?? key.toLowerCase())
          .sort()
          .join();
      const wanted = inOrder([...modifiers, keyCode]);
      const items = Menu.getApplicationMenu()?.items.flatMap(({ submenu }) => submenu?.items ?? []);
      const item = items?.find((one) => inOrder(one.accelerator?.split('+') ?? []) === wanted);
      if (!item?.enabled) throw new Error(`Nothing takes ${wanted}`);
      // What is the system's own there does nothing when it is chosen like this.
      if (item.role === 'paste') contents.paste();
      else item.click({ triggeredByAccelerator: true });
    },
    { keyCode, modifiers, isMac, command },
  );
}

/** The Command key on a Mac, and the Control key elsewhere. */
export const command = process.platform === 'darwin' ? 'meta' : 'control';

/** The keys that move the cursor in a text. On a Mac, Home and End only scroll. */
export const cursorTo =
  process.platform === 'darwin'
    ? ({ lineEnd: 'Meta+ArrowRight', start: 'Meta+ArrowUp', end: 'Meta+ArrowDown' } as const)
    : ({ lineEnd: 'End', start: 'Control+Home', end: 'Control+End' } as const);

/** Resolves when there is a new one. */
export async function killEngine(app: ElectronApplication): Promise<void> {
  const processId = () =>
    app.evaluate(
      ({ app }) => app.getAppMetrics().find(({ name }) => name === 'MacMail engine')?.pid,
    );
  const before = await processId();
  if (before === undefined) throw new Error('The engine is not running');
  process.kill(before, 'SIGKILL');
  // After some stops in a row the app waits longer and longer before it starts another.
  await expect
    .poll(async () => ![before, undefined].includes(await processId()), { timeout: 30_000 })
    .toBe(true);
}
