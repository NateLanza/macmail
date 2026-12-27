/** Mailboxes of all accounts, conversations, filters, and searching on the server. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { rawMail } from '../../src/engine/testing.ts';
import { writeMessage } from '../../src/fakes/mime.ts';
import {
  appendTo,
  chooseFromMenu,
  chooseMenuItem,
  command,
  type DemoAccount,
  deliver,
  folder,
  launchApp,
  list,
  onServer,
  openFolder,
  organize,
  press,
  row,
  rows,
  selectedRows,
  upToDate,
} from './app.ts';
import { reportEmptyRows, watchRows, writeBigInbox } from './bigInbox.ts';
import { colorOf, contrast, difference, pixelsOf } from './pixels.ts';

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
  await upToDate(window);
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

const button = (name: string) =>
  window.getByRole('toolbar').getByRole('button', { name, exact: true });
const filter = (name: string) =>
  window.getByRole('group', { name: 'Show only' }).getByRole('button', { name });
const notice = (text: string) => window.getByRole('status').filter({ hasText: text });
const pane = () => window.getByRole('main', { name: 'Message' });
const conversation = () => pane().getByRole('group', { name: 'Conversation' });
const mailbox = (name: string) =>
  window.getByRole('treeitem', { name: new RegExp(`^${name}(,|$)`), exact: true });
const heading = () => window.getByRole('heading', { level: 1 });
const key = process.platform === 'darwin' ? 'Meta' : 'Control';
const minute = 60_000;

/** The names of folders on each server. */
const paths = {
  'demo-gmail': { sent: '[Gmail]/Sent Mail', trash: '[Gmail]/Trash', own: 'Travel' },
  'demo-zoho': { sent: 'Sent', trash: 'Trash', own: 'Templates' },
} as const;

const subjectsOn = async (account: DemoAccount, path: string) =>
  (await onServer(app, account, path)).map(({ subject }) => subject);

/** Waits until the server has, in this folder, those of the subjects that are named. */
const expectOnServer = (account: DemoAccount, path: string, all: string[], there: string[]) =>
  expect
    .poll(
      async () => {
        const subjects = await subjectsOn(account, path);
        return subjects.filter((one) => all.includes(one)).sort();
      },
      { timeout: 15_000, message: `${account} ${path}` },
    )
    .toEqual(there.toSorted());

const robin = { name: 'Robin Example', address: 'robin@example.com' };
const sam = { name: 'Sam Example', address: 'sam@example.com' };

/** A conversation of five messages, one minute apart: three in the Inbox, one in Sent, one filed. */
async function deliverConversation(account: DemoAccount): Promise<string[]> {
  const alex = { 'demo-gmail': 'alex@gmail-like.test', 'demo-zoho': 'alex@studio.example' };
  const me = { name: 'Alex Marlow', address: alex[account] };
  const { sent, own } = paths[account];
  const start = Date.now() - 10 * minute;
  const subjects = ['Boat 1', 'Boat 2', 'Boat 3', 'Boat 4', 'Boat 5'];
  const places = ['INBOX', sent, 'INBOX', own, 'INBOX'];
  const from = [robin, me, sam, robin, robin];
  const references: string[] = [];
  for (const [index, subject] of subjects.entries()) {
    const id = `<boat-${index + 1}@example.com>`;
    const raw = writeMessage({
      ...{ id, date: start + index * minute, from: from[index] ?? robin, to: [me], subject },
      ...{ text: `Text of ${subject}.`, references: [...references] },
    });
    references.push(id);
    const flags = subject === 'Boat 1' || places[index] !== 'INBOX' ? ['\\Seen'] : [];
    await appendTo(app, account, places[index] ?? '', [raw], {
      ...{ flags, date: start + index * minute },
    });
  }
  await chooseMenuItem(app, 'Get New Mail');
  await openFolder(window, account, 'Inbox');
  await expect(row(window, 'Boat 5')).toBeVisible({ timeout: 15_000 });
  await upToDate(window);
  return subjects;
}

