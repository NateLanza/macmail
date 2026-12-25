/** From writing a message in its window until it arrives: undo, the Outbox, and who it is from. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BrowserWindow } from 'electron';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import type { SmtpFault } from '../../src/fakes/smtp.ts';
import { startZohoFake } from '../../src/fakes/zoho.ts';
import {
  addOwnAccount,
  askSettings,
  chooseMenuItem,
  cursorTo,
  type DemoAccount,
  deliver,
  engine,
  idOf,
  launchApp,
  openSettings,
  root,
} from './app.ts';
import { OwnServer } from './mailServer.ts';
import {
  address,
  field,
  kill,
  launchDemo,
  newMessage,
  other,
  paste,
  received,
  send,
  stored,
  text,
  toMainWindow,
  writer,
} from './writing.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

const launch = async (undoSending: number) => {
  ({ app, window } = await launchDemo(userData, { undoSending }));
};

test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-sending-'));
});
test.afterEach(async () => {
  // A message can still wait, and nobody could answer the question about it.
  await kill(app);
  // The other processes of the app end a moment after the first one.
  rmSync(userData, { recursive: true, force: true, maxRetries: 10 });
});

const writers = () => app.windows().filter((one) => one.url().includes('/writing.html'));
const skip = (milliseconds: number) => engine(app, 'testSkip', { milliseconds });
const inOutbox = async (subject: string) =>
  (await window.evaluate(() => macmail.outbox())).messages.find((one) => one.subject === subject);
const becomes = (subject: string, state: string) =>
  expect.poll(async () => (await inOutbox(subject))?.state, { timeout: 20_000 }).toBe(state);
const fail = (account: DemoAccount, ...faults: SmtpFault[][]) =>
  engine(app, 'testFaults', { account, faults });
const drafts = () => window.evaluate(() => macmail.drafts());

const dot =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** A window with a message that has a text. */
async function write(subject: string, to = 'kim@example.com'): Promise<Page> {
  const page = await newMessage(app, window);
  await address(page, subject, to);
  await text(page).click();
  await page.keyboard.type(`The words of ${subject}`);
  return page;
}

test('undo brings back the window with all that was in it, and only the changed message goes', async () => {
  await launch(20);
  await deliver(
    app,
    'demo-gmail',
    [
      `From: Sam <${other}>`,
      'Subject: The lake',
      'Message-ID: <lake@studio.example>',
      'Content-Type: text/html',
      '',
      '<style>p { color: red }</style><p>What Sam wrote</p>',
    ].join('\r\n'),
  );
  const id = await idOf(window, 'demo-gmail', 'The lake');
  const page = await writer(app, () =>
    window.evaluate((id) => macmail.answerMessage('reply', id), id),
  );
  await field(page, 'Subject').fill('My answer');
  await text(page).press(cursorTo.start);
  await page.keyboard.type('See the notes ');
  await paste(app, { html: `<img alt="dot" src="${dot}">` }, 'Paste with Formatting');
  await expect(text(page).getByAltText('dot')).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach…' }).click();
  const notes = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Some notes') };
  await (await chooser).setFiles(notes);
  await expect(page.getByRole('region', { name: 'Attachments' })).toContainText('notes.txt');
  await send(page);

  const notice = window.getByRole('status').filter({ hasText: 'Sending to' });
  await expect(notice).toContainText(/Sending to .*(20|1\d) s/);
  expect(await drafts()).toEqual([]);
  const back = await writer(app, () => notice.getByRole('button', { name: /^Undo/ }).click());
  await expect(field(back, 'Subject')).toHaveValue('My answer');
  await expect(back.getByRole('group', { name: 'To:' })).toContainText('Sam');
  await expect(text(back)).toContainText('See the notes');
  await expect(text(back).getByAltText('dot')).toBeVisible();
  await expect(text(back).getByText('What Sam wrote')).toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(back.getByRole('region', { name: 'Attachments' })).toContainText('notes.txt');
  expect(await inOutbox('My answer')).toBeUndefined();

  await text(back).press(cursorTo.start);
  await back.keyboard.type('Changed. ');
  await send(back);
  await skip(20_000);
  const message = await received(app, 'My answer');
  expect(message.text).toContain('Changed. See the notes');
  expect(message.html).toContain('What Sam wrote');
  expect(message.inReplyTo).toBe('<lake@studio.example>');
  expect(message.attachments.map(({ filename }) => filename)).toContain('notes.txt');
  expect(message.attachments).toHaveLength(2);
  await skip(60_000);
  await window.waitForTimeout(500);
  expect(await stored(app, 'My answer')).toHaveLength(1);
});

