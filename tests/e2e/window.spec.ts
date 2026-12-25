import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { Cache } from '../../src/engine/cache/cache.ts';
import { openCache } from '../../src/engine/cache/schema.ts';
import { rawMail } from '../../src/engine/testing.ts';
import {
  accountGroup,
  asOtherProgram,
  chooseMenuItem,
  command,
  type DemoAccount,
  deliver,
  folder,
  launchApp,
  list,
  openFolder,
  press,
  row,
  rows,
  selectedRows,
  setServer,
  subjects,
  upToDate,
} from './app.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

async function launch(...args: string[]): Promise<void> {
  app = await launchApp(userData, ...args);
  window = await app.firstWindow();
}

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-e2e-'));
  await launch();
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

const button = (name: string) =>
  window.getByRole('toolbar').getByRole('button', { name, exact: true });
const notice = (text: string) => window.getByRole('status').filter({ hasText: text });
const search = () => window.getByRole('searchbox', { name: 'Search' });
const pane = () => window.getByRole('main', { name: 'Message' });

/** The subjects of a folder on the server. */
const onServer = (account: DemoAccount, path: string) =>
  asOtherProgram(app, account, async (client) => {
    await client.mailboxOpen(path);
    const found: { subject: string; flags: string[] }[] = [];
    for await (const { envelope, flags } of client.fetch('1:*', { envelope: true, flags: true })) {
      found.push({ subject: envelope?.subject ?? '', flags: [...(flags ?? [])] });
    }
    return found;
  });