test('the mailboxes of all accounts stand above them, and Command-1 goes to the first', async () => {
  await expect(heading()).toHaveText('All Inboxes');
  await expect(mailbox('All Inboxes')).toHaveAttribute('aria-selected', 'true');
  await deliver(app, 'demo-gmail', rawMail('For Gmail'));
  await deliver(app, 'demo-zoho', rawMail('For Zoho'));
  await expect(row(window, 'For Gmail')).toContainText('Gmail demo');
  await expect(row(window, 'For Zoho')).toContainText('Zoho demo');
  for (const name of ['Flagged', 'All Drafts', 'All Sent']) {
    await window.getByRole('tree').focus();
    await window.keyboard.press('ArrowDown');
    await expect(heading()).toHaveText(name);
  }
  await expect(mailbox('All Sent')).toHaveAttribute('aria-label', 'All Sent');
  await press(app, '1', command);
  await expect(heading()).toHaveText('All Inboxes');

  // The number of flagged messages follows what is done.
  const first = await window
    .getByRole('treeitem', { name: /^Flagged/ })
    .first()
    .getAttribute('aria-label');
  expect(first).toMatch(/^Flagged, \d+ in all$/);
  await row(window, 'For Zoho').click();
  await button('Flag').click();
  const before = Number(first?.match(/\d+/)?.[0]);
  await expect(
    window.getByRole('treeitem', { name: `Flagged, ${before + 1} in all`, exact: true }),
  ).toBeVisible();
});

test('messages of both accounts are archived from All Inboxes on both servers', async () => {
  await asArchive();
  await deliver(app, 'demo-gmail', rawMail('One for Gmail'));
  await deliver(app, 'demo-zoho', rawMail('One for Zoho'));
  await row(window, 'One for Gmail').click();
  await row(window, 'One for Zoho').click({ modifiers: [key] });
  await expect(pane()).toHaveText('2 messages selected');

  await button('Move To').click();
  await expect(window.getByRole('dialog')).toHaveCount(0);
  await expect(window.getByRole('alert')).toContainText('of more than one account');
  await window.getByRole('button', { name: 'Dismiss' }).click();

  await button('Archive').click();
  await expect(notice('Archived 2 messages')).toBeVisible();
  await expect(row(window, 'One for Gmail')).toHaveCount(0);
  await expectOnServer('demo-gmail', 'INBOX', ['One for Gmail'], []);
  await expectOnServer('demo-gmail', '[Gmail]/All Mail', ['One for Gmail'], ['One for Gmail']);
  await expectOnServer('demo-zoho', 'INBOX', ['One for Zoho'], []);
  await expectOnServer('demo-zoho', 'Archive', ['One for Zoho'], ['One for Zoho']);

  await press(app, 'z', command);
  await expect(row(window, 'One for Zoho')).toBeVisible();
  await expect(selectedRows(window)).toHaveCount(2);
  await expectOnServer('demo-gmail', 'INBOX', ['One for Gmail'], ['One for Gmail']);
  await expectOnServer('demo-zoho', 'INBOX', ['One for Zoho'], ['One for Zoho']);
});

/** The demo of Zoho has no folder for this. */
const asArchive = () => window.evaluate(() => macmail.createFolder('demo-zoho', 'Archive'));

test('a message with several labels is in the list of flagged messages once', async () => {
  await deliver(app, 'demo-gmail', rawMail('Many labels'));
  await expect(row(window, 'Many labels')).toBeVisible();
  await row(window, 'Many labels').click();
  await button('Flag').click();
  await button('Move To').click();
  await expect(window.getByRole('dialog').getByRole('combobox')).toBeFocused();
  await window.keyboard.type('travel');
  await window.keyboard.press('Enter');
  await expect(notice('Moved 1 message to Travel')).toBeVisible();
  await window
    .getByRole('treeitem', { name: /^Flagged/ })
    .first()
    .click();
  await expect(row(window, 'Many labels')).toHaveCount(1);
  await expect(row(window, 'Many labels')).toContainText('Travel in Gmail demo');
});

for (const account of ['demo-gmail', 'demo-zoho'] as const) {
  test(`${account}: what is done with a conversation is done with its messages in the mailbox`, async () => {
    if (account === 'demo-zoho') await asArchive();
    const all = await deliverConversation(account);
    const { sent, trash, own } = paths[account];
    const inInbox = ['Boat 1', 'Boat 3', 'Boat 5'];
    const elsewhere = async () => {
      await expectOnServer(account, sent, all, ['Boat 2']);
      await expectOnServer(account, own, all, ['Boat 4']);
    };
    const line = row(window, 'Boat 5');
    await expect(rows(window).filter({ hasText: 'Boat' })).toHaveCount(1);
    await expect(line).toContainText('Robin Example, Sam Example');
    await expect(line.getByTitle('3 messages')).toBeVisible();
    await expect(line.getByLabel('Unread')).toBeVisible();

    await line.click();
    await expect(pane()).toContainText('4 messages');
    await button('Delete').click();
    await expect(notice('Moved 3 messages to Trash')).toBeVisible();
    await expectOnServer(account, 'INBOX', all, []);
    await expectOnServer(account, trash, all, inInbox);
    await elsewhere();

    await press(app, 'z', command);
    await expect(line).toBeVisible();
    await expectOnServer(account, 'INBOX', all, inInbox);
    await expectOnServer(account, trash, all, []);
    await elsewhere();

    await button('Archive').click();
    await expect(notice('Archived 3 messages')).toBeVisible();
    await expectOnServer(account, 'INBOX', all, []);
    const archive = account === 'demo-gmail' ? '[Gmail]/All Mail' : 'Archive';
    // On Gmail everything is in there anyway.
    await expectOnServer(account, archive, all, account === 'demo-gmail' ? all : inInbox);
    await elsewhere();
  });
}

