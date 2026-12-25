import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { outgoingMail } from '../../src/engine/testing.ts';
import type { SmtpFault } from '../../src/fakes/smtp.ts';
import { outboxCallNames, type SettingsBridge } from '../../src/shared/bridge.ts';
import type { DemoServerMode, OutgoingMessage } from '../../src/shared/outbox.ts';
import {
  chooseMenuItem,
  type DemoAccount,
  engine,
  launchApp,
  openFolder,
  root,
  row,
  subjects,
  upToDate,
} from './app.ts';
import { OwnServer } from './mailServer.ts';

const minute = 60_000;

let userData: string;
let app: ElectronApplication;
let window: Page;

/** In the main process: what dialogs of the system said, and what they are answered with. */
interface Dialogs {
  said: { message: string; detail: string; buttons: string[] }[];
  /** The button to press at once. A dialog waits for `press` while there is none. */
  answer: number | undefined;
  press(button: number): void;
}
declare global {
  var testDialogs: Dialogs;
}

async function launch(...args: string[]): Promise<void> {
  app = await launchApp(userData, ...args);
  window = await app.firstWindow();
  // Nobody could press a button in a dialog of the system, and without that the app never ends.
  await app.evaluate(({ dialog }) => {
    const { promise, resolve } = Promise.withResolvers<number>();
    const dialogs: Dialogs = { said: [], answer: 0, press: resolve };
    globalThis.testDialogs = dialogs;
    const showMessageBox = async (options: Electron.MessageBoxOptions) => {
      const { message, detail = '', buttons = [] } = options;
      dialogs.said.push({ message, detail, buttons });
      return { response: dialogs.answer ?? (await promise), checkboxChecked: false };
    };
    Object.assign(dialog, { showMessageBox });
  });
}

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-outbox-'));
  await launch();
  await upToDate(window);
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

const person = (name: string) => ({ name, address: `${name.toLowerCase()}@example.com` });

/** Hands in a message as a window for writing does. */
const send = (subject: string, changes: Partial<OutgoingMessage> = {}, undoFor = 0) =>
  engine(app, 'testSend', {
    message: outgoingMail(changes.account ?? 'demo-gmail', { subject, ...changes }),
    undoFor,
  });

/** What goes wrong with the next connections of an account, one after the other. */
const fail = (account: DemoAccount, ...faults: SmtpFault[][]) =>
  engine(app, 'testFaults', { account, faults });

const skip = (milliseconds: number) => engine(app, 'testSkip', { milliseconds });

const historyOf = (id: number) => engine(app, 'sendingHistory', { id });
const stateOf = async (id: number) => (await historyOf(id))?.message.state ?? null;
const becomes = (id: number, state: string | null) =>
  expect.poll(() => stateOf(id), { timeout: 20_000 }).toBe(state);

/** Whom a demo account's server took a message for, once for each time that it took it. */
async function deliveries(subject: string, account: DemoAccount = 'demo-gmail') {
  const taken = await engine(app, 'testTaken', { account });
  return taken.filter(({ source }) => isAbout(source, subject)).map(({ to }) => to);
}
const isAbout = (source: string, subject: string) => source.includes(`Subject: ${subject}\r\n`);

/** The entry in the sidebar. Zoho has a folder with the same name, but without a number. */
const entry = () => window.getByRole('treeitem', { name: /^Outbox, \d/ });
const pane = () => window.getByRole('main', { name: 'Message' });
const rowOf = (subject: string) =>
  window.getByRole('listbox', { name: 'Outbox' }).getByRole('option').filter({ hasText: subject });
const button = (name: string) => pane().getByRole('button', { name, exact: true });
const buttons = () => pane().getByRole('button').allTextContents();
const history = () => pane().getByRole('list', { name: 'History' }).getByRole('listitem');
const status = (text: string | RegExp) => window.getByRole('status').filter({ hasText: text });
const answer = (name: string) =>
  window.getByRole('alertdialog').getByRole('button', { name, exact: true }).click();

async function openInOutbox(subject: string): Promise<void> {
  await chooseMenuItem(app, 'Go to Outbox');
  await rowOf(subject).click();
  await expect(pane().getByRole('heading', { name: subject })).toBeVisible();
}

const openedDrafts = () => app.evaluate(() => [...globalThis.testOpenedDrafts]);

/** The notifications of the system, each as its title and text. */
const notices = () =>
  app.evaluate(() => globalThis.testNotices.map(({ title, body }) => `${title} | ${body}`));

/** Resolves when there is a new one. */
async function killEngine(): Promise<void> {
  const processId = () =>
    app.evaluate(
      ({ app }) => app.getAppMetrics().find(({ name }) => name === 'MacMail engine')?.pid,
    );
  const before = await processId();
  if (before === undefined) throw new Error('The engine is not running');
  process.kill(before, 'SIGKILL');
  await expect.poll(async () => ![before, undefined].includes(await processId())).toBe(true);
}

const pictures = join(root, 'out', 'outbox');
async function picture(name: string): Promise<void> {
  mkdirSync(pictures, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await window.emulateMedia({ colorScheme });
    await window.screenshot({ path: join(pictures, `${name}-${colorScheme}.png`) });
  }
}