/** Waits until the server has the message in this folder, and says which flags it has there. */
async function flagsOnServer(account: DemoAccount, path: string, subject: string) {
  let flags: string[] | undefined;
  await expect
    .poll(
      async () => {
        flags = (await onServer(account, path)).find((one) => one.subject === subject)?.flags;
        return flags !== undefined;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return flags ?? [];
}

const goneFromServer = (account: DemoAccount, path: string, subject: string) =>
  expect
    .poll(async () => (await onServer(account, path)).map((one) => one.subject), {
      timeout: 15_000,
    })
    .not.toContain(subject);

const appendTo = (account: DemoAccount, path: string, mails: readonly string[]) =>
  asOtherProgram(app, account, async (client) => {
    for (const mail of mails) await client.append(path, Buffer.from(mail));
  });

/** Enough mail in the Inbox to scroll through, `Mail 1` first. */
async function fillInbox(count: number): Promise<void> {
  const mails = Array.from({ length: count }, (_, index) => rawMail(`Mail ${index + 1}`));
  await appendTo('demo-gmail', 'INBOX', mails);
  await expect(row(window, `Mail ${count}`)).toBeVisible();
  await upToDate(window);
}

/** Chooses one message of the open folder and nothing else. */
async function choose(subject: string): Promise<void> {
  await row(window, subject).click();
  await expect(selectedRows(window)).toHaveCount(1);
}

const selectedSubjects = () => selectedRows(window).locator('.subject').allTextContents();

const scrollTop = () => list(window).evaluate((element) => element.scrollTop);

const hasFocus = (locator: ReturnType<typeof list>) => expect(locator).toBeFocused();

/** The system's menu cannot be reached by a test, so this chooses from it instead of opening it. */
const chooseFromContextMenu = (label: string) =>
  app.evaluate(({ Menu }, label) => {
    const { popup } = Menu.prototype;
    Menu.prototype.popup = function (options) {
      Menu.prototype.popup = popup;
      const item = this.items.find((one) => one.label === label);
      if (item?.enabled) item.click();
      options?.callback?.();
    };
  }, label);

test('begins in the first Inbox, with both accounts beside it', async () => {
  await upToDate(window);
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Inbox');
  const names = async (account: DemoAccount) =>
    (await accountGroup(window, account).getByRole('treeitem').allTextContents()).map((text) =>
      text.replace(/\d+$/, ''),
    );
  expect(await names('demo-gmail')).toEqual([
    'Inbox',
    'Flagged',
    'Drafts',
    'Sent',
    'All Mail',
    'Junk',
    'Trash',
    '[Gmail]',
    'Receipts',
    'Travel',
  ]);
  expect(await names('demo-zoho')).toEqual([
    'Inbox',
    'Drafts',
    'Sent',
    'Junk',
    'Trash',
    'Outbox',
    'Snoozed',
    'Templates',
  ]);
  // Nothing is selected, so nothing is marked as read by itself.
  await expect(selectedRows(window)).toHaveCount(0);
  await expect(pane()).toHaveText('No Message Selected');

  // A folder that only holds others opens and closes, and the list stays.
  const holder = folder(window, 'demo-gmail', '\\[Gmail\\]');
  await holder.click();
  await expect(holder).toHaveAttribute('aria-expanded', 'true');
  await expect(folder(window, 'demo-gmail', 'Important')).toBeVisible();
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Inbox');
});

test('new mail is a row within 5 seconds, and the selection and the place stay', async () => {
  await upToDate(window);
  await fillInbox(40);
  await list(window).hover();
  await window.mouse.wheel(0, 54 * 12);
  await expect.poll(scrollTop).toBe(54 * 12);
  await choose('Mail 25');
  const placeOf = async () => (await row(window, 'Mail 25').boundingBox())?.y;
  const before = await placeOf();

  await deliver(app, 'demo-gmail', rawMail('While you scrolled'));
  await expect.poll(scrollTop, { timeout: 5_000 }).toBe(54 * 13);
  expect(await placeOf()).toBe(before);
  expect(await selectedSubjects()).toEqual(['Mail 25']);

  // At the very top new mail comes into sight.
  await list(window).evaluate((element) => element.scrollTo(0, 0));
  await expect(row(window, 'While you scrolled')).toBeVisible();
  await deliver(app, 'demo-gmail', rawMail('At the top'));
  await expect(row(window, 'At the top')).toBeInViewport({ timeout: 5_000 });
});

test('one button gets the mail of both accounts at once, also without the sidebar', async () => {
  await upToDate(window);
  await window.evaluate(`(() => {
    const report = document.querySelector('.for-screen-readers');
    globalThis.said = [];
    const listen = () => said.push(report.textContent);
    new MutationObserver(listen).observe(report, { childList: true, characterData: true, subtree: true });
  })()`);
  const check = button('Get New Mail');
  await expect(check).toHaveAttribute('title', /^Get New Mail \((⇧⌘N|Ctrl\+Shift\+N)\)$/);
  const turning = () =>
    window.evaluate<boolean>(
      `document.querySelector('.icon-check').getAnimations().some((one) => one.playState === 'running')`,
    );

  for (const round of ['with the sidebar', 'without it']) {
    // A server does not tell of new mail in these folders by itself.
    await appendTo('demo-gmail', 'Travel', [rawMail(`Gmail ${round}`)]);
    await appendTo('demo-zoho', 'Templates', [rawMail(`Zoho ${round}`)]);
    const found = async () => [
      (await subjects(window, 'demo-gmail', 'Travel')).includes(`Gmail ${round}`),
      (await subjects(window, 'demo-zoho', 'Templates')).includes(`Zoho ${round}`),
    ];
    expect(await found()).toEqual([false, false]);
    await expect(check).toBeEnabled();
    const start = Date.now();
    await check.click();
    expect(await turning()).toBe(true);
    await expect.poll(found, { timeout: 2_000, intervals: [20] }).toEqual([true, true]);
    console.log(`Mail of both accounts ${round}: ${Date.now() - start} ms after the click`);
    await expect.poll(turning, { intervals: [20] }).toBe(false);
    expect(Date.now() - start).toBeGreaterThan(500);
    await press(app, 's', 'control', 'meta');
    await expect(window.getByRole('navigation', { name: 'Mailboxes' })).toHaveCount(
      round === 'with the sidebar' ? 0 : 1,
    );
  }
  const said = ['Checking for new mail', 'Finished checking for new mail'];
  expect(await window.evaluate('said')).toEqual([...said, ...said]);

  // With less motion, a sign that stands still takes the place of the turning icon.
  await window.emulateMedia({ reducedMotion: 'reduce' });
  await expect(check.locator('.icon-hourglass')).toBeHidden();
  await check.click();
  await expect(check.locator('.icon-hourglass')).toBeVisible();
  await expect(check.locator('.icon-check')).toBeHidden();
  await expect(check.locator('.icon-check')).toBeVisible();
});

test('in the smallest window only the title of the list is cut off', async () => {
  await upToDate(window);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setContentSize(700, 420),
  );
  await expect.poll(() => window.evaluate('innerWidth')).toBe(700);
  const seen = await window.evaluate<{
    isCut: boolean;
    title: number;
    search: number;
    edges: number[];
    buttons: number[];
  }>(`(() => {
    const line = document.querySelector('.title p');
    line.textContent = '1,234 messages, 56 unread';
    const bar = document.querySelector('.toolbar');
    const boxes = [...bar.children].map((one) => one.getBoundingClientRect());
    return {
      isCut: line.scrollWidth > line.clientWidth,
      title: line.clientWidth,
      search: bar.querySelector('.search').offsetWidth,
      edges: [...boxes.flatMap(({ left, right }) => [left, right]), innerWidth],
      buttons: [...bar.querySelectorAll('button')].map((one) => one.offsetWidth),
    };
  })()`);
  console.log(`At 700 by 420: ${JSON.stringify(seen)}`);
  expect(seen.isCut).toBe(true);
  expect(seen.title).toBeGreaterThan(80);
  expect(seen.search).toBe(120);
  // Nothing lies over its neighbor or outside the window, and no button is narrower than the rest.
  expect(seen.edges).toEqual(seen.edges.toSorted((a, b) => a - b));
  expect(new Set(seen.buttons).size).toBe(1);
  expect(seen.buttons).toHaveLength(11);
});

test('moving needs a folder that was chosen: Return alone does nothing', async () => {
  await upToDate(window);
  await openFolder(window, 'demo-zoho', 'Inbox');
  await deliver(app, 'demo-zoho', rawMail('Stays here'));
  await choose('Stays here');
  await button('Move To').click();
  const dialog = window.getByRole('dialog');
  const chosen = dialog.getByRole('option', { selected: true });
  await expect(dialog.getByRole('combobox')).toBeFocused();
  await expect(chosen).toHaveCount(0);
  await window.keyboard.press('Enter');
  await window.waitForTimeout(300);
  await expect(dialog).toBeVisible();
  await expect(row(window, 'Stays here')).toBeVisible();

  await window.keyboard.type('t');
  await expect(chosen).toHaveCount(1);
  await window.keyboard.press('Backspace');
  await expect(chosen).toHaveCount(0);
  await window.keyboard.press('ArrowDown');
  await expect(chosen).toHaveText(['Drafts']);
  await window.keyboard.press('ArrowDown');
  await window.keyboard.press('ArrowDown');
  const name = await chosen.textContent();
  await window.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(notice(`Moved 1 message to ${name}`)).toBeVisible();
});

test('mail is filed from the toolbar, the menus, by shortcut and by dragging, on both servers', async () => {
  await upToDate(window);
  for (const account of ['demo-gmail', 'demo-zoho'] as const) {
    const isGmail = account === 'demo-gmail';
    const spam = isGmail ? '[Gmail]/Spam' : 'Spam';
    const trash = isGmail ? '[Gmail]/Trash' : 'Trash';
    const own = isGmail ? 'Travel' : 'Templates';
    const archive = isGmail ? '[Gmail]/All Mail' : 'Archive';
    if (!isGmail) {
      await asOtherProgram(app, account, (client) => client.mailboxCreate('Archive'));
      await button('Get New Mail').click();
      await expect(folder(window, account, 'Archive')).toBeVisible();
    }
    const names = ['Marked', 'Archived', 'Moved', 'Dragged', 'Deleted', 'Junk', 'Undone'];
    await appendTo(
      account,
      'INBOX',
      names.map((name) => rawMail(name)),
    );
    await openFolder(window, account, 'Inbox');
    await choose('Marked');

    // Read and unread, flag and no flag.
    await expect(row(window, 'Marked').getByLabel('Unread')).toHaveCount(0, { timeout: 5_000 });
    expect(await flagsOnServer(account, 'INBOX', 'Marked')).toContain('\\Seen');
    await press(app, 'u', command, 'shift');
    await expect(row(window, 'Marked').getByLabel('Unread')).toBeVisible();
    await button('Flag').click();
    await expect(row(window, 'Marked').getByLabel('Flagged')).toBeVisible();
    await expect.poll(() => flagsOnServer(account, 'INBOX', 'Marked')).toEqual(['\\Flagged']);
    await chooseMenuItem(app, 'Mark as Read');
    await chooseMenuItem(app, 'Remove Flag');
    await expect(row(window, 'Marked').getByLabel('Flagged')).toHaveCount(0);
    await expect.poll(() => flagsOnServer(account, 'INBOX', 'Marked')).toEqual(['\\Seen']);

    await choose('Archived');
    await press(app, 'a', 'control', 'meta');
    await expect(notice('Archived 1 message')).toBeVisible();
    await expect(row(window, 'Archived')).toHaveCount(0);

    await choose('Moved');
    await press(app, 'm', command, 'shift');
    const choices = window.getByRole('dialog').getByRole('listbox');
    await expect(choices.getByRole('option', { name: 'Inbox' })).toHaveCount(0);
    await window.keyboard.type(own.slice(0, 4).toLowerCase());
    await expect(choices.getByRole('option')).toHaveText([own]);
    await window.keyboard.press('Enter');
    await expect(notice(`Moved 1 message to ${own}`)).toBeVisible();
    await hasFocus(list(window));

    await row(window, 'Dragged').dragTo(folder(window, account, own));
    await expect(row(window, 'Dragged')).toHaveCount(0);

    await choose('Deleted');
    await window.keyboard.press('Backspace');
    await expect(notice('Moved 1 message to Trash')).toBeVisible();

    await choose('Junk');
    await chooseFromContextMenu('Move to Junk');
    await row(window, 'Junk').click({ button: 'right' });
    await expect(row(window, 'Junk')).toHaveCount(0);

    await choose('Undone');
    await button('Delete').click();
    await expect(row(window, 'Undone')).toHaveCount(0);
    await press(app, 'z', command);
    await expect(row(window, 'Undone')).toBeVisible();
    await expect.poll(selectedSubjects).toEqual(['Undone']);

    for (const [subject, path] of [
      ['Archived', archive],
      ['Moved', own],
      ['Dragged', own],
      ['Deleted', trash],
      ['Junk', spam],
      ['Undone', 'INBOX'],
    ] as const) {
      await flagsOnServer(account, path, subject);
      if (path !== 'INBOX') await goneFromServer(account, 'INBOX', subject);
      expect(await subjects(window, account, path)).toContain(subject);
    }

    await openFolder(window, account, 'Junk');
    await choose('Junk');
    await button('Not Junk').click();
    await expect(row(window, 'Junk')).toHaveCount(0);
    await flagsOnServer(account, 'INBOX', 'Junk');
    await goneFromServer(account, spam, 'Junk');
  }
});

test('deleting forever asks first, and Cancel is the answer of the Return key', async () => {
  await upToDate(window);
  await openFolder(window, 'demo-gmail', 'Trash');
  const count = await rows(window).count();
  expect(count).toBeGreaterThan(1);
  await rows(window).first().click();
  await press(app, 'a', command);
  await expect(selectedRows(window)).toHaveCount(count);
  await window.keyboard.press('Delete');
  const question = window.getByRole('alertdialog', { name: `Delete ${count} messages forever?` });
  await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await window.keyboard.press('Enter');
  await expect(question).toHaveCount(0);
  await expect(rows(window)).toHaveCount(count);
  await hasFocus(list(window));

  await button('Delete Forever').click();
  await question.getByRole('button', { name: 'Delete Forever' }).click();
  await expect(window.getByText('No Messages', { exact: true })).toBeVisible();
  await expect(notice(`Deleted ${count} messages forever`).getByRole('button')).toHaveCount(0);
  await hasFocus(list(window));
  await expect
    .poll(() => onServer('demo-gmail', '[Gmail]/Trash').catch(() => []), { timeout: 15_000 })
    .toEqual([]);
});

test('without a connection mail is filed at once, and the account is shown as offline', async () => {
  await upToDate(window);
  await deliver(app, 'demo-gmail', rawMail('Filed offline'));
  await choose('Filed offline');
  await setServer(app, 'demo-gmail', false);
  const group = accountGroup(window, 'demo-gmail');
  await expect(group.getByText('Offline')).toBeVisible({ timeout: 15_000 });
  await expect(accountGroup(window, 'demo-zoho').getByText('Offline')).toHaveCount(0);

  const milliseconds = await window.evaluate<number>(`(async () => {
    const isThere = () =>
      [...document.querySelectorAll('.subject')].some((one) => one.textContent === 'Filed offline');
    const start = performance.now();
    document.querySelector('button[aria-label="Archive"]').click();
    while (isThere()) await new Promise(requestAnimationFrame);
    return performance.now() - start;
  })()`);
  console.log(`Archived offline in ${Math.round(milliseconds)} ms`);
  expect(milliseconds).toBeLessThan(500);

  await setServer(app, 'demo-gmail', true);
  await goneFromServer('demo-gmail', 'INBOX', 'Filed offline');
  await flagsOnServer('demo-gmail', '[Gmail]/All Mail', 'Filed offline');
  await expect(group.getByText('Offline')).toHaveCount(0);
});

test('messages are selected as on a Mac', async () => {
  await upToDate(window);
  await fillInbox(30);
  await choose('Mail 28');
  await row(window, 'Mail 25').click({ modifiers: ['Shift'] });
  expect(await selectedSubjects()).toEqual(['Mail 28', 'Mail 27', 'Mail 26', 'Mail 25']);
  await expect(pane()).toHaveText('4 messages selected');
  const key = process.platform === 'darwin' ? 'Meta' : 'Control';
  await row(window, 'Mail 27').click({ modifiers: [key] });
  await row(window, 'Mail 30').click({ modifiers: [key] });
  expect(await selectedSubjects()).toEqual(['Mail 30', 'Mail 28', 'Mail 26', 'Mail 25']);

  await choose('Mail 29');
  await window.keyboard.press('ArrowDown');
  expect(await selectedSubjects()).toEqual(['Mail 28']);
  await window.keyboard.press('Shift+ArrowDown');
  await window.keyboard.press('Shift+ArrowDown');
  expect(await selectedSubjects()).toEqual(['Mail 28', 'Mail 27', 'Mail 26']);
  await window.keyboard.press('Shift+ArrowUp');
  expect(await selectedSubjects()).toEqual(['Mail 28', 'Mail 27']);
  // The arrow keys bring the next message into sight.
  for (let step = 0; step < 20; step += 1) await window.keyboard.press('ArrowDown');
  await expect(selectedRows(window)).toBeInViewport({ ratio: 1 });

  await press(app, 'a', command);
  const count = (await subjects(window, 'demo-gmail', 'INBOX')).length;
  await expect(pane()).toHaveText(`${count} messages selected`);
});

test('after filing the next message is selected, and at the end the one above', async () => {
  await upToDate(window);
  await fillInbox(6);
  await choose('Mail 6');
  await button('Archive').click();
  await expect.poll(selectedSubjects).toEqual(['Mail 5']);
  await button('Delete').click();
  await expect.poll(selectedSubjects).toEqual(['Mail 4']);
  await button('Move to Junk').click();
  await expect.poll(selectedSubjects).toEqual(['Mail 3']);
  await row(window, 'Mail 2').click({ modifiers: ['Shift'] });
  await row(window, 'Mail 3').dragTo(folder(window, 'demo-gmail', 'Travel'));
  await expect.poll(selectedSubjects).toEqual(['Mail 1']);
  // What stays in the list stays selected.
  await button('Flag').click();
  await expect(row(window, 'Mail 1').getByLabel('Flagged')).toBeVisible();
  expect(await selectedSubjects()).toEqual(['Mail 1']);

  await rows(window).last().click();
  const above = await rows(window).nth(-2).locator('.subject').textContent();
  await window.keyboard.press('Backspace');
  await expect.poll(selectedSubjects).toEqual([above]);
});

test('search finds as one types, files what it found, and gives the list back', async () => {
  await upToDate(window);
  await fillInbox(40);
  await appendTo('demo-gmail', 'Travel', [rawMail('Mail for a trip')]);
  // A server only tells of new mail in the Inbox by itself.
  await chooseMenuItem(app, 'Get New Mail');
  await expect
    .poll(() => subjects(window, 'demo-gmail', 'Travel'), { timeout: 15_000 })
    .toContain('Mail for a trip');
  await list(window).hover();
  await window.mouse.wheel(0, 540);
  await expect.poll(scrollTop).toBe(540);
  await choose('Mail 25');

  await press(app, 'f', 'alt', command);
  await expect(search()).toBeFocused();
  await window.keyboard.type('lighth');
  await expect(row(window, 'Re: Walk on Saturday?').first()).toBeVisible();
  await expect(row(window, 'Re: Walk on Saturday?').first()).toContainText('Inbox in Gmail demo');
  await expect(window.getByText('Only downloaded mail is searched.')).toBeVisible();
  await search().fill('nothing-has-this');
  await expect(window.getByText('No Messages Found')).toBeVisible();

  await search().fill('trip');
  await expect(row(window, 'Mail for a trip')).toContainText('Travel in Gmail demo');
  await window.getByRole('radio', { name: 'Inbox' }).check();
  await expect(window.getByText('No Messages Found')).toBeVisible();
  await window.getByRole('radio', { name: 'All Mailboxes' }).check();
  await choose('Mail for a trip');
  await button('Delete').click();
  await expect(row(window, 'Mail for a trip')).toHaveCount(0);
  await flagsOnServer('demo-gmail', '[Gmail]/Trash', 'Mail for a trip');

  await search().press('Escape');
  await expect(search()).toHaveValue('');
  await expect(row(window, 'Mail 25')).toBeVisible();
  expect(await selectedSubjects()).toEqual(['Mail 25']);
  expect(await scrollTop()).toBe(540);
  await hasFocus(list(window));
});

test('Command-Z undoes typing in the search field, and filing in the list', async () => {
  await upToDate(window);
  await deliver(app, 'demo-gmail', rawMail('Filed away'));
  await choose('Filed away');
  await window.keyboard.press('Backspace');
  await expect(row(window, 'Filed away')).toHaveCount(0);

  await search().click();
  await window.keyboard.type('walk');
  await expect(search()).toHaveValue('walk');
  await press(app, 'z', command);
  await expect(search()).toHaveValue('');
  expect(await subjects(window, 'demo-gmail', 'INBOX')).not.toContain('Filed away');

  await window.keyboard.press('Escape');
  await hasFocus(list(window));
  await press(app, 'z', command);
  await expect(row(window, 'Filed away')).toBeVisible();
});

test('in the search field Command-Delete deletes to the beginning, and the menu what is selected', async () => {
  await upToDate(window);
  await rows(window).nth(1).click();
  const before = await subjects(window, 'demo-gmail', 'INBOX');
  const mark = (start: number, end = start) =>
    window.evaluate(`document.activeElement.setSelectionRange(${start}, ${end})`);
  await search().click();
  await window.keyboard.type('walk on saturday');
  await mark(8);
  await chooseMenuItem(app, 'Delete');
  await window.waitForTimeout(200);
  await expect(search()).toHaveValue('walk on saturday');

  await chooseMenuItem(app, 'Delete', true);
  await expect(search()).toHaveValue('saturday');
  // At the beginning there is nothing left to delete.
  await chooseMenuItem(app, 'Delete', true);
  await window.waitForTimeout(200);
  await expect(search()).toHaveValue('saturday');
  await press(app, 'z', command);
  await expect(search()).toHaveValue('walk on saturday');

  await mark(4, 7);
  await chooseMenuItem(app, 'Delete', true);
  await expect(search()).toHaveValue('walk saturday');
  await mark(0, 5);
  await chooseMenuItem(app, 'Delete');
  await expect(search()).toHaveValue('saturday');
  expect(await subjects(window, 'demo-gmail', 'INBOX')).toEqual(before);
});

test('a missing Archive folder is made after a yes, and not after a no', async () => {
  await upToDate(window);
  await openFolder(window, 'demo-zoho', 'Inbox');
  await deliver(app, 'demo-zoho', rawMail('For the archive'));
  await choose('For the archive');
  await button('Archive').click();
  const question = window.getByRole('alertdialog', { name: 'Create an Archive folder?' });
  await expect(question).toContainText('Zoho demo has no folder for archived messages yet.');
  await window.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expect(row(window, 'For the archive')).toBeVisible();
  await expect(folder(window, 'demo-zoho', 'Archive')).toHaveCount(0);
  await hasFocus(list(window));

  await button('Archive').click();
  await question.getByRole('button', { name: 'Create Folder' }).click();
  await expect(row(window, 'For the archive')).toHaveCount(0);
  await expect(notice('Archived 1 message')).toBeVisible();
  await hasFocus(list(window));
  await openFolder(window, 'demo-zoho', 'Archive');
  await expect(row(window, 'For the archive')).toBeVisible();
  await flagsOnServer('demo-zoho', 'Archive', 'For the archive');
});

test('a change that the server refused says why until it is dismissed', async () => {
  await upToDate(window);
  await openFolder(window, 'demo-zoho', 'Inbox');
  await deliver(app, 'demo-zoho', rawMail('Going nowhere'));
  await choose('Going nowhere');
  await asOtherProgram(app, 'demo-zoho', (client) => client.mailboxDelete('Templates'));
  await row(window, 'Going nowhere').dragTo(folder(window, 'demo-zoho', 'Templates'));
  const problem = window.getByRole('alert').getByText('1 message could not be moved in Zoho demo.');
  await expect(problem).toBeVisible({ timeout: 15_000 });
  await expect(row(window, 'Going nowhere')).toBeVisible();
  console.log(await problem.textContent());
  await window.waitForTimeout(1_000);
  await expect(problem).toBeVisible();
  await window.getByRole('button', { name: 'Dismiss' }).click();
  await expect(problem).toHaveCount(0);
  await hasFocus(list(window));
});

const enginePid = () =>
  app.evaluate(
    ({ app }) => app.getAppMetrics().find(({ name }) => name === 'MacMail engine')?.pid ?? 0,
  );
const kill = (pid: number) => app.evaluate((_, pid) => process.kill(pid, 'SIGKILL'), pid);

test('the engine is killed, and the window goes on with the same selection', async () => {
  await upToDate(window);
  await fillInbox(20);
  await choose('Mail 12');
  await row(window, 'Mail 10').click({ modifiers: ['Shift'] });
  const before = await enginePid();
  await kill(before);
  await expect.poll(enginePid).not.toBe(before);
  await upToDate(window);
  expect(await selectedSubjects()).toEqual(['Mail 12', 'Mail 11', 'Mail 10']);
  await expect(window.getByText('Mail is not available')).toHaveCount(0);
  await deliver(app, 'demo-gmail', rawMail('After the crash'));
  await expect(row(window, 'After the crash')).toBeVisible({ timeout: 5_000 });
});

test('the engine is killed again and again: the pauses grow, and the window says so', async () => {
  await upToDate(window);
  await rows(window).nth(2).click();
  const selected = await selectedSubjects();
  const late = window.getByRole('status').getByText('Mail is not available at the moment.');
  const pauses: number[] = [];
  let pid = await enginePid();
  while (pauses.length < 7) {
    await kill(pid);
    const start = Date.now();
    let next = pid;
    while (next === pid || next === 0) {
      await window.waitForTimeout(25);
      next = await enginePid();
    }
    pauses.push(Date.now() - start);
    pid = next;
    if (pauses.length === 7) break;
    // It is not killed before it has begun to work, as an engine with a fault would not be either.
    await window.waitForTimeout(400);
  }
  console.log(`Milliseconds until the engine ran again: ${pauses.join(', ')}`);
  for (const pause of pauses.slice(0, 3)) expect(pause).toBeLessThan(900);
  for (const [index, least] of [1_000, 2_000, 4_000, 8_000].entries()) {
    expect(pauses[index + 3]).toBeGreaterThan(least - 100);
    expect(pauses[index + 3]).toBeLessThan(least + 1_500);
  }
  await expect(late).toHaveCount(0, { timeout: 10_000 });
  await upToDate(window);
  expect(await selectedSubjects()).toEqual(selected);

  await kill(await enginePid());
  await expect(late).toBeVisible();
  // The window still answers, and what cannot be done is said at once.
  await button('Delete').click();
  await expect(window.getByRole('alert')).toContainText('Try this again in a moment.');
  expect(await selectedSubjects()).toEqual(selected);
});

test('the network returns, the Mac wakes up or the user asks, and the accounts connect at once', async () => {
  await upToDate(window);
  const offline = window.getByText('Offline', { exact: true });
  for (const wake of [
    () => window.evaluate("dispatchEvent(new Event('online'))"),
    () => app.evaluate(({ powerMonitor }) => powerMonitor.emit('resume')),
    () => app.evaluate(({ powerMonitor }) => powerMonitor.emit('unlock-screen')),
    () => button('Get New Mail').click(),
  ]) {
    await setServer(app, 'demo-gmail', false);
    await expect(offline).toBeVisible({ timeout: 15_000 });
    // Some tries later the next one is far enough away to tell it from the one that is asked for.
    await window.waitForTimeout(6_000);
    await setServer(app, 'demo-gmail', true);
    await wake();
    await expect(offline).toHaveCount(0, { timeout: 1_500 });
    await upToDate(window);
  }
});

test('the panes keep the widths they were given, and the sidebar can be hidden', async () => {
  await upToDate(window);
  const divider = (name: string) => window.getByRole('separator', { name });
  const width = async (name: string) => Number(await divider(name).getAttribute('aria-valuenow'));
  const drag = async (name: string, by: number) => {
    const box = await divider(name).boundingBox();
    if (!box) throw new Error('There is no divider');
    await window.mouse.move(box.x + box.width / 2, 300);
    await window.mouse.down();
    await window.mouse.move(box.x + box.width / 2 + by, 300, { steps: 4 });
    await window.mouse.up();
  };
  const before = [await width('Width of the sidebar'), await width('Width of the list')];
  await drag('Width of the sidebar', 40);
  await drag('Width of the list', -50);
  const after = [(before[0] ?? 0) + 40, (before[1] ?? 0) - 50];
  const widths = async () => [
    await width('Width of the sidebar'),
    await width('Width of the list'),
  ];
  expect(await widths()).toEqual(after);
  await divider('Width of the list').press('ArrowRight');
  after[1] = (after[1] ?? 0) + 10;

  await app.close();
  await launch();
  await upToDate(window);
  expect(await widths()).toEqual(after);

  const sidebar = window.getByRole('navigation', { name: 'Mailboxes' });
  await press(app, 's', 'control', 'meta');
  await expect(sidebar).toHaveCount(0);
  await expect(rows(window).first()).toBeVisible();
  await chooseMenuItem(app, 'Show Sidebar');
  await expect(sidebar).toBeVisible();
});

test('a message is read after a second, and stays unread when the user says so', async () => {
  await upToDate(window);
  await deliver(app, 'demo-gmail', rawMail('Look at me', 'Some words.'));
  const unread = row(window, 'Look at me').getByLabel('Unread');
  await expect(unread).toBeVisible();
  await choose('Look at me');
  await expect(unread).toHaveCount(0, { timeout: 3_000 });
  await chooseMenuItem(app, 'Mark as Unread');
  await expect(unread).toBeVisible();
  await window.waitForTimeout(2_000);
  await expect(unread).toBeVisible();

  await press(app, 'h', command, 'shift');
  await expect(window.getByRole('region', { name: 'All headers' })).toContainText('MIME-Version');
  await press(app, 'u', 'alt', command);
  await expect(window.getByRole('region', { name: 'Source' })).toContainText('Subject: Look at me');
  await chooseMenuItem(app, 'Hide Raw Source');
  await expect(window.frameLocator('.message iframe').getByText('Some words.')).toBeVisible();
});

test('the sidebar can be used with the keyboard alone', async () => {
  await upToDate(window);
  await window.getByRole('tree').focus();
  await window.keyboard.press('ArrowDown');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Flagged');
  for (let step = 0; step < 6; step += 1) await window.keyboard.press('ArrowDown');
  const holder = folder(window, 'demo-gmail', '\\[Gmail\\]');
  await window.keyboard.press('ArrowRight');
  await expect(holder).toHaveAttribute('aria-expanded', 'true');
  await window.keyboard.press('ArrowRight');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Important');
  await window.keyboard.press('ArrowLeft');
  await window.keyboard.press('ArrowLeft');
  await expect(holder).toHaveAttribute('aria-expanded', 'false');
  await hasFocus(window.getByRole('tree'));
  await press(app, '1', command);
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Inbox');
});

test('hostile names are shown as text and do not disturb the row', async () => {
  await upToDate(window);
  await fillInbox(3);
  const plain = await row(window, 'Mail 2').boundingBox();
  const markup = '<img src=x onerror="document.title=1"><b>x</b>';
  const turned = '\u202egnp.exe\u2066';
  const encode = (text: string) => `=?utf-8?B?${Buffer.from(text).toString('base64')}?=`;
  const encoded = [`${markup} ${turned}\n${'long '.repeat(400)}`, `${turned}${markup}`].map(encode);
  const name = `${turned}<i>.txt`;
  const raw = [
    `From: ${encoded[1]} <robin@example.com>`,
    'To: Kim Example <kim@example.com>',
    `Subject: ${encoded[0]}`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary=limit',
    '',
    '--limit',
    'Content-Type: text/plain',
    '',
    'Hello.',
    '--limit',
    'Content-Type: application/octet-stream',
    `Content-Disposition: attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    '',
    'x',
    '--limit--',
    '',
  ].join('\r\n');
  await deliver(app, 'demo-gmail', raw);
  const hostile = rows(window).filter({ hasText: '<b>x</b>' });
  await expect(hostile).toBeVisible();
  const title = await window.title();
  const box = await hostile.boundingBox();
  expect(box?.height).toBe(plain?.height);
  expect(box?.width).toBe(plain?.width);
  expect(await hostile.locator('img, b, i').count()).toBe(0);
  // The date stands where it stands in the other rows.
  const right = async (locator: ReturnType<typeof row>) => {
    const date = await locator.locator('time').boundingBox();
    return Math.round((date?.x ?? 0) + (date?.width ?? 0));
  };
  expect(await right(hostile)).toBe(await right(row(window, 'Mail 2')));

  await hostile.click();
  const files = pane().getByRole('list', { name: 'Attachments' }).getByRole('listitem');
  await expect(files).toContainText('.txt');
  await expect(pane().getByText('<robin@example.com>')).toBeVisible();
  const outside = await window.evaluate(`({
    isWide: document.documentElement.scrollWidth > innerWidth,
    isTall: document.documentElement.scrollHeight > innerHeight,
    pictures: document.querySelectorAll('.pane img, .pane b, .pane i').length,
  })`);
  expect(outside).toEqual({ isWide: false, isTall: false, pictures: 0 });
  expect(await window.title()).toBe(title);
});

/** Puts a folder of this size into the cache of the app, which is not running. */
function writeBigInbox(count: number): void {
  const database = openCache(join(userData, 'demo', 'cache.db'));
  const cache = new Cache(database);
  const inbox = cache.folders('demo-gmail').find(({ path }) => path === 'INBOX');
  if (!inbox?.state) throw new Error('There is no Inbox to fill');
  const newest = Date.now();
  const messages = Array.from({ length: count }, (_, index) => ({
    uid: index + 1,
    flags: index % 3 === 0 ? [] : ['\\Seen'],
    gmailId: String(1_000_000 + index),
    date: newest - (count - index) * 600_000,
    headers: {
      size: 2_000,
      hasAttachments: index % 5 === 0,
      subject: `Mail ${index + 1}`,
      from: [{ name: `Person ${index % 97}`, address: `person-${index % 97}@example.com` }],
      to: [{ name: 'Kim Example', address: 'kim@example.com' }],
      cc: [],
      bcc: [],
      replyTo: [],
      sentAt: null,
      messageId: `<big-${index}@example.com>`,
      inReplyTo: null,
      references: [],
    },
  }));
  const state = { ...inbox.state, uidNext: count + 1, total: count, unread: Math.ceil(count / 3) };
  cache.replaceFolder('demo-gmail', inbox.id, messages, state);
  database.close();
}

test('no row in sight stays empty for more than 200 ms in a folder of 50,000 messages', async () => {
  await upToDate(window);
  await app.close();
  writeBigInbox(50_000);
  await launch('--demo-servers-off');
  await expect(row(window, 'Mail 50000')).toBeVisible();

  // Looks at every frame which places in the list are in sight, and how long each has had no
  // finished row. The time between two frames counts too, so a window that hangs is noticed.
  await window.evaluate(`(() => {
    const list = document.getElementById('messages');
    const height = list.querySelector('.row').offsetHeight;
    const seen = { emptyFor: 0, frame: 0, frames: 0, places: 0 };
    globalThis.seen = seen;
    let emptySince = new Map();
    let last = performance.now();
    const look = () => {
      const now = performance.now();
      const { scrollTop, clientHeight } = list;
      const filled = new Set();
      for (const one of list.querySelectorAll('.row')) {
        if (one.querySelector('.subject')) filled.add(Number(one.getAttribute('aria-posinset')) - 1);
      }
      const still = new Map();
      const end = Math.min(50_000, Math.ceil((scrollTop + clientHeight) / height));
      for (let place = Math.floor(scrollTop / height); place < end; place += 1) {
        seen.places += 1;
        const since = emptySince.get(place) ?? last;
        if (emptySince.has(place)) seen.emptyFor = Math.max(seen.emptyFor, now - since);
        if (!filled.has(place)) still.set(place, since);
      }
      emptySince = still;
      seen.frame = Math.max(seen.frame, now - last);
      seen.frames += 1;
      last = now;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  })()`);
  const report = async (what: string) => {
    const seen = await window.evaluate<{ emptyFor: number; frame: number; frames: number }>(
      `(() => { const now = { ...seen }; Object.assign(seen, { emptyFor: 0, frame: 0, frames: 0 }); return now; })()`,
    );
    const text = `empty for ${Math.round(seen.emptyFor)} ms at most, longest frame ${Math.round(seen.frame)} ms`;
    console.log(`${what}: ${text}, ${seen.frames} frames, at ${await scrollTop()}`);
    expect(seen.frames).toBeGreaterThan(20);
    expect(seen.emptyFor).toBeLessThan(200);
  };
  // Long enough for a computer that draws only 30 frames in a second.
  await window.waitForTimeout(1_000);
  await report('At rest');

  await list(window).hover();
  for (let turn = 0; turn < 60; turn += 1) {
    await window.mouse.wheel(0, 1_500);
    await window.waitForTimeout(16);
  }
  await window.waitForTimeout(500);
  expect(await scrollTop()).toBeGreaterThan(50_000);
  await report('Wheel');

  // The scroll bar, from where it is to the middle and then to the end.
  const box = await list(window).boundingBox();
  if (!box) throw new Error('There is no list');
  const whole = 50_000 * 54;
  await list(window).evaluate((element) => element.scrollTo(0, 0));
  const bar = await list(window).evaluate((element) => element.offsetWidth - element.clientWidth);
  expect(bar).toBeGreaterThan(5);
  const x = box.x + box.width - bar / 2;
  // In so long a list the handle is as short as it gets, and on a Mac there is no button above it.
  await window.mouse.move(x, box.y + (process.platform === 'darwin' ? 10 : 24));
  // The bar is drawn at its new place a moment after the list has moved, and only then takes the drag.
  await window.waitForTimeout(200);
  await window.mouse.down();
  await window.mouse.move(x, box.y + box.height / 2, { steps: 40 });
  await window.waitForTimeout(500);
  expect(await scrollTop()).toBeGreaterThan(whole * 0.35);
  expect(await scrollTop()).toBeLessThan(whole * 0.65);
  await report('Scroll bar to the middle');
  await window.mouse.move(x, box.y + box.height, { steps: 40 });
  await window.mouse.up();
  await window.waitForTimeout(500);
  expect(await scrollTop()).toBeGreaterThan(whole * 0.95);
  await report('Scroll bar to the end');

  await list(window).evaluate((element) => element.scrollTo(0, 1_000_000));
  await list(window).focus();
  // Without letting go, each press is the repetition of a held key.
  for (let press = 0; press < 90; press += 1) {
    await window.keyboard.down('PageDown');
    await window.waitForTimeout(33);
  }
  await window.keyboard.up('PageDown');
  await window.waitForTimeout(500);
  expect(await scrollTop()).toBeGreaterThan(1_010_000);
  await report('Page Down');

  // All of it is selected and filed as quickly as asked for.
  await press(app, 'a', command);
  await expect(pane()).toHaveText(`${(50_000).toLocaleString()} messages selected`);
});