test('the pane shows the whole conversation, and one message of it can be filed alone', async () => {
  const all = await deliverConversation('demo-zoho');
  await row(window, 'Boat 5').click();
  const folded = conversation().getByRole('button', { expanded: false });
  const opened = conversation().getByRole('article');
  // The two unread ones are open, one of them the newest. Those that were read are lines.
  await expect(folded).toHaveCount(2);
  await expect(folded.first()).toContainText('Robin Example');
  await expect(folded.last()).toContainText('Sent');
  await expect(opened).toHaveCount(2);
  const text = (index: number) => opened.nth(index).frameLocator('.message-frame').locator('body');
  await expect(text(1)).toContainText('Text of Boat 5.');
  await expect
    .poll(async () => {
      const mail = await onServer(app, 'demo-zoho', 'INBOX');
      return mail.filter(({ subject }) => all.includes(subject)).map(({ flags }) => flags);
    })
    .toEqual([['\\Seen'], ['\\Seen'], ['\\Seen']]);

  // With the keyboard: it opens with Return, and closes in the same way.
  await folded.first().focus();
  await window.keyboard.press('Enter');
  await expect(opened).toHaveCount(3);
  await expect(text(0)).toContainText('Text of Boat 1.');
  await expect(opened.first().getByRole('button', { name: 'Fold this message' })).toBeFocused();
  await window.keyboard.press('Enter');
  await expect(opened).toHaveCount(2);
  await expect(folded.first()).toBeFocused();

  await chooseFromMenu(app, 'Delete');
  await opened.last().getByRole('button', { name: 'Actions for this message' }).click();
  await expect(notice('Moved 1 message to Trash')).toBeVisible();
  await expect(row(window, 'Boat 3')).toBeVisible();
  await expect(selectedRows(window)).toHaveCount(1);
  await expectOnServer('demo-zoho', 'INBOX', all, ['Boat 1', 'Boat 3']);
  await expectOnServer('demo-zoho', 'Trash', all, ['Boat 5']);
  await expectOnServer('demo-zoho', 'Sent', all, ['Boat 2']);
});

test('conversations can be turned off for all lists, also for the next start', async () => {
  await deliverConversation('demo-gmail');
  const boats = () => rows(window).filter({ hasText: 'Boat' });
  await expect(boats()).toHaveCount(1);
  await organize(app, false);
  await expect(boats()).toHaveCount(3);
  await app.close();
  await launch();
  await expect(boats()).toHaveCount(3);
  await organize(app, true);
  await expect(boats()).toHaveCount(1);
});

/** The colors of the system that a Mac offers, and some that leave the least room for a text. */
const accents = {
  blue: '#007aff',
  purple: '#a550a7',
  pink: '#f74f9e',
  red: '#ff5257',
  orange: '#f7821b',
  yellow: '#ffc600',
  green: '#62ba46',
  graphite: '#8c8c8c',
  white: '#ffffff',
  black: '#000000',
  lime: '#00ff00',
  cyan: '#00ffff',
};