test.describe('what the server refuses', () => {
  test('for now: it is tried again, and Send Now does that at once', async () => {
    await expect(entry()).toHaveCount(0);
    await fail('demo-gmail', [{ at: 'data', does: '451 4.3.0 Come back later' }]);
    const id = await send('Later please');
    await becomes(id, 'retrying');
    await expect(entry()).toHaveAccessibleName('Outbox, 1');
    await entry().click();
    await expect(rowOf('Later please')).toContainText(
      /Trying again at \d+:\d+.*“451 4\.3\.0 Come back later”/,
    );
    await expect(pane()).toContainText('This message is not sent yet. MacMail tries again at');
    await expect(pane()).toContainText('The server said: “451 4.3.0 Come back later”');
    expect(await buttons()).toEqual(['Send Now', 'Edit', 'Delete…']);
    expect(await deliveries('Later please')).toEqual([]);

    await button('Send Now').click();
    await expect(pane()).toContainText('This message was sent.');
    await expect.poll(buttons).toEqual([]);
    expect(await deliveries('Later please')).toEqual([['kim@example.com']]);
    await expect(entry()).toHaveCount(0);
    await expect(rowOf('Later please')).toContainText('Sent');
  });

  test('for good: Edit makes a draft of it, and Delete asks first', async () => {
    const no = [{ at: 'recipient', does: '550 5.1.1 No such person' }] as const;
    await fail('demo-gmail', [...no], [...no]);
    const edited = await send('To be edited');
    const deleted = await send('To be deleted');
    for (const id of [edited, deleted]) await becomes(id, 'needs-attention');
    await expect(entry()).toHaveAccessibleName('Outbox, 2, needs your attention');

    await openInOutbox('To be edited');
    await expect(rowOf('To be edited')).toContainText('Needs your attention');
    await expect(pane()).toContainText('This message could not be sent.');
    await expect(pane().getByRole('list', { name: 'Recipients' })).toContainText(
      'Refused by the serverThe server said: “550 5.1.1 No such person”',
    );
    await button('Edit').click();
    await expect(rowOf('To be edited')).toHaveCount(0);
    expect(await openedDrafts()).toHaveLength(1);
    await expect(status('The message is a draft again.')).toBeVisible();
    expect(await deliveries('To be edited')).toEqual([]);

    await openInOutbox('To be deleted');
    await button('Delete…').click();
    await expect(window.getByRole('alertdialog')).toContainText('A copy goes to Trash.');
    await answer('Cancel');
    await expect(rowOf('To be deleted')).toBeVisible();
    // The key does the same.
    await window.getByRole('listbox', { name: 'Outbox' }).press('Delete');
    await answer('Delete');
    await expect(rowOf('To be deleted')).toHaveCount(0);
    await expect(entry()).toHaveCount(0);
    expect(await deliveries('To be deleted')).toEqual([]);
    await expect
      .poll(() => subjects(window, 'demo-gmail', '[Gmail]/Trash'), { timeout: 20_000 })
      .toContain('To be deleted');
    expect(await openedDrafts()).toHaveLength(1);
  });

  test('for some: only the others get it again', async () => {
    const no = [{ at: 'recipient', of: 'sam@example.com', does: '550 5.1.1 Not Sam' }] as const;
    await fail('demo-gmail', [...no]);
    const id = await send('For two', { to: [person('Kim'), person('Sam')] });
    await becomes(id, 'needs-attention');
    await openInOutbox('For two');
    await expect(pane()).toContainText('This message was sent to Kim, but not to Sam.');
    const people = pane().getByRole('list', { name: 'Recipients' }).getByRole('listitem');
    await expect(people).toHaveText([
      'KimTaken by the server',
      'SamRefused by the serverThe server said: “550 5.1.1 Not Sam”',
    ]);
    expect(await buttons()).toEqual(['Send to the Others Again', 'Edit', 'Delete…']);
    await button('Delete…').click();
    await expect(window.getByRole('alertdialog')).toContainText(
      'It was sent to Kim already. Sam will not get it.',
    );
    await answer('Cancel');
    await button('Send to the Others Again').click();
    await expect(pane()).toContainText('This message was sent.');
    expect(await deliveries('For two')).toEqual([['kim@example.com'], ['sam@example.com']]);

    // Deleting keeps what is known about those who have it.
    await fail('demo-gmail', [...no]);
    const given = await send('For one', { to: [person('Kim'), person('Sam')] });
    await becomes(given, 'needs-attention');
    await openInOutbox('For one');
    await button('Delete…').click();
    await answer('Delete');
    await expect(rowOf('For one')).toContainText('Not sent to Sam');
    await expect(pane()).toContainText('You decided not to send it to Sam.');
    expect(await buttons()).toEqual([]);
    expect(await deliveries('For one')).toEqual([['kim@example.com']]);
  });

  test('a refused sign-in: everything of the account waits for it', async () => {
    await fail('demo-zoho', [{ at: 'sign-in', does: '535 5.7.8 Wrong password' }]);
    const ids = [
      await send('First of two', { account: 'demo-zoho' }),
      await send('Second of two', { account: 'demo-zoho' }),
    ];
    for (const id of ids) await becomes(id, 'needs-attention');
    const other = await send('Of the other account');
    await becomes(other, 'confirmed');
    await openInOutbox('First of two');
    await expect(rowOf('First of two')).toContainText('the sign-in was refused');
    await expect(pane()).toContainText('the server refused the name or password of the account');
    await expect(pane()).toContainText('The server said: “535 5.7.8 Wrong password”');
    await button('Send Now').click();
    await becomes(ids[0] ?? 0, 'confirmed');
    expect(await deliveries('First of two', 'demo-zoho')).toHaveLength(1);
    await openInOutbox('Second of two');
    await button('Send Now').click();
    await becomes(ids[1] ?? 0, 'confirmed');
    expect(await deliveries('Second of two', 'demo-zoho')).toHaveLength(1);
  });
});