test('the time to undo is that of the settings, on the clock of the engine', async () => {
  await launch(20);
  // On another clock the time to undo would be over before it began.
  await skip(3_600_000);
  await send(await write('In its time', other));
  await window.waitForTimeout(1_500);
  expect((await inOutbox('In its time'))?.state).toBe('waiting');
  await skip(15_000);
  await window.waitForTimeout(500);
  expect(await stored(app, 'In its time')).toEqual([]);
  await skip(5_000);
  await received(app, 'In its time');
});

test('without a main window the message goes, and no window opens by itself', async () => {
  await launch(2);
  const page = await write('Alone', other);
  // Another window keeps the app alive on a system that is not a Mac.
  const opened = app.waitForEvent('window');
  await chooseMenuItem(app, 'Check This Mac…');
  await opened;
  const main = await app.browserWindow(window);
  await main.evaluate((window: BrowserWindow) => window.close());
  await expect.poll(() => app.windows().length).toBe(2);
  await send(page);
  await received(app, 'Alone');
  expect(app.windows().map((one) => new URL(one.url()).pathname)).toEqual(['/self-test.html']);
});

const refusal = { at: 'recipient', does: '550 5.1.1 No such person' } as const;
for (const { name, state, fault, undoSending = 0, left = 'Kim' } of [
  { name: 'waits', state: 'waiting', undoSending: 60 },
  { name: 'is tried again', state: 'retrying', fault: { at: 'data', does: '451 Later' } },
  { name: 'was refused', state: 'needs-attention', fault: refusal },
  {
    ...{ name: 'needs another password', state: 'needs-attention' },
    fault: { at: 'sign-in', does: '535 5.7.8 No' },
  },
  {
    ...{ name: 'was refused for one of two', state: 'needs-attention', left: 'Sam' },
    fault: { ...refusal, of: 'sam@example.com' },
  },
] as {
  name: string;
  state: string;
  fault?: SmtpFault;
  undoSending?: number;
  left?: string;
}[]) {
  test(`Edit opens the window of a message that ${name}`, async () => {
    await launch(undoSending);
    if (fault) await fail('demo-gmail', [fault]);
    await send(await write('To edit', 'Kim <kim@example.com>, Sam <sam@example.com>'));
    await becomes('To edit', state);
    await chooseMenuItem(app, 'Go to Outbox');
    const list = window.getByRole('listbox', { name: 'Outbox' });
    await list.getByRole('option').filter({ hasText: 'To edit' }).click();
    const edit = window
      .getByRole('main', { name: 'Message' })
      .getByRole('button', { name: 'Edit', exact: true });
    const page = await writer(app, () => edit.click());
    await expect(field(page, 'Subject')).toHaveValue('To edit');
    await expect(text(page)).toHaveText('The words of To edit');
    // Those who have the message do not get it again.
    const people = page.getByRole('group', { name: 'To:' }).locator('.recipient-name');
    await expect(people).toHaveText(left === 'Sam' ? ['Sam'] : ['Kim', 'Sam']);
    const unsent = async () =>
      (await engine(app, 'outbox', null)).filter(({ state }) => state !== 'given-up');
    await expect.poll(unsent).toEqual([]);
    await expect(window.getByRole('treeitem', { name: /^Outbox, \d/ })).toHaveCount(0);
  });
}

test('Undo Send and Go to Outbox work while another message is being written', async () => {
  await launch(30);
  await send(await write('Sent too early'));
  const page = await write('The next one');
  const enabled = () =>
    app.evaluate(({ Menu }) =>
      ['undo-send', 'outbox', 'new', 'archive', 'reply', 'inbox'].filter(
        (name) => Menu.getApplicationMenu()?.getMenuItemById(name)?.enabled,
      ),
    );
  await expect.poll(enabled).toEqual(['undo-send', 'outbox', 'new']);
  await chooseMenuItem(app, 'Go to Outbox');
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Outbox');
  await expect(window.getByRole('option').filter({ hasText: 'Sent too early' })).toBeVisible();
  await page.bringToFront();
  const back = await writer(app, () => chooseMenuItem(app, 'Undo Send'));
  await expect(field(back, 'Subject')).toHaveValue('Sent too early');
  await expect.poll(enabled).toEqual(['outbox', 'new']);
  await expect(text(page)).toHaveText('The words of The next one');
});

