/** Making, renaming, deleting and emptying folders, read back from the servers. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { rawMail } from '../../src/engine/testing.ts';
import {
  accountGroup,
  appendTo,
  asOtherProgram,
  chooseFromMenu,
  chooseMenuItem,
  type DemoAccount,
  folder,
  launchApp,
  onServer,
  openFolder,
  organize,
  row,
  rows,
  upToDate,
} from './app.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-e2e-'));
  app = await launchApp(userData);
  window = await app.firstWindow();
  await upToDate(window);
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

const notice = (text: string) => window.getByRole('status').filter({ hasText: text });
const heading = () => window.getByRole('heading', { level: 1 });
const naming = () => window.getByRole('dialog');
const question = () => window.getByRole('alertdialog');

const pathsOnServer = (account: DemoAccount) =>
  asOtherProgram(app, account, async (client) => (await client.list()).map(({ path }) => path));

const subjectsOn = async (account: DemoAccount, path: string) =>
  (await onServer(app, account, path)).map(({ subject }) => subject);

/** Chooses from the small menu of a folder. */
async function chooseFor(account: DemoAccount, name: string, item: string): Promise<void> {
  await chooseFromMenu(app, item);
  await folder(window, account, name).click({ button: 'right' });
}

for (const account of ['demo-gmail', 'demo-zoho'] as const) {
  test(`${account}: a folder is made, renamed and deleted, and its messages stay`, async () => {
    // From the menu of the account's name, with the keyboard alone after that.
    await chooseFromMenu(app, 'New Folder…');
    await accountGroup(window, account)
      .getByText(account === 'demo-gmail' ? 'Gmail demo' : 'Zoho demo')
      .click({ button: 'right' });
    await expect(naming()).toHaveAccessibleName('New Folder');
    await expect(naming().getByLabel('Name')).toBeFocused();
    await window.keyboard.type('Inbox');
    await window.keyboard.press('Enter');
    await expect(naming().getByRole('alert')).toHaveText(/./);
    await window.keyboard.press('ControlOrMeta+a');
    await window.keyboard.type('Boats');
    await window.keyboard.press('Enter');
    await expect(naming()).toHaveCount(0);
    await expect(folder(window, account, 'Boats')).toBeVisible();
    await expect.poll(() => pathsOnServer(account)).toContain('Boats');

    await chooseFor(account, 'Boats', 'New Folder…');
    await window.keyboard.type('Sails');
    await window.keyboard.press('Enter');
    await expect(folder(window, account, 'Sails')).toBeVisible();

    // From the menu bar it is about the folder that is open.
    await folder(window, account, 'Boats').getByText('Boats', { exact: true }).click();
    await expect(heading()).toHaveText('Boats');
    await chooseMenuItem(app, 'Rename Folder…');
    await expect(naming().getByLabel('Name')).toHaveValue('Boats');
    await window.keyboard.type('Ships');
    await window.keyboard.press('Enter');
    await expect(heading()).toHaveText('Ships');
    const paths = await pathsOnServer(account);
    expect(paths).toEqual(expect.arrayContaining(['Ships', 'Ships/Sails']));
    expect(paths).not.toContain('Boats');

    await chooseMenuItem(app, 'Delete Folder…');
    await expect(window.getByRole('alert')).toContainText('There are folders in “Ships”');
    await window.getByRole('button', { name: 'Dismiss' }).click();
    await chooseFor(account, 'Sails', 'Delete Folder…');
    await expect(question()).toContainText('There are no messages in it.');
    await question().getByRole('button', { name: 'Delete Folder' }).click();
    await expect(folder(window, account, 'Sails')).toHaveCount(0);

    await appendTo(app, account, 'Ships', [rawMail('One'), rawMail('Two')]);
    await chooseMenuItem(app, 'Delete Folder…');
    const place = account === 'demo-gmail' ? 'stay in All Mail' : 'be moved to Trash';
    await expect(question()).toContainText(`There are 2 messages in it. They will ${place}.`);
    // Return and Escape mean Cancel.
    await expect(question().getByRole('button', { name: 'Cancel' })).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(question()).toHaveCount(0);
    expect(await subjectsOn(account, 'Ships')).toEqual(['One', 'Two']);

    await chooseMenuItem(app, 'Delete Folder…');
    await question().getByRole('button', { name: 'Delete Folder' }).click();
    await expect(notice('Deleted the folder Ships')).toBeVisible();
    await expect(folder(window, account, 'Ships')).toHaveCount(0);
    expect(await pathsOnServer(account)).not.toContain('Ships');
    const kept = account === 'demo-gmail' ? '[Gmail]/All Mail' : 'Trash';
    expect(await subjectsOn(account, kept)).toEqual(expect.arrayContaining(['One', 'Two']));
  });

  test(`${account}: a message that comes after the question keeps its folder`, async () => {
    const own = account === 'demo-gmail' ? 'Travel' : 'Templates';
    await openFolder(window, account, own);
    await chooseMenuItem(app, 'Delete Folder…');
    await expect(question().getByRole('button', { name: 'Delete Folder' })).toHaveAttribute(
      ...(['aria-disabled', 'false'] as const),
    );
    await appendTo(app, account, own, [rawMail('Just came')]);
    await question().getByRole('button', { name: 'Delete Folder' }).click();
    await expect(window.getByRole('alert')).toContainText('was not deleted');
    expect(await subjectsOn(account, own)).toContain('Just came');
    await expect(folder(window, account, own)).toBeVisible();
  });
}