test('after 15 minutes of failures there is one notification, and the attempts go on', async () => {
  await chooseServers('Refuse Messages');
  await chooseServers('Offline');
  const id = await send('Still here');
  await becomes(id, 'retrying');
  await skip(14 * minute);
  await expect.poll(async () => (await historyOf(id))?.attempts.length).toBe(2);
  expect(await notices()).toEqual([]);
  await skip(2 * minute);
  const said = 'Not sent after 15 minutes | Kim Example: Still here';
  await expect.poll(notices).toEqual([said]);
  await skip(20 * minute);
  await expect.poll(async () => (await historyOf(id))?.attempts.length).toBeGreaterThan(3);
  expect(await stateOf(id)).toBe('retrying');
  expect(await notices()).toEqual([said]);
  await chooseServers('Working');
  await becomes(id, 'confirmed');
  expect(await deliveries('Still here')).toHaveLength(1);
});

const gone = { name: 'Pat Gone', address: 'pat@bounce.example' };

test('a report that came back marks its message, and no other', async () => {
  const other = await send('Same people', { to: [person('Kim')] });
  await becomes(other, 'confirmed');
  const id = await send('Tickets', { to: [person('Kim'), gone] });
  await expect(entry()).toHaveAccessibleName('Outbox, 1, needs your attention');
  await expect.poll(notices).toEqual(['A message was not delivered | Pat Gone: Tickets']);
  await becomes(id, 'confirmed');

  // In Sent, where looking at it is enough for the Outbox too.
  await openFolder(window, 'demo-gmail', 'Sent');
  await expect(row(window, 'Tickets')).toContainText('Not delivered to Pat Gone');
  await expect(window.getByText('Not delivered to')).toHaveCount(1);
  await row(window, 'Same people').click();
  await expect(pane().getByRole('heading', { name: 'Same people' })).toBeVisible();
  await expect(pane()).not.toContainText('Not delivered');
  await expect(entry()).toBeVisible();
  await row(window, 'Tickets').click();
  await expect(pane()).toContainText('Not delivered to Pat Gone');
  await picture('bounced-in-sent');
  await expect(entry()).toHaveCount(0);

  await openInOutbox('Tickets');
  await expect(rowOf('Tickets')).toContainText('Not delivered to Pat Gone');
  await expect(rowOf('Same people')).not.toContainText('Not delivered');
  await expect(history().last()).toContainText('not delivered to Pat Gone');
  await expect(pane().getByRole('list', { name: 'Recipients' })).toContainText('Not delivered');
  expect(await notices()).toHaveLength(1);
});

test('a click on a notification shows its message, also without a window', async () => {
  await send('Tickets', { to: [gone] });
  await fail('demo-gmail', [{ at: 'end', does: '554 5.7.1 No' }]);
  await send('Refused');
  await expect.poll(notices).toHaveLength(2);
  const click = (subject: string) =>
    app.evaluate((_, subject) => {
      globalThis.testNotices.find(({ body }) => body.endsWith(subject))?.emit('click');
    }, subject);
  await click('Tickets');
  await expect(pane().getByRole('heading', { name: 'Tickets' })).toBeVisible();
  // Another window keeps the app alive on a system that is not a Mac.
  await chooseMenuItem(app, 'Check This Mac…');
  await expect.poll(() => app.windows().length).toBe(2);
  await window.close();
  const opened = app.waitForEvent('window');
  await click('Refused');
  window = await opened;
  await expect(pane().getByRole('heading', { name: 'Refused' })).toBeVisible();
  expect((await notices()).sort()).toEqual([
    'A message could not be sent | Kim Example: Refused',
    'A message was not delivered | Pat Gone: Tickets',
  ]);
});

