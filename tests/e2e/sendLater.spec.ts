/** Messages for later: from the menu beside Send until they arrive. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { outgoingMail } from '../../src/engine/testing.ts';
import {
  addOwnAccount,
  chooseMenuItem,
  engine,
  killEngine,
  launchApp,
  root,
  upToDate,
} from './app.ts';
import { answerDialogs, quit, said } from './dialogs.ts';
import { OwnServer } from './mailServer.ts';
import {
  address,
  field,
  inOutbox,
  kill,
  launchDemo,
  newMessage,
  other,
  received,
  stored,
  text,
  writer,
} from './writing.ts';

const minute = 60_000;
const hour = 60 * minute;

let userData: string;
let app: ElectronApplication;
let window: Page;

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-later-'));
  ({ app, window } = await launchDemo(userData));
});
test.afterEach(async () => {
  await kill(app);
  rmSync(userData, { recursive: true, force: true, maxRetries: 10 });
});

const skip = (milliseconds: number) => engine(app, 'testSkip', { milliseconds });
const messages = async () => (await window.evaluate(() => macmail.outbox())).messages;
const find = async (subject: string) => (await messages()).find((one) => one.subject === subject);
const isIn = async (subject: string, state: string) =>
  expect.poll(async () => (await find(subject))?.state, { timeout: 20_000 }).toBe(state);
const notices = () =>
  app.evaluate(() => globalThis.testNotices.map(({ title, body }) => `${title} | ${body}`));

async function write(subject: string): Promise<Page> {
  const page = await newMessage(app, window);
  await address(page, subject);
  await text(page).click();
  await page.keyboard.type(`The words of ${subject}`);
  return page;
}

const openMenu = async (page: Page) => {
  await page.getByRole('button', { name: 'Send Later' }).click();
  return page.getByRole('menu', { name: 'Send Later' });
};

/** Chooses from the menu, and waits until the window is gone. */
async function sendTomorrow(page: Page): Promise<void> {
  const closed = page.waitForEvent('close');
  await (await openMenu(page)).getByRole('menuitem', { name: /^Tomorrow Morning/ }).click();
  await closed;
}

const pane = () => window.getByRole('main', { name: 'Message' });
const button = (name: string) => pane().getByRole('button', { name, exact: true });
const rowOf = (subject: string) =>
  window.getByRole('listbox', { name: 'Outbox' }).getByRole('option').filter({ hasText: subject });

const tomorrow = (at: number) => {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 8).getTime();
};

const picture = async (page: Page, name: string) => {
  const directory = join(root, 'out', 'stage3');
  mkdirSync(directory, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: join(directory, `${name}-${colorScheme}.png`) });
  }
};

test('the menu beside Send has times, and the message goes at the one that is chosen', async () => {
  const page = await write('In the morning');
  const menu = await openMenu(page);
  await expect(menu).toContainText('only while the Mac is awake and MacMail is open');
  await expect(menu.getByRole('menuitem').first()).toHaveText('Send Now');
  await expect(menu.getByRole('menuitem').last()).toHaveText('Other…');
  await expect(menu.getByRole('menuitem', { name: /^This Evening/ })).toHaveCount(
    new Date().getHours() < 17 ? 1 : 0,
  );
  await picture(page, 'send-menu');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  const planned = tomorrow(Date.now());
  await sendTomorrow(page);

  const message = await find('In the morning');
  expect(message).toMatchObject({ state: 'waiting', nextAt: planned, plannedAt: planned });
  const entry = window.getByRole('treeitem', { name: /^Outbox, 1/ });
  await expect(entry).toHaveAccessibleName('Outbox, 1');
  await entry.click();
  const day = new Date(planned).toLocaleDateString('en-US', { weekday: 'long' });
  await expect(rowOf('In the morning')).toContainText(`Sending on ${day} at`);
  await rowOf('In the morning').click();
  expect(await pane().getByRole('button').allTextContents()).toEqual([
    ...['Send Now', 'Choose Another Time…', 'Edit', 'Delete…'],
  ]);
  await picture(window, 'outbox-later');

  await skip(planned - Date.now() - 2 * minute);
  await window.waitForTimeout(500);
  expect((await find('In the morning'))?.state).toBe('waiting');
  expect(await stored(app, 'In the morning')).toEqual([]);
  await skip(2 * minute);
  await received(app, 'In the morning');
  await skip(25 * hour);
  await window.waitForTimeout(500);
  expect(await stored(app, 'In the morning')).toHaveLength(1);
  expect(await notices()).toEqual([]);
});