test('the special folders cannot be renamed or deleted', async () => {
  const isEnabled = (id: string) =>
    app.evaluate(({ Menu }, id) => Menu.getApplicationMenu()?.getMenuItemById(id)?.enabled, id);
  await openFolder(window, 'demo-gmail', 'Travel');
  await expect.poll(() => isEnabled('delete-folder')).toBe(true);
  for (const name of ['Inbox', 'Sent', 'Trash', 'All Mail']) {
    await openFolder(window, 'demo-gmail', name);
    await expect.poll(() => isEnabled('delete-folder')).toBe(false);
    expect(await isEnabled('rename-folder')).toBe(false);
  }
});

test('emptying Trash asks first, and leaves a message that comes meanwhile', async () => {
  await organize(app, false);
  for (const account of ['demo-gmail', 'demo-zoho'] as const) {
    const trash = account === 'demo-gmail' ? '[Gmail]/Trash' : 'Trash';
    await appendTo(app, account, trash, [rawMail('Old one'), rawMail('Old two')]);
    await chooseMenuItem(app, 'Get New Mail');
    await openFolder(window, account, 'Trash');
    await expect(row(window, 'Old two')).toBeVisible();
    await upToDate(window);
    const count = await rows(window).count();
    const others = await subjectsOn(account, 'INBOX');

    await chooseFor(account, 'Trash', 'Empty Trash…');
    await expect(question()).toContainText(`${count} messages in`);
    await appendTo(app, account, trash, [rawMail('Just came')]);
    // It is in the list behind the question too, and still stays.
    await window.evaluate((account) => macmail.checkNow(account), account);
    await expect(row(window, 'Just came')).toBeVisible({ timeout: 15_000 });
    await question().getByRole('button', { name: 'Empty Trash' }).click();
    await expect(row(window, 'Old two')).toHaveCount(0);
    await expect.poll(() => subjectsOn(account, trash), { timeout: 15_000 }).toEqual(['Just came']);
    expect(await subjectsOn(account, 'INBOX')).toEqual(others);
  }

  // From the menu bar in a mailbox of all accounts, it is about all of them.
  await chooseMenuItem(app, 'Go to All Inboxes');
  await chooseMenuItem(app, 'Get New Mail');
  await upToDate(window);
  await chooseMenuItem(app, 'Empty Trash…');
  await expect(question()).toContainText('2 messages in all accounts');
  await question().getByRole('button', { name: 'Empty Trash' }).click();
  await expect.poll(() => subjectsOn('demo-gmail', '[Gmail]/Trash')).toEqual([]);
  await expect.poll(() => subjectsOn('demo-zoho', 'Trash')).toEqual([]);
});