test('the history has every attempt, and the words of a server are only text', async () => {
  const hostile = '<img src=x onerror="document.title=1"><b>bold</b> \u202egnisrever';
  await fail(
    'demo-gmail',
    [{ at: 'greeting', does: 'drop' }],
    [{ at: 'data', does: `451 ${hostile}` }],
    [{ at: 'recipient', of: 'sam@example.com', does: '450 4.2.1 Sam is busy' }],
  );
  const id = await send('A long story', { to: [person('Kim'), person('Sam')] });
  for (const attempts of [1, 2, 3]) {
    await expect.poll(async () => (await historyOf(id))?.attempts.length).toBe(attempts);
    await becomes(id, 'retrying');
    if (attempts < 3) await engine(app, 'actOnSending', { id, action: 'send-now' });
  }
  await openInOutbox('A long story');
  await engine(app, 'actOnSending', { id, action: 'send-now' });
  await expect(history()).toHaveCount(6);
  const lines = await history().allTextContents();
  const texts = [
    /You pressed Send$/,
    /The server could not be reached/,
    /It stopped before the message itself.*<img src=x onerror="document\.title=1"><b>bold<\/b>/,
    /The server took the message for some.*sam@example\.com: not now.*450 4\.2\.1 Sam is busy/,
    /The server took the message.*sam@example\.com: address accepted.*250 2\.0\.0 OK/,
    /A copy is in Sent$/,
  ];
  for (const [index, text] of texts.entries()) expect(lines[index]).toMatch(text);
  // Each with its time.
  for (const line of lines) expect(line).toMatch(/^\w+ \d+, \d{4}, \d+:\d\d:\d\d/);
  await expect(pane().locator('img, b')).toHaveCount(0);
  await picture('history');

  // The same for the copy in Sent.
  await openFolder(window, 'demo-gmail', 'Sent');
  await row(window, 'A long story').click();
  await expect(pane().getByRole('heading', { name: 'A long story' })).toBeVisible();
  await chooseMenuItem(app, 'Sending History');
  const dialog = window.getByRole('dialog', { name: 'Sending History' });
  await expect(dialog.getByRole('listitem')).toHaveCount(6);
  await expect(dialog.locator('img, b')).toHaveCount(0);
  await picture('history-in-sent');
  await dialog.getByRole('button', { name: 'Close' }).click();
  // Nothing is known about mail that another program sent.
  const enabled = () =>
    app.evaluate(
      ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('sending-history')?.enabled,
    );
  await expect.poll(enabled).toBe(true);
  await window.getByRole('listbox', { name: 'Messages' }).getByRole('option').last().click();
  await expect.poll(enabled).toBe(false);
});

const undoButton = (name: string) =>
  window.getByRole('button', { name: `Undo sending to ${name}`, exact: true });

test.describe('undo of sending', () => {
  test('in time, for one of two, and with a window that was opened later', async () => {
    const [kim, sam] = [person('Kim'), person('Sam')];
    await send('To Kim', { to: [kim] }, 20_000);
    await send('To Sam', { to: [sam] }, 20_000);
    await expect(window.locator('.countdown').first()).toHaveText(/^(20|1\d) s$/);
    await picture('undo');
    await undoButton('Kim').click();
    await expect(status('Not sent. The message is a draft again.')).toBeVisible();
    await expect(undoButton('Kim')).toHaveCount(0);
    expect(await openedDrafts()).toHaveLength(1);

    await chooseMenuItem(app, 'Check This Mac…');
    await expect.poll(() => app.windows().length).toBe(2);
    await window.close();
    const opened = app.waitForEvent('window');
    await app.evaluate(({ app }) => app.emit('second-instance'));
    window = await opened;
    await expect(undoButton('Sam')).toBeVisible();
    // The engine that is started anew knows it too.
    await killEngine();
    await expect(undoButton('Sam')).toBeVisible();
    await chooseMenuItem(app, 'Undo Send');
    await expect(undoButton('Sam')).toHaveCount(0);
    expect(await openedDrafts()).toHaveLength(2);
    await expect(entry()).toHaveCount(0);
    expect(await deliveries('To Kim')).toEqual([]);
    expect(await deliveries('To Sam')).toEqual([]);
  });

  test('the countdown ends at zero, and then the window says that it was sent', async () => {
    // What the notice says, as often as it changes.
    await window.evaluate(`
      globalThis.said = [];
      new MutationObserver(() => {
        const text = document.querySelector('.sending-notices')?.textContent ?? '';
        if (text !== said.at(-1)) said.push(text);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    `);
    const id = await send('Counted down', { to: [person('Kim')] }, 3_000);
    await becomes(id, 'confirmed');
    await expect(status('Sent to Kim')).toBeVisible();
    await expect(status('Sent to Kim')).toHaveCount(0, { timeout: 10_000 });
    const said = (await window.evaluate('said')) as string[];
    const seconds = said.flatMap((text) => /to Kim(-?\d+) s/.exec(text)?.[1] ?? []).map(Number);
    expect(seconds.slice(-3)).toEqual(expect.arrayContaining([1]));
    expect(seconds).toEqual(seconds.toSorted((a, b) => b - a));
    expect(Math.min(...seconds)).toBeGreaterThanOrEqual(0);
    expect(said.at(-1)).toBe('');
    // A screen reader hears the words and not the numbers.
    expect(await deliveries('Counted down')).toHaveLength(1);
  });

  test('at the last moment either undo or sending wins, and the user is told which', async () => {
    let undone = 0;
    let late = 0;
    for (let round = 0; round < 30; round += 1) {
      const subject = `Round ${round}`;
      const before = (await openedDrafts()).length;
      const id = await send(subject, { to: [person('Kim')] }, 1_500);
      const nextAt = (await historyOf(id))?.message.nextAt ?? 0;
      await undoButton('Kim').waitFor();
      // From 12 milliseconds before the time to 7 after it.
      const pressAt = nextAt - 12 + (round % 20);
      const isPressed = await window.evaluate(`(async () => {
        while (Date.now() < ${pressAt}) await new Promise((resolve) => setTimeout(resolve, 0));
        const button = document.querySelector('.sending-notices button');
        button?.click();
        return button !== null;
      })()`);
      await expect
        .poll(async () => ['confirmed', null].includes(await stateOf(id)), { timeout: 20_000 })
        .toBe(true);
      const taken = (await deliveries(subject)).length;
      const drafts = (await openedDrafts()).length - before;
      expect([round, taken + drafts]).toEqual([round, 1]);
      if (drafts === 1) {
        undone += 1;
        await expect(status('Not sent. The message is a draft again.')).toBeVisible();
      } else if (isPressed) {
        late += 1;
        await expect(status('It was too late to take the message back.')).toBeVisible();
      }
    }
    // Otherwise the moment was missed, and this shows nothing.
    expect(undone).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(0);
  });
});

