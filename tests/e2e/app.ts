/** Helpers for the whole-app tests. */
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page } from 'playwright/test';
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

/** Chooses an item of the menu bar by its label. */
export function chooseMenuItem(app: ElectronApplication, label: string): Promise<void> {
  return app.evaluate(({ Menu }, wanted) => {
    const items = Menu.getApplicationMenu()?.items.flatMap(({ submenu }) => submenu?.items ?? []);
    const item = items?.find((one) => one.label === wanted);
    if (!item) throw new Error(`The menu has no ${wanted}`);
    item.click();
  }, label);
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