test('another time is asked for in a dialog, in the window and in the Outbox', async () => {
  const page = await write('Some other day');
  await (await openMenu(page)).getByRole('menuitem', { name: 'Other…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Send Later' });
  await dialog.getByLabel('Day').fill('2020-01-01');
  await dialog.getByRole('button', { name: 'Send Later' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('That time has passed. Choose another one.');
  const year = new Date().getFullYear() + 1;
  await dialog.getByLabel('Day').fill(`${year}-02-03`);
  await dialog.getByLabel('Time').fill('09:30');
  await expect(dialog.getByRole('status')).toContainText(`on February 3, ${year} at 9:30`);
  await picture(page, 'send-later-dialog');
  const closed = page.waitForEvent('close');
  await dialog.getByRole('button', { name: 'Send Later' }).click();
  await closed;
  expect((await find('Some other day'))?.plannedAt).toBe(new Date(year, 1, 3, 9, 30).getTime());

  await chooseMenuItem(app, 'Go to Outbox');
  await rowOf('Some other day').click();
  await button('Choose Another Time…').click();
  const again = window.getByRole('dialog');
  await expect(again.getByLabel('Day')).toHaveValue(`${year}-02-03`);
  await again.getByLabel('Day').fill(`${year}-02-04`);
  await again.getByRole('button', { name: 'Change Time' }).click();
  await expect
    .poll(async () => (await find('Some other day'))?.nextAt)
    .toBe(new Date(year, 1, 4, 9, 30).getTime());
  await button('Send Now').click();
  await received(app, 'Some other day');
  expect(await messages()).toHaveLength(1);
});

test('a message for later can be edited and deleted, and nothing of it goes', async () => {
  await sendTomorrow(await write('To be edited'));
  await sendTomorrow(await write('To be deleted'));
  await chooseMenuItem(app, 'Go to Outbox');
  await rowOf('To be edited').click();
  const page = await writer(app, () => button('Edit').click());
  await expect(field(page, 'Subject')).toHaveValue('To be edited');
  await rowOf('To be deleted').click();
  await button('Delete…').click();
  await window
    .getByRole('alertdialog')
    .getByRole('button', { name: /^Delete/ })
    .click();
  await expect.poll(messages).toEqual([]);
  await skip(30 * hour);
  await window.waitForTimeout(500);
  expect(await stored(app, 'To be edited')).toEqual([]);
  expect(await stored(app, 'To be deleted')).toEqual([]);
});

test('what was missed while the app was closed goes at the next start, with one notice', async () => {
  for (const subject of ['Missed one', 'Missed two']) await sendTomorrow(await write(subject));
  await answerDialogs(app);
  const ended = new Promise((resolve) => app.process().once('exit', resolve));
  await quit(app);
  // Nobody is asked about messages for later.
  await ended;
  inOutbox(
    userData,
    `UPDATE messages SET next_at = next_at - ${48 * hour}, planned_at = planned_at - ${48 * hour}`,
  );
  app = await launchApp(userData);
  window = await app.firstWindow();
  await upToDate(window);
  for (const subject of ['Missed one', 'Missed two']) await received(app, subject);
  await expect.poll(notices).toEqual(['Sent later than planned | 2 messages']);

  // Said once, and sent once.
  await isIn('Missed one', 'confirmed');
  await isIn('Missed two', 'confirmed');
  await kill(app);
  app = await launchApp(userData);
  window = await app.firstWindow();
  await upToDate(window);
  await window.waitForTimeout(500);
  expect(await notices()).toEqual([]);
  expect(await stored(app, 'Missed one')).toHaveLength(1);
});

test('quitting names messages for later in one line, beside what has to wait', async () => {
  await sendTomorrow(await write('For later'));
  await engine(app, 'testFaults', {
    account: 'demo-gmail',
    faults: Array.from({ length: 9 }, () => [{ at: 'data', does: '451 4.3.0 Later' }] as const).map(
      (one) => [...one],
    ),
  });
  await engine(app, 'testSend', {
    message: outgoingMail('demo-gmail', { subject: 'Stuck' }),
    undoFor: 0,
  });
  await isIn('Stuck', 'retrying');
  await answerDialogs(app);
  await app.evaluate(() => {
    globalThis.testDialogs.answer = undefined;
  });
  await quit(app);
  await expect.poll(async () => (await said(app)).length).toBe(1);
  const [question] = await said(app);
  expect(question?.message).toContain('1 message');
  expect(question?.detail?.match(/For later/g)).toHaveLength(2);
  expect(question?.detail).toContain('For later: “For later”');
});

test('the engine is killed around the chosen time, and there is one delivery', async () => {
  test.setTimeout(180_000);
  const server = new OwnServer();
  await server.start('some words 1234');
  try {
    const account = await addOwnAccount(app, window, server.account, 'some words 1234');
    const taken = (subject: string) =>
      server.smtp.taken.filter(({ source }) => String(source).includes(`Subject: ${subject}\r\n`));
    /** How far the engine's clock is ahead. A new engine starts with the time of this computer. */
    let ahead = 0;
    const rounds = Array.from({ length: 8 }, (_, round) => round);
    for (const round of rounds) {
      const subject = `Round ${round}`;
      const message = outgoingMail(account, {
        subject,
        from: { name: 'Jo', address: server.address },
        to: [{ name: '', address: other }],
      });
      const id = await engine(app, 'testSend', { message, undoFor: hour });
      const at = Date.now() + 700;
      await engine(app, 'sendLater', { id, at: at + ahead });
      // From a little before it until a little after.
      await window.waitForTimeout(at - Date.now() - 40 + round * 12);
      await killEngine(app);
      ahead = 0;
      // An attempt that was broken off is made again after a minute. Where the message may have
      // arrived already, the user is asked instead.
      await expect
        .poll(
          async () => {
            if (taken(subject).length > 0) return 'taken';
            const state = (await find(subject))?.state;
            await skip(minute);
            ahead += minute;
            return state;
          },
          { timeout: 40_000 },
        )
        .toMatch(/^(?:taken|unclear)$/);
    }
    await skip(hour);
    await window.waitForTimeout(3_000);
    const all = rounds.map((round) => `Round ${round}`);
    for (const subject of all) {
      const isUnclear = (await find(subject))?.state === 'unclear';
      expect(taken(subject).length, subject).toBeLessThanOrEqual(1);
      expect(taken(subject).length === 1 || isUnclear, subject).toBe(true);
    }
    // Most of them are not broken off at that one step.
    expect(all.filter((subject) => taken(subject).length === 1).length).toBeGreaterThan(4);
  } finally {
    await server.stop();
  }
});