/** The items of the submenu, with a sign for the one that is on. */
const serverChoices = () =>
  app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu()?.getMenuItemById('demo-mode');
    return (menu?.submenu?.items ?? []).map(({ label, checked }) =>
      checked ? `✓${label}` : label,
    );
  });

async function chooseServers(label: string): Promise<void> {
  await app.evaluate(({ Menu }, label) => {
    const menu = Menu.getApplicationMenu()?.getMenuItemById('demo-mode');
    menu?.submenu?.items.find((one) => one.label === label)?.click();
  }, label);
  await expect.poll(serverChoices).toContain(`✓${label}`);
  const mode = async () => (await window.evaluate(() => macmail.outbox())).demoServers;
  const modes: Record<string, DemoServerMode> = {
    Working: 'working',
    Offline: 'offline',
    'Refuse Messages': 'refuse',
    'No Answer': 'no-answer',
    'Drop the Connection After a Message': 'drop',
  };
  await expect.poll(mode).toBe(modes[label]);
}

test('each demo switch does what it says, and holds when the engine is started anew', async () => {
  test.setTimeout(240_000);
  const banner = window.getByText('Demo servers:');
  expect(await serverChoices()).toEqual([
    '✓Working',
    'Offline',
    'Refuse Messages',
    'No Answer',
    'Drop the Connection After a Message',
  ]);
  await expect(banner).toHaveCount(0);

  await chooseServers('Refuse Messages');
  await expect(banner).toContainText('Refuse Messages');
  await killEngine();
  for (const account of ['demo-gmail', 'demo-zoho']) {
    const id = await send(`Refused ${account}`, { account });
    await becomes(id, 'needs-attention');
    await engine(app, 'actOnSending', { id, action: 'edit' });
  }
  expect(await serverChoices()).toContain('✓Refuse Messages');
  await expect(banner).toContainText('Refuse Messages');

  await chooseServers('Offline');
  await killEngine();
  const offline = await send('While offline');
  await becomes(offline, 'retrying');
  await expect(window.getByText('Offline', { exact: true })).toHaveCount(2, { timeout: 15_000 });
  await expect(banner).toContainText('Offline');
  await picture('demo-offline');
  await chooseServers('Working');
  await becomes(offline, 'confirmed');
  await expect(banner).toHaveCount(0);

  await chooseServers('No Answer');
  await killEngine();
  const silent = await send('Into the silence', { account: 'demo-zoho' });
  await becomes(silent, 'sending');
  await skip(61_000);
  await becomes(silent, 'retrying');
  expect((await historyOf(silent))?.message.reason).toBe('The server did not answer in time.');
  await chooseServers('Working');
  await becomes(silent, 'confirmed');

  await chooseServers('Drop the Connection After a Message');
  await killEngine();
  for (const account of ['demo-gmail', 'demo-zoho'] as const) {
    const id = await send(`Dropped ${account}`, { account });
    // The copy in Sent shows that it arrived, so it is not sent twice.
    await becomes(id, 'confirmed');
    const { attempts = [] } = (await historyOf(id)) ?? {};
    expect(attempts.map(({ words }) => words)).toEqual(['The connection to the server was lost.']);
    expect(await deliveries(`Dropped ${account}`, account)).toHaveLength(1);
  }

  await chooseMenuItem(app, 'Reset Demo Mail');
  await expect.poll(serverChoices).toContain('✓Working');
  await expect(banner).toHaveCount(0);
  await expect.poll(() => window.evaluate(() => macmail.outbox())).toMatchObject({ messages: [] });
});

test('resetting the demo with a message on its way leaves nothing of it', async () => {
  await fail('demo-gmail', [{ at: 'end', does: 'wait' }]);
  const id = await send('On its way');
  await becomes(id, 'sending');
  await send('Waiting', {}, 50_000);
  await openInOutbox('On its way');
  await chooseMenuItem(app, 'Reset Demo Mail');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Inbox');
  await upToDate(window);
  await expect(entry()).toHaveCount(0);
  await expect(window.locator('.sending-notices')).toHaveText('');
  expect(await engine(app, 'outbox', null)).toEqual([]);
  expect(await subjects(window, 'demo-gmail', '[Gmail]/Sent Mail')).not.toContain('On its way');
  // The new servers take mail.
  await becomes(await send('After that'), 'confirmed');
});