test('the test draft of the account check is never shown, also after a crash', async () => {
  await launch(0);
  const server = await startZohoFake({ now: Date.now });
  try {
    const at = (port: number) => ({ host: server.host, port, encryption: 'none' as const });
    const servers = { incoming: at(server.port), outgoing: at(server.smtp.port) };
    const names = { name: 'Work', senderName: '', address: server.user };
    const id = await addOwnAccount(
      app,
      window,
      { kind: 'zoho', ...names, ...servers },
      server.password,
    );
    // Everything that a window is told of drafts.
    await window.evaluate(`
      globalThis.heard = [];
      macmail.onMailEvent((event) => { if (event.type === 'draft') heard.push(event); });
    `);
    const database = new DatabaseSync(join(userData, 'mail', 'outbox.db'), { readOnly: true });
    const testDrafts = () =>
      database.prepare("SELECT id FROM drafts WHERE content LIKE '%MacMail test message%'").all()
        .length;
    // The server never gets the copy, so the check stays where it is.
    const rule = server.script.add({
      ...{ on: 'command', command: 'APPEND', mailbox: 'Drafts', drop: true },
    });
    void engine(app, 'checkAccount', { account: id }).catch(() => {});
    await expect.poll(testDrafts, { timeout: 60_000 }).toBe(1);
    await expect.poll(() => rule.hits).toBeGreaterThan(0);
    expect(await drafts()).toEqual([]);
    const heard = (await window.evaluate('heard')) as { draft: object | null }[];
    expect(heard.filter(({ draft }) => draft !== null)).toEqual([]);
    // As if the crash had come right after it was made.
    database.close();
    await kill(app);
    const writable = new DatabaseSync(join(userData, 'mail', 'outbox.db'));
    writable.exec("UPDATE drafts SET state = 'open'");
    writable.close();

    app = await launchApp(userData);
    window = await app.firstWindow();
    // Before the account runs, the draft is still there.
    expect(await drafts()).toEqual([]);
    await window.waitForTimeout(1_500);
    expect(writers()).toEqual([]);
    expect(await drafts()).toEqual([]);
  } finally {
    await server.stop();
  }
});