test('the row under the mouse has a bar and a tint, on which its text can be read', async () => {
  const line = row(window, 'Re: Poster proofs');
  await rows(window).first().click();
  const styleOf = (property: string) =>
    line.evaluate((one, name) => one.computedStyleMap().get(name)?.toString() ?? '', property);
  const setAccent = (color: string) =>
    window.evaluate(`document.documentElement.style.setProperty('--system-accent', '${color}')`);
  for (const colorScheme of ['light', 'dark'] as const) {
    await window.emulateMedia({ colorScheme });
    await line.hover();
    await expect.poll(() => styleOf('box-shadow')).toContain('inset');
    const colors = await line.evaluate((one) => {
      const color = (selector: string) => {
        const found = one.querySelector(selector);
        return found?.computedStyleMap().get('color')?.toString() ?? '';
      };
      return { soft: color('time'), flag: color('.icon-flagged') };
    });
    for (const [name, accent] of Object.entries(accents)) {
      await setAccent(accent);
      // While a picture of a part is taken, the mouse is nowhere.
      const { width, pixels } = await pixelsOf(window, await window.screenshot());
      const place = (await line.boundingBox()) ?? { x: 0, y: 0, width: 0 };
      const at = (x: number) =>
        pixels[(Math.round(place.y) + 2) * width + Math.round(place.x + x)] ?? [0, 0, 0];
      const end = at(place.width - 2);
      const startOf = async (selector: string) =>
        ((await line.locator(selector).boundingBox())?.x ?? 0) - place.x;
      const says = `${name}, ${colorScheme}`;
      // The tint gets weaker to the right, so the beginning of each text has the least contrast.
      const soft = contrast(colorOf(colors.soft), at(await startOf('.marks')));
      expect(soft, says).toBeGreaterThanOrEqual(4.5);
      const flag = contrast(colorOf(colors.flag), at(await startOf('.icon-flagged')));
      expect(flag, says).toBeGreaterThanOrEqual(4.5);
      const canvas = colorOf(colorScheme === 'light' ? '#ffffff' : '#1e1e20');
      expect(contrast(at(1), canvas), says).toBeGreaterThan(3);
      expect(difference(at(4), canvas), says).toBeGreaterThan(difference(end, canvas));
      expect(difference(end, canvas), says).toBeGreaterThan(0);
    }
  }

  // Not while the mouse is elsewhere, not on a selected row, and not while something is dragged.
  expect(await styleOf('box-shadow')).toContain('inset');
  await window.getByRole('searchbox').hover();
  expect(await styleOf('box-shadow')).toBe('none');
  await line.click();
  expect(await styleOf('box-shadow')).toBe('none');
  expect(await styleOf('background-image')).toBe('none');
  await rows(window).first().click();
  await line.hover();
  await expect.poll(() => styleOf('box-shadow')).toContain('inset');
  await window.mouse.down();
  await folder(window, 'demo-zoho', 'Drafts').hover();
  await folder(window, 'demo-zoho', 'Drafts').hover();
  await expect(list(window)).toHaveClass(/is-dragging/);
  await rows(window).nth(1).hover();
  expect(
    await list(window).evaluate(
      (one) =>
        [...one.querySelectorAll('.row')].filter(
          (row) => row.computedStyleMap().get('box-shadow')?.toString() !== 'none',
        ).length,
    ),
  ).toBe(0);
  await window.keyboard.press('Escape');
  await window.mouse.up();
});

test('a filtered list says so, keeps what was just read, and takes new mail in', async () => {
  await organize(app, false);
  await openFolder(window, 'demo-gmail', 'Inbox');
  await deliver(app, 'demo-gmail', rawMail('First one'));
  await expect(row(window, 'First one')).toBeVisible();
  const whole = await rows(window).count();
  await filter('Unread').click();
  await expect(window.getByText('Only unread messages', { exact: true })).toBeVisible();
  await expect.poll(() => rows(window).count()).toBeLessThan(whole);
  const isMarked = () =>
    app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('only-unread')?.checked);
  await expect.poll(isMarked).toBe(true);

  await row(window, 'First one').click();
  await expect(row(window, 'First one').getByLabel('Unread')).toHaveCount(0, { timeout: 5_000 });
  await deliver(app, 'demo-gmail', rawMail('Second one'));
  await expect(row(window, 'Second one')).toBeVisible();
  await expect(row(window, 'First one')).toBeVisible();
  await expect(selectedRows(window)).toHaveCount(1);

  await chooseMenuItem(app, 'Show Only with Attachments');
  await expect(window.getByText('Only unread messages with attachments')).toBeVisible();
  await expect(row(window, 'Second one')).toHaveCount(0);
  await chooseMenuItem(app, 'Show Only with Attachments');
  await expect(row(window, 'Second one')).toBeVisible();
  // The filter has changed, so what is read is gone now.
  await expect(row(window, 'First one')).toHaveCount(0);

  await window.getByRole('searchbox').fill('one');
  await expect(heading()).toHaveText('Search');
  await expect(row(window, 'Second one')).toBeVisible();
  await expect(row(window, 'First one')).toHaveCount(0);
  await window.getByRole('button', { name: 'Show All' }).click();
  await expect(row(window, 'First one')).toBeVisible();
  await filter('Unread').click();
  await openFolder(window, 'demo-zoho', 'Inbox');
  await expect(filter('Unread')).toHaveAttribute('aria-pressed', 'false');
});