test.describe('with an account of the user', () => {
  const password = 'an invented password';
  let server: OwnServer;
  let account: string;

  test.beforeEach(async () => {
    server = new OwnServer();
    await server.start(password);
    const opened = app.waitForEvent('window');
    await chooseMenuItem(app, 'Settings…');
    const settings = await opened;
    const { address, port, smtpPort } = server;
    const at = (port: number) => ({ host: '127.0.0.1', port, encryption: 'none' as const });
    const details = { name: 'Work', incoming: at(port), outgoing: at(smtpPort) };
    await settings.evaluate(
      async ([account, password]) => {
        const { macmail } = globalThis as unknown as { macmail: SettingsBridge };
        const problems = await macmail.addAccount({ kind: 'other', ...account }, password);
        if (problems.length > 0) throw new Error('The account was not added');
      },
      [{ address, ...details }, password] as const,
    );
    await settings.close();
    await expect
      .poll(async () => {
        const [first] = await window.evaluate(() => macmail.accounts());
        account = first?.id ?? '';
        return first && [first.name, first.status.state];
      })
      .toEqual(['Work', 'up-to-date']);
  });
  test.afterEach(async () => {
    // Otherwise a server that says nothing would hold up the end of the app.
    server.smtp.goOn();
    await app.close();
    await server.stop();
  });

  const taken = (subject: string) =>
    server.smtp.taken.filter(({ source }) => isAbout(String(source), subject)).length;

  /** Quits as the user does. Resolves when the app has begun to. */
  const quit = () => app.evaluate(({ app }) => setImmediate(() => app.quit()));
  const said = () => app.evaluate(() => globalThis.testDialogs.said);
  const press = (button: number) =>
    app.evaluate((_, button) => globalThis.testDialogs.press(button), button);
  const answerLater = () =>
    app.evaluate(() => {
      globalThis.testDialogs.answer = undefined;
    });
  const finishing = () => status('Finishing sending…');

  /** One message that is being sent and one that waits for its time to undo. */
  async function sendTwo(
    fault: SmtpFault = { at: 'end', does: 'wait', accepts: true },
    undoFor = 60_000,
  ) {
    server.smtp.failNext(fault);
    const first = await send('Being sent', { account });
    await becomes(first, 'sending');
    if (fault.at === 'end') {
      const reached = async () => (await historyOf(first))?.attempts.at(-1)?.reached;
      await expect.poll(reached).toBe('handed-over');
    }
    const second = await send('Waiting', { account, to: [person('Robin')] }, undoFor);
    return { first, second };
  }

  test('quitting finishes what is being sent and names what waits, and nothing is lost', async () => {
    const { first, second } = await sendTwo(undefined, 25_000);
    const nextAt = (await historyOf(second))?.message.nextAt;
    await answerLater();
    await quit();
    await expect(finishing()).toBeVisible();
    await picture('finishing');
    expect(await said()).toEqual([]);
    server.smtp.goOn();
    await expect.poll(said).toEqual([
      {
        message: '1 message is not sent yet',
        detail: 'Robin: Waiting\n\nIt is sent when MacMail is opened again.',
        buttons: ['Quit', 'Keep MacMail Open'],
      },
    ]);
    // Nothing takes a picture of a dialog of the system.
    const [question] = await said();
    const text = [question?.message, question?.detail, question?.buttons.join(' | ')].join('\n\n');
    writeFileSync(join(pictures, 'quit-dialog.txt'), `${text}\n`);
    expect(taken('Being sent')).toBe(1);
    expect((await historyOf(second))?.message.nextAt).toBe(nextAt);
    const closed = app.waitForEvent('close');
    await press(0);
    await closed;
    expect(taken('Waiting')).toBe(0);

    await launch();
    expect(await stateOf(first)).toMatch(/accepted|confirmed/);
    await expect.poll(() => taken('Waiting'), { timeout: 40_000 }).toBe(1);
    expect(taken('Being sent')).toBe(1);
  });

  test('Keep MacMail Open goes on with sending', async () => {
    const { second } = await sendTwo(undefined, 6_000);
    server.smtp.goOn();
    await app.evaluate(() => {
      globalThis.testDialogs.answer = undefined;
    });
    await quit();
    await expect.poll(said).toHaveLength(1);
    // Its time comes while the question is open, and still nothing is sent.
    await expect
      .poll(async () => ((await historyOf(second))?.message.nextAt ?? 0) < Date.now(), {
        timeout: 10_000,
      })
      .toBe(true);
    await window.waitForTimeout(500);
    expect(taken('Waiting')).toBe(0);
    await press(1);
    await expect.poll(() => taken('Waiting')).toBe(1);
    await expect(entry()).toHaveCount(0);
    await expect(finishing()).toHaveCount(0);
  });

  test('with everything sent, the app quits without a question', async () => {
    const id = await send('On its way', { account });
    await becomes(id, 'accepted');
    await answerLater();
    const closed = app.waitForEvent('close');
    await quit();
    await closed;
    expect(taken('On its way')).toBe(1);
  });

  test('the waiting for a message can be skipped', async () => {
    const { first } = await sendTwo();
    await answerLater();
    await quit();
    await finishing().getByRole('button', { name: 'Skip' }).click();
    await expect.poll(said).toHaveLength(1);
    const [question] = await said();
    expect(question?.message).toBe('2 messages are not sent yet');
    expect(question?.detail).toContain('Kim Example: Being sent\nRobin: Waiting\n');
    const closed = app.waitForEvent('close');
    await press(0);
    await closed;
    await launch();
    // The server never said yes, and nobody claims that it did.
    expect(await stateOf(first)).toBe('unclear');
    expect(taken('Being sent')).toBe(1);
  });

  test('a server that does not answer holds the app up for half a minute at most', async () => {
    await sendTwo({ at: 'greeting', does: 'silence' });
    await answerLater();
    const start = Date.now();
    await quit();
    await expect.poll(said, { timeout: 40_000 }).toHaveLength(1);
    expect(Date.now() - start).toBeGreaterThan(25_000);
    const closed = app.waitForEvent('close');
    await press(0);
    await closed;
    expect(Date.now() - start).toBeLessThan(45_000);
  });

  test('when the Mac shuts down, nobody is asked and it takes only seconds', async () => {
    const { first } = await sendTwo({ at: 'greeting', does: 'silence' });
    await answerLater();
    const start = Date.now();
    const closed = app.waitForEvent('close');
    await app.evaluate(({ powerMonitor }) => {
      const event = { preventDefault: () => {} };
      setImmediate(() => powerMonitor.emit('shutdown', event));
    });
    await closed;
    expect(Date.now() - start).toBeLessThan(13_000);
    await launch();
    expect((await historyOf(first))?.attempts[0]?.result).toBe('failed');
    await expect.poll(() => taken('Being sent'), { timeout: 20_000 }).toBe(1);
  });

  test('an engine that is killed during quitting loses nothing', async () => {
    const { first, second } = await sendTwo();
    await answerLater();
    await quit();
    await expect(finishing()).toBeVisible();
    await killEngine();
    await expect.poll(said, { timeout: 20_000 }).toHaveLength(1);
    expect((await said())[0]?.detail).toContain('Robin: Waiting');
    const closed = app.waitForEvent('close');
    await press(0);
    await closed;
    await launch();
    expect(await stateOf(first)).toBe('unclear');
    expect(await stateOf(second)).toBe('waiting');
    expect(taken('Being sent')).toBe(1);
  });

  test('an account is not removed while something of it is only here', async () => {
    const opened = app.waitForEvent('window');
    await chooseMenuItem(app, 'Settings…');
    const settings = await opened;
    const remove = async () => {
      await settings.getByRole('button', { name: 'Remove…' }).click();
      await settings.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    };
    const alert = settings.getByRole('alert').filter({ hasText: /./ });
    const id = await send('Half written', { account }, 60_000);
    await remove();
    await expect(alert).toContainText('the Outbox still has 1 message of it');
    await settings.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
    await chooseMenuItem(app, 'Undo Send');
    await becomes(id, null);
    await remove();
    await expect(alert).toContainText('1 draft of it is only on this Mac so far');
    await settings.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
    // An open draft is copied after half a minute.
    await skip(minute);
    await expect
      .poll(() => window.evaluate((id) => macmail.page(id, 'Drafts', 0, 1), account), {
        timeout: 20_000,
      })
      .toMatchObject({ messages: [{ subject: 'Half written' }] });
    await remove();
    await expect.poll(() => window.evaluate(() => macmail.accounts())).toEqual([]);
  });

  test('going to the demo finishes what is being sent, and says what waits', async () => {
    await sendTwo();
    const opened = app.waitForEvent('window');
    await chooseMenuItem(app, 'Settings…');
    const settings = await opened;
    const showDemo = (showsDemo: boolean) =>
      settings.evaluate(async (showsDemo) => {
        const { macmail } = globalThis as unknown as { macmail: SettingsBridge };
        await macmail.changeSettings({ showsDemo });
      }, showsDemo);
    const changed = showDemo(true);
    await expect(finishing()).toBeVisible();
    server.smtp.goOn();
    await changed;
    await upToDate(window);
    expect(taken('Being sent')).toBe(1);
    expect(await said()).toEqual([
      {
        message: '1 message is not sent yet',
        detail: 'Robin: Waiting\n\nIt is sent when you show your own accounts again.',
        buttons: [],
      },
    ]);
    await expect(entry()).toHaveCount(0);
    expect(await serverChoices()).toContain('✓Working');
    await showDemo(false);
    await expect(entry()).toHaveAccessibleName('Outbox, 1');
    expect(taken('Being sent')).toBe(1);
  });

  for (const { choice, isThere, count } of [
    { choice: 'Send Again', isThere: false, count: 1 },
    { choice: 'Send Again', isThere: true, count: 2 },
    { choice: 'Mark as Sent', isThere: false, count: 0 },
    { choice: 'Mark as Sent', isThere: true, count: 1 },
  ] as const) {
    test(`an unclear message that ${isThere ? 'arrived' : 'got lost'}: ${choice}`, async () => {
      server.smtp.failNext({ at: 'end', does: 'drop', accepts: isThere });
      const id = await send('Did it arrive', { account });
      await becomes(id, 'unclear');
      await openInOutbox('Did it arrive');
      await expect(pane()).toContainText('MacMail is looking in Sent whether it was sent.');
      expect(await buttons()).toEqual([]);
      await skip(6 * minute);
      await expect(entry()).toHaveAccessibleName('Outbox, 1, needs your attention', {
        timeout: 30_000,
      });
      expect(await notices()).toEqual(['Did this message arrive? | Kim Example: Did it arrive']);
      await expect(pane()).toContainText('please say what to do');
      expect(await buttons()).toEqual(['Send Again', 'Mark as Sent', 'Delete…']);
      await expect(pane()).toContainText('If it did arrive, everybody gets it twice.');
      await expect(pane()).toContainText('If it did not arrive, nobody gets it.');
      await button(choice).click();
      await expect(entry()).toHaveCount(0);
      await expect(pane()).toContainText('This message was sent.');
      expect(taken('Did it arrive')).toBe(count);
      await skip(10 * minute);
      await window.waitForTimeout(500);
      expect(taken('Did it arrive')).toBe(count);
    });
  }
});