test.describe('with accounts of the user', () => {
  const password = 'an invented password';
  let named: OwnServer;
  let unnamed: Awaited<ReturnType<typeof startZohoFake>>;

  test.beforeEach(async () => {
    await launch(0);
    named = new OwnServer();
    await named.start(password);
    unnamed = await startZohoFake({ now: Date.now });
    await addOwnAccount(app, window, named.account, password);
    const { host, port, user, smtp } = unnamed;
    const at = (port: number) => ({ host, port, encryption: 'none' as const });
    const servers = { incoming: at(port), outgoing: at(smtp.port) };
    const account = { kind: 'zoho' as const, name: 'Side Business', senderName: '', address: user };
    await addOwnAccount(app, window, { ...account, ...servers }, unnamed.password);
  });
  test.afterEach(async () => {
    await Promise.all([named.stop(), unnamed.stop()]);
  });

  const accountOf = async (name: string) =>
    (await window.evaluate(() => macmail.accounts())).find((one) => one.name === name)?.id ?? '';
  const open = async (name: string) => {
    const id = await accountOf(name);
    return writer(app, () => window.evaluate((id) => macmail.newMessage(id), id));
  };
  const from = (source: string | Buffer) => /^From: (.*)$/im.exec(String(source))?.[1]?.trim();
  /** The From of the message as the server got it. */
  const sentFrom = async (server: { smtp: OwnServer['smtp'] }, subject: string) => {
    const find = () =>
      server.smtp.taken.find(({ source }) => String(source).includes(`Subject: ${subject}\r\n`));
    await expect.poll(() => find() !== undefined).toBe(true);
    const source = String(find()?.source);
    // The names that the user has given the accounts.
    expect(source).not.toMatch(/Work|Side Business/);
    return from(source);
  };

  test('From has the name of the user, and never that of the account', async () => {
    const withName = 'Jo Example <jo.example@example.com>';
    const withoutName = 'alex@studio.example';
    const page = await open('Work');
    await expect(page.getByRole('combobox', { name: 'From:' }).locator('option')).toHaveText([
      withName,
      withoutName,
    ]);
    await address(page, 'New with name', 'kim@example.com');
    await send(page);
    expect(await sentFrom(named, 'New with name')).toBe(withName);

    const other = await open('Side Business');
    await address(other, 'New without name', 'kim@example.com');
    await send(other);
    expect(await sentFrom(unnamed, 'New without name')).toBe(withoutName);

    for (const [name, server, wanted] of [
      ['Work', named, withName],
      ['Side Business', unnamed, withoutName],
    ] as const) {
      const account = await accountOf(name);
      const id = await window.evaluate(
        async (account) => (await macmail.page(account, 'INBOX', 0, 1)).messages[0]?.id ?? 0,
        account,
      );
      const reply = await writer(app, () =>
        window.evaluate((id) => macmail.answerMessage('reply', id), id),
      );
      await field(reply, 'Subject').fill(`Reply from ${wanted.length}`);
      await send(reply);
      expect(await sentFrom(server, `Reply from ${wanted.length}`)).toBe(wanted);
    }

    for (const [start, server, wanted] of [
      ['Work', unnamed, withoutName],
      ['Side Business', named, withName],
    ] as const) {
      const changed = await open(start);
      await address(changed, `Changed to ${wanted.length}`, 'kim@example.com');
      await changed.getByRole('combobox', { name: 'From:' }).selectOption({ label: wanted });
      await send(changed);
      expect(await sentFrom(server, `Changed to ${wanted.length}`)).toBe(wanted);
    }
  });

  test('a new name counts for a window that is open already', async () => {
    const page = await open('Side Business');
    await address(page, 'Named late', 'kim@example.com');
    const settings = await openSettings(app);
    const { id, own } = await settings.evaluate(async () => {
      const { macmail } = globalThis as unknown as {
        macmail: { settings(): Promise<{ accounts: { id: string; name: string; own: object }[] }> };
      };
      const { accounts } = await macmail.settings();
      return accounts.find(({ name }) => name === 'Side Business') as { id: string; own: object };
    });
    await askSettings(
      settings,
      (macmail, { id, own }) => {
        const { name, incoming, outgoing } = own as Parameters<typeof macmail.changeAccount>[1];
        const details = { name, incoming, outgoing, senderName: 'Alex Marlow' };
        return macmail.changeAccount(id, details, null);
      },
      { id, own },
    );
    const label = 'Alex Marlow <alex@studio.example>';
    await expect(
      page.getByRole('combobox', { name: 'From:' }).locator('option:checked'),
    ).toHaveText(label);
    await send(page);
    expect(await sentFrom(unnamed, 'Named late')).toBe(label);
  });

  test('when its account is removed, a window keeps the text and says so', async () => {
    const page = await open('Side Business');
    await address(page, 'Homeless', 'kim@example.com');
    await text(page).click();
    await page.keyboard.type('Still here');
    const id = await accountOf('Side Business');
    // An account is removed only when its server has all drafts.
    await expect
      .poll(async () => (await drafts()).find(({ subject }) => subject === 'Homeless')?.isCopied)
      .toBe(false);
    await skip(40_000);
    await expect
      .poll(async () => (await drafts()).map(({ isCopied }) => isCopied), { timeout: 20_000 })
      .toEqual([true]);
    const settings = await openSettings(app);
    await askSettings(settings, (macmail, id) => macmail.removeAccount(id), id);
    await expect(page.getByRole('alert')).toHaveText(
      'The account of this draft was removed. Until you choose another one in From, the text is only in this window.',
    );
    await expect(text(page)).toHaveText('Still here');
    const pictures = join(root, 'out', 'joined');
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: join(pictures, 'account-removed.png') });
    const select = page.getByRole('combobox', { name: 'From:' });
    await expect(select.locator('option:checked')).toHaveText('Choose an account');

    await select.selectOption({ label: 'Jo Example <jo.example@example.com>' });
    await expect(page.getByRole('alert')).toHaveText('');
    await expect
      .poll(async () => (await drafts()).map(({ subject }) => subject))
      .toEqual(['Homeless']);
    await send(page);
    expect(await sentFrom(named, 'Homeless')).toBe('Jo Example <jo.example@example.com>');
  });
});

test('pictures of a message that is sent while the next one is written', async () => {
  await launch(20);
  const pictures = join(root, 'out', 'joined');
  mkdirSync(pictures, { recursive: true });
  await send(await write('Photos of the lake', 'Kim Example <kim@example.com>'));
  const page = await write('Dinner on Sunday', 'Sam Example <sam@example.com>');
  await toMainWindow(app);
  for (const colorScheme of ['light', 'dark'] as const) {
    await window.emulateMedia({ colorScheme });
    await page.emulateMedia({ colorScheme });
    await expect(window.getByRole('button', { name: /^Undo sending/ })).toBeVisible();
    await window.screenshot({ path: join(pictures, `sending-${colorScheme}.png`) });
    await page.screenshot({ path: join(pictures, `writing-${colorScheme}.png`) });
  }
});