test('a message that is only on the server is found there, opened, flagged and archived', async () => {
  // Nothing that is so old is downloaded with its text.
  const date = Date.now() - 200 * 24 * 60 * minute;
  await asArchive();
  const old = [rawMail('From long ago', 'The word is zanzibar.')];
  await appendTo(app, 'demo-zoho', 'Templates', old, { flags: ['\\Seen'], date });
  await window.getByRole('searchbox').fill('zanzibar');
  await expect(window.getByText('No Messages Found')).toBeVisible();
  await window.getByRole('button', { name: 'Search on the Server' }).click();
  const found = row(window, 'From long ago');
  await expect(found).toBeVisible({ timeout: 15_000 });
  await expect(found).toContainText('Templates in Zoho demo');
  await expect(notice('1 message more on the server.')).toBeVisible();

  await found.click();
  await expect(pane().frameLocator('iframe').locator('body')).toContainText('zanzibar');
  await button('Flag').click();
  await expect
    .poll(async () => (await onServer(app, 'demo-zoho', 'Templates')).at(-1)?.flags)
    .toContain('\\Flagged');
  await button('Archive').click();
  await expectOnServer('demo-zoho', 'Archive', ['From long ago'], ['From long ago']);
  await expectOnServer('demo-zoho', 'Templates', ['From long ago'], []);
});

test('All Inboxes with 100,000 messages opens in under 200 ms, and no row stays empty', async () => {
  await app.close();
  for (const account of ['demo-gmail', 'demo-zoho'] as const) {
    writeBigInbox(userData, account, 50_000);
  }
  await launch('--demo-servers-off');
  await expect(row(window, 'Mail 50000')).toHaveCount(2);
  const times: number[] = [];
  for (let round = 0; round < 5; round += 1) {
    await mailbox('All Sent').click();
    await expect(heading()).toHaveText('All Sent');
    await expect(row(window, 'Mail 50000')).toHaveCount(0);
    times.push(
      await window.evaluate<number>(`(async () => {
        const item = [...document.querySelectorAll('[role=treeitem]')]
          .find((one) => one.getAttribute('aria-label').startsWith('All Inboxes'));
        const isThere = () =>
          [...document.querySelectorAll('.subject')].some((one) => one.textContent === 'Mail 50000');
        const start = performance.now();
        item.firstElementChild.click();
        while (!isThere()) await new Promise(requestAnimationFrame);
        return performance.now() - start;
      })()`),
    );
  }
  console.log(`All Inboxes of 100,000 messages: ${times.map(Math.round).join(', ')} ms`);
  expect(times.toSorted((a, b) => a - b)[2]).toBeLessThan(200);

  await watchRows(window, 100_000);
  await list(window).hover();
  for (let turn = 0; turn < 40; turn += 1) {
    await window.mouse.wheel(0, 1_500);
    await window.waitForTimeout(16);
  }
  await window.waitForTimeout(500);
  await reportEmptyRows(window, 'Wheel');
  for (const place of [0.5, 0.95, 0.2]) {
    await list(window).evaluate((element, place) => {
      element.scrollTo(0, element.scrollHeight * place);
    }, place);
    // Long enough to see many frames also where only 40 are drawn in a second, as on GitHub's Mac.
    await window.waitForTimeout(1_000);
    await reportEmptyRows(window, `Jump to ${place}`);
  }
});

test('the folder of a found message is named, and searching can stay in one mailbox', async () => {
  await deliver(app, 'demo-zoho', rawMail('Somewhere'));
  await expect(row(window, 'Somewhere')).toBeVisible();
  await window.getByRole('searchbox').fill('Somewhere');
  await expect(row(window, 'Somewhere')).toContainText('Inbox in Zoho demo');
  await window.getByRole('radio', { name: 'All Inboxes' }).check();
  await expect(row(window, 'Somewhere')).toContainText('Inbox in Zoho demo');
  await folder(window, 'demo-gmail', 'Inbox').click();
  await window.getByRole('searchbox').fill('Somewhere');
  await expect(window.getByText('No Messages Found')).toBeVisible();
});