test('only the main window can make these calls, and only with arguments that fit', async () => {
  const wrong: Record<(typeof outboxCallNames)[number], unknown[][]> = {
    outbox: [['more']],
    sendingHistory: [[], ['1'], [0], [1, 2]],
    actOnSending: [[1], [1, 'burn'], ['1', 'edit'], [1, 'edit', 'more']],
    skipFinishing: [[1]],
  };
  const fitting = { sendingHistory: [1], actOnSending: [1, 'look'] } as Record<string, unknown[]>;
  /** The answer that a page gets that can ask for anything. */
  const ask = (page: string, name: string, values: unknown[]) =>
    app.evaluate(
      async ({ BrowserWindow, ipcMain }, [page, name, values]) => {
        const { _invokeHandlers: handlers } = ipcMain as unknown as {
          _invokeHandlers: Map<string, (...all: unknown[]) => Promise<Answer>>;
        };
        type Answer = { ok: boolean; failure?: { code: string } };
        const sender = BrowserWindow.getAllWindows()[0]?.webContents;
        const senderFrame = { url: `app://macmail/${page}`, parent: null };
        const answer = await handlers.get(`call:${name}`)?.({ sender, senderFrame }, ...values);
        return answer?.ok ? 'answered' : answer?.failure?.code;
      },
      [page, name, values] as const,
    );
  for (const name of outboxCallNames) {
    const values = fitting[name] ?? [];
    expect([name, await ask('index.html', name, values)]).toEqual([name, 'answered']);
    for (const page of ['settings.html', 'self-test.html']) {
      expect([name, await ask(page, name, values)]).toEqual([name, 'not-allowed']);
    }
    for (const values of wrong[name]) {
      expect([name, await ask('index.html', name, values)]).toEqual([name, 'wrong-arguments']);
    }
  }
});

