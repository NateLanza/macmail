import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { rawMail } from '../../src/engine/testing.ts';
import {
  addOwnAccount,
  asOtherProgram,
  chooseMenuItem,
  type DemoAccount,
  deliver,
  launchApp,
  openFolder,
  openSettings,
  row,
  rows,
  selectedRows,
  setServer,
  upToDate,
} from './app.ts';
import { OwnServer } from './mailServer.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;
let server: OwnServer;

async function launch(...args: string[]): Promise<void> {
  app = await launchApp(userData, ...args);
  window = await app.firstWindow();
  await rows(window).first().waitFor();
}
test.beforeEach(async () => {
  server = new OwnServer();
  userData = mkdtempSync(join(tmpdir(), 'macmail-e2e-'));
  await launch();
  await upToDate(window);
});
test.afterEach(async () => {
  await app.close();
  await server.stop();
  rmSync(userData, { recursive: true, force: true });
});

const notices = () =>
  app.evaluate(() => globalThis.testMailNotices.map(({ title, body }) => `${title} | ${body}`));
const plain = (texts: string[]) => texts.map((text) => text.replace(/[\u2066-\u2069]/g, ''));
const expectNotices = (...wanted: string[]) =>
  expect.poll(async () => plain(await notices()).sort()).toEqual([...wanted].sort());
const click = (index: number) =>
  app.evaluate((_, index) => {
    globalThis.testMailNotices.at(index)?.emit('click');
  }, index);
const allInboxes = () => window.getByRole('treeitem', { name: /^All Inboxes/ });
const badge = () => app.evaluate(() => globalThis.testBadge);
/** The number in the Dock is that of the sidebar, and both are as many as expected. */
async function expectUnread(count: number): Promise<void> {
  await expect.poll(badge).toBe(count);
  const shown = allInboxes().locator('.count');
  if (count > 0) await expect(shown).toHaveText(new RegExp(`^${count}`));
  else await expect(shown).toHaveCount(0);
}
const from = (subject: string) => `Robin Example | ${subject}`;
const act = async (account: DemoAccount, subject: string, menuItem: string) => {
  await openFolder(window, account, 'Inbox');
  await row(window, subject).click();
  await chooseMenuItem(app, menuItem);
};

test('new mail has a notification, and the number in the Dock is that of unread mail', async () => {
  // The first download has unread messages, and nobody is told about them.
  await expectUnread(14);
  expect(await notices()).toEqual([]);

  await deliver(app, 'demo-gmail', rawMail('First'));
  await expectNotices(from('First'));
  await expectUnread(15);
  await deliver(app, 'demo-zoho', rawMail('Second'));
  await expectNotices(from('First'), from('Second'));
  await expectUnread(16);

  // Reading and filing change the number, and tell nothing.
  await act('demo-gmail', 'First', 'Mark as Read');
  await expectUnread(15);
  await act('demo-zoho', 'Second', 'Delete');
  await expectUnread(14);
  await chooseMenuItem(app, 'Undo');
  await expect(row(window, 'Second')).toBeVisible();
  await expectUnread(15);
  await upToDate(window);
  await window.evaluate(() => macmail.checkNow('demo-zoho'));
  await expectNotices(from('First'), from('Second'));

  // The number is there from the start, also without a connection.
  await app.close();
  await launch('--demo-servers-off');
  await expectUnread(15);
  expect(await notices()).toEqual([]);
});

test('mail that another device has read, or moves into the Inbox, is not told', async () => {
  await asOtherProgram(app, 'demo-gmail', (client) =>
    client.append('INBOX', Buffer.from(rawMail('Read elsewhere')), ['\\Seen']),
  );
  await expect(row(window, 'Read elsewhere')).toBeVisible();
  await deliver(app, 'demo-zoho', rawMail('Moving'));
  await expectNotices(from('Moving'));
  for (const [source, target] of [
    ['INBOX', 'Trash'],
    ['Trash', 'INBOX'],
  ] as const) {
    await asOtherProgram(app, 'demo-zoho', async (client) => {
      await client.mailboxOpen(source);
      await client.messageMove({ header: { subject: 'Moving' } }, target);
    });
    await window.evaluate(() => macmail.checkNow('demo-zoho'));
    await expect(row(window, 'Moving')).toHaveCount(target === 'INBOX' ? 1 : 0);
  }
  await expectNotices(from('Moving'));
});

test('a click on a notification opens its message, also when no window is open', async () => {
  await openFolder(window, 'demo-gmail', 'Sent');
  await deliver(app, 'demo-zoho', rawMail('To be opened', 'The words of it.'));
  await expectNotices(from('To be opened'));
  await click(0);
  await expect(allInboxes()).toHaveAttribute('aria-selected', 'true');
  await expect(selectedRows(window)).toContainText(['To be opened']);
  await expect(window.frameLocator('.message-frame').locator('body')).toContainText('The words');

  await deliver(app, 'demo-gmail', rawMail('Without a window', 'Other words.'));
  await expectNotices(from('To be opened'), from('Without a window'));
  // The app goes on as long as another window is open, on a Mac without one too.
  await openSettings(app);
  await window.close();
  const opened = app.waitForEvent('window');
  await click(1);
  window = await opened;
  await expect(selectedRows(window)).toContainText(['Without a window']);
  await expect(window.frameLocator('.message-frame').locator('body')).toContainText('Other words.');
});

test('after a time offline one notification is for all of it', async () => {
  for (const account of ['demo-gmail', 'demo-zoho'] as const) await setServer(app, account, false);
  const states = () =>
    window.evaluate(async () => (await macmail.accounts()).map(({ status }) => status.state));
  await expect.poll(states).toEqual(['offline', 'offline']);
  // The servers are back before the app looks again, and mail has come in.
  await deliver(app, 'demo-gmail', rawMail('While away 1'));
  await deliver(app, 'demo-gmail', rawMail('While away 2'));
  await deliver(app, 'demo-zoho', rawMail('While away 3'));
  await window.evaluate(() => macmail.networkReturned());
  await expectNotices('3 new messages | From Robin Example');
  await expectUnread(17);
  await deliver(app, 'demo-zoho', rawMail('Now'));
  await expectNotices('3 new messages | From Robin Example', from('Now'));
});

test('a second kind of account is told and counted too, and many messages have one', async () => {
  const password = 'A password of its own 1';
  // It says nothing by itself, so all that is delivered between two checks comes at once.
  await server.start(password, { idle: false });
  const id = await addOwnAccount(app, window, server.account, password);
  const inbox = () =>
    window.evaluate(
      async (id) => (await macmail.folders(id)).find(({ role }) => role === 'inbox')?.unread ?? 0,
      id,
    );
  const unread = await inbox();
  expect(unread).toBeGreaterThan(0);
  await expectUnread(unread);
  expect(await notices()).toEqual([]);

  server.deliver(rawMail('For Jo'));
  await window.evaluate((id) => macmail.checkNow(id), id);
  await expectNotices(from('For Jo'));
  for (const name of ['Dana', 'Kim', 'Pat', 'Sam']) {
    server.deliver(rawMail(`From ${name}`).replace('Robin', name).replace('robin', name));
  }
  await window.evaluate((id) => macmail.checkNow(id), id);
  await expect.poll(async () => (await notices()).length).toBe(2);
  expect(plain(await notices())[1]).toMatch(/^4 new messages \| From (\w+ Example(, | and )?){4}$/);
  await expectUnread(unread + 5);
});