test('the Outbox works by keyboard, and shows every state', async () => {
  await fail('demo-zoho', [{ at: 'end', does: 'drop' }]);
  const unclear = await send('The garden plan', { account: 'demo-zoho', to: [person('Robin')] });
  await becomes(unclear, 'unclear');
  await skip(6 * minute);
  await expect
    .poll(async () => (await historyOf(unclear))?.message.needsAnswer, { timeout: 30_000 })
    .toBe(true);
  await send('Tickets for Friday', { to: [person('Kim'), gone] });
  await becomes(await send('Photos of the lake'), 'confirmed');
  await fail('demo-gmail', [{ at: 'recipient', of: 'sam@example.com', does: '550 5.1.1 No Sam' }]);
  const mixed = await send('Dinner on Sunday', { to: [person('Kim'), person('Sam')] });
  await becomes(mixed, 'needs-attention');
  await fail('demo-gmail', [{ at: 'data', does: '451 4.3.0 Mailbox busy, try again later' }]);
  const all = ['Kim', 'Sam', 'Robin', 'Jo', 'Lee'].map(person);
  await becomes(await send('Minutes of the meeting', { to: all }), 'retrying');
  await fail('demo-zoho', [{ at: 'sign-in', does: '535 5.7.8 Password not accepted' }]);
  await becomes(await send('Invoice 1042', { account: 'demo-zoho' }), 'needs-attention');
  await send('See you tomorrow', {}, 50_000);
  await expect(entry()).toHaveAccessibleName('Outbox, 6, needs your attention');

  // Up from the first folder of the first account.
  const tree = window.getByRole('tree', { name: 'Folders' });
  await openFolder(window, 'demo-gmail', 'Inbox');
  await tree.focus();
  await window.keyboard.press('ArrowUp');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Outbox');
  await expect(entry()).toHaveAttribute('aria-selected', 'true');
  const list = window.getByRole('listbox', { name: 'Outbox' });
  await expect(list.getByRole('option', { selected: true })).toContainText('Invoice 1042');
  await list.focus();
  await window.keyboard.press('ArrowDown');
  await expect(pane().getByRole('heading', { name: 'Minutes of the meeting' })).toBeVisible();
  await expect(window.locator('.sending-notices')).toHaveText('', { timeout: 15_000 });
  await picture('every-state');
  for (const [subject, name] of [
    ['The garden plan', 'unclear'],
    ['Dinner on Sunday', 'mixed'],
    ['Invoice 1042', 'sign-in-refused'],
    ['Tickets for Friday', 'bounced'],
    ['See you tomorrow', 'waiting'],
  ] as const) {
    await rowOf(subject).click();
    await expect(pane().getByRole('heading', { name: subject })).toBeVisible();
    await picture(name);
  }
  // Nothing of the list behind it can be changed from here.
  const inbox = await subjects(window, 'demo-gmail', 'INBOX');
  await chooseMenuItem(app, 'Select All');
  await chooseMenuItem(app, 'Delete');
  await answer('Cancel');
  await tree.focus();
  await window.keyboard.press('ArrowDown');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Inbox');
  expect(await subjects(window, 'demo-gmail', 'INBOX')).toEqual(inbox);
  await expect(window.getByRole('option', { selected: true })).toHaveCount(0);
});
