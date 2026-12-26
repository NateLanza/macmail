import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { OwnAccounts } from '../../src/engine/ownAccounts.ts';
import { outgoingMail, rawMail } from '../../src/engine/testing.ts';
import { type SettingsBridge, settingsCallNames } from '../../src/shared/bridge.ts';
import { defaultPasting } from '../../src/shared/pasting.ts';
import { chooseMenuItem, launchApp, messagesIn, root, setServer, upToDate } from './app.ts';
import { OwnServer } from './mailServer.ts';

/** Has signs that look different in every form in which it could be written down. */
const password = 'Käse+Brot/7 & Söhne?';

let userData: string;
let app: ElectronApplication;
let window: Page;
let settings: Page;
let server: OwnServer;

async function launch(...args: string[]): Promise<void> {
  app = await launchApp(userData, ...args);
  window = await app.firstWindow();
}

async function openSettings(section?: string): Promise<void> {
  const opened = app.waitForEvent('window');
  await chooseMenuItem(app, 'Settings…');
  settings = await opened;
  if (section) await goTo(section);
}

const goTo = (section: string) => settings.getByRole('tab', { name: section }).click();

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-settings-'));
  server = new OwnServer();
  await launch();
});
test.afterEach(async () => {
  await app.close();
  await server.stop();
  rmSync(userData, { recursive: true, force: true });
});

const button = (name: string) => settings.getByRole('button', { name, exact: true });
const alert = () => settings.getByRole('alert').filter({ hasText: /./ });

/** What the settings window can ask for. */
const ask = <T>(work: (macmail: SettingsBridge) => Promise<T>): Promise<T> =>
  settings.evaluate(`(${work})(macmail)`) as Promise<T>;

const file = () => join(userData, 'settings.json');
const saved = () => JSON.parse(readFileSync(file(), 'utf8'));
/** For polling: there is no file until something has been saved. */
const savedSettings = () => (existsSync(file()) ? saved().settings : undefined);

interface Form {
  address?: string;
  password?: string;
  name?: string;
  host?: string;
  encryption?: string;
  port?: number;
  smtpPort?: number;
}

/** Fills in the form for an account on the test's own server, and presses the button. */
async function addAccount(changes: Form = {}): Promise<void> {
  const isOpen = await settings.getByRole('heading', { name: 'Add Account' }).isVisible();
  if (!isOpen) await button('Add Account…').click();
  const { address, port, smtpPort } = server;
  const form = {
    ...{ address, port, smtpPort, password, name: 'Work', host: '127.0.0.1', encryption: 'none' },
    ...changes,
  };
  await settings.getByRole('radio', { name: 'Other' }).check();
  await settings.getByLabel('Address').fill(form.address);
  await settings.getByLabel('Password').fill(form.password);
  await settings.getByLabel('Name', { exact: true }).fill(form.name);
  for (const [name, port] of [
    ['Server for Reading', form.port],
    ['Server for Sending', form.smtpPort],
  ] as const) {
    const group = settings.getByRole('group', { name });
    await group.getByLabel('Host').fill(form.host);
    await group.getByLabel('Port').fill(String(port));
    await group.getByLabel('Encryption').selectOption(form.encryption);
  }
  await button('Add Account').click();
}

const ownList = () => settings.getByRole('listitem', { name: 'Work' });
const ownGroup = () => window.getByRole('group', { name: 'Work', exact: true });

async function addOwnAccount(): Promise<void> {
  await addAccount();
  await expect(ownList()).toContainText('Up to date', { timeout: 20_000 });
}

/** Every way in which a password could stand in a file or a text. */
function forms(secret: string): Buffer[] {
  const utf16 = Buffer.from(secret, 'utf16le');
  const plain = [Buffer.from(secret), Buffer.from(secret, 'latin1'), utf16];
  plain.push(Buffer.from(utf16).swap16());
  // In base64, a text looks different after one or two other bytes.
  const encoded = plain.flatMap((bytes) =>
    [0, 1, 2].map((before) => {
      const text = Buffer.concat([Buffer.alloc(before), bytes]).toString('base64');
      return Buffer.from(text.slice(before === 0 ? 0 : 4, -4));
    }),
  );
  const url = encodeURIComponent(secret);
  const urls = [url, url.replaceAll('%20', '+'), encodeURI(secret), escape(secret)];
  return [...plain, ...encoded, ...urls.map((text) => Buffer.from(text))];
}

const leaks = (content: Buffer) => forms(password).filter((form) => content.includes(form));

test('the password of an account is nowhere but encrypted, and works after a restart', async () => {
  await server.start(password);
  let output = '';
  const { stdout, stderr } = app.process();
  for (const stream of [stdout, stderr]) {
    stream?.on('data', (part: Buffer) => {
      output += part;
    });
  }
  // Everything that the main process says to a window, as an answer or as an event.
  await app.evaluate(({ ipcMain, webContents }) => {
    const told: string[] = [];
    Object.assign(globalThis, { told });
    type Handler = (...values: unknown[]) => Promise<unknown>;
    const { _invokeHandlers: handlers } = ipcMain as unknown as {
      _invokeHandlers: Map<string, Handler>;
    };
    for (const [channel, handler] of handlers) {
      handlers.set(channel, async (...values) => {
        const answer = await handler(...values);
        told.push(JSON.stringify(answer) ?? '');
        return answer;
      });
    }
    const [contents] = webContents.getAllWebContents();
    const prototype = Object.getPrototypeOf(contents);
    const { send } = prototype;
    prototype.send = function (...values: unknown[]) {
      told.push(JSON.stringify(values));
      return send.apply(this, values);
    };
  });

  await openSettings();
  await addOwnAccount();
  await expect(ownGroup().getByRole('treeitem', { name: /^Inbox/ })).toBeVisible();
  const rows = window.getByRole('listbox', { name: 'Messages' }).getByRole('option');
  await rows.first().click();
  await expect(window.locator('.message-frame').first()).toBeVisible();
  await button('Change…').click();
  await expect(settings.getByLabel('Password')).toHaveValue('');
  await settings.getByLabel('Name', { exact: true }).fill('Work');
  await button('Save').click();
  await expect(ownList()).toBeVisible();
  const told = await app.evaluate(() =>
    (globalThis as unknown as { told: string[] }).told.join('\n'),
  );
  expect(told).toContain(server.address);
  expect(leaks(Buffer.from(told))).toEqual([]);

  await app.close();
  expect(leaks(Buffer.from(output))).toEqual([]);
  const files = readdirSync(userData, { recursive: true, withFileTypes: true }).filter((one) =>
    one.isFile(),
  );
  expect(files.map(({ name }) => name)).toEqual(
    expect.arrayContaining(['settings.json', 'cache.db', 'outbox.db']),
  );
  for (const { parentPath, name } of files) {
    expect([name, leaks(readFileSync(join(parentPath, name)))]).toEqual([name, []]);
  }
  const [account] = saved().accounts;
  expect(Buffer.from(account.password, 'base64').length).toBeGreaterThan(password.length);

  await launch();
  await openSettings();
  await expect(ownList()).toContainText('Up to date', { timeout: 20_000 });
});

test('the form asks for the name that recipients see and for the one of the sidebar', async () => {
  await server.start(password);
  await openSettings();
  const yourName = settings.getByLabel('Your name');
  await button('Add Account…').click();
  await expect(yourName).toHaveAccessibleDescription('Recipients see it next to your address.');
  await yourName.fill('  Jo Example ');
  await addOwnAccount();
  expect(saved().accounts[0]).toMatchObject({ name: 'Work', senderName: 'Jo Example' });
  await expect(ownGroup()).toBeVisible();
  await expect(window.getByRole('navigation')).not.toContainText('Jo Example');

  await button('Change…').click();
  await expect(yourName).toHaveValue('Jo Example');
  await expect(settings.getByLabel('Name', { exact: true })).toHaveValue('Work');
  for (const colorScheme of ['light', 'dark'] as const) {
    await settings.emulateMedia({ colorScheme });
    const path = join(root, 'out', 'joined', `account-names-${colorScheme}.png`);
    await settings.screenshot({ path });
  }
  await yourName.fill('');
  await button('Save').click();
  await expect(ownList()).toBeVisible();
  expect(saved().accounts[0]).toMatchObject({ name: 'Work', senderName: '' });
});

test('an account is not saved as long as the sign-in to a server fails', async () => {
  await server.start(password);
  await openSettings();
  const says = (...texts: string[]) => expect(alert().locator('p')).toHaveText(texts);
  const reading = 'Server for Reading: ';
  const sending = 'Server for Sending: ';

  const refused = 'The server refused the address or the password.';
  await addAccount({ password: 'wrong' });
  await says(reading + refused, sending + refused);
  await expect(settings.getByLabel('Password')).toBeFocused();

  // One of the two is enough. The port is one that nobody listens on.
  const { port } = server;
  await addAccount({ smtpPort: 1 });
  await expect(alert()).toContainText(sending);
  await expect(alert()).not.toContainText(reading);

  await addAccount({ encryption: 'starttls' });
  await expect(alert().locator('p')).toHaveCount(2);
  await expect(alert()).not.toContainText(refused);
  await expect(alert()).toContainText(/encrypt/i);

  for (const host of ['imap.example.com', '192.0.2.1']) {
    await addAccount({ host, encryption: 'immediate' });
    const words = `This version of MacMail can only connect to its own demo servers, so it did not contact ${host}.`;
    await says(reading + words, sending + words);
  }

  // Without a safe place for the password, not even the sign-in is tried.
  await app.evaluate(({ safeStorage }) => {
    const { isAsyncEncryptionAvailable } = safeStorage;
    Object.assign(globalThis, { isAsyncEncryptionAvailable });
    safeStorage.isAsyncEncryptionAvailable = async () => false;
  });
  await addAccount();
  await expect(alert()).toContainText('The password was not saved');
  await app.evaluate(({ safeStorage }) => {
    const kept = globalThis as unknown as Pick<typeof safeStorage, 'isAsyncEncryptionAvailable'>;
    safeStorage.isAsyncEncryptionAvailable = kept.isAsyncEncryptionAvailable;
  });
  expect(readdirSync(userData)).not.toContain('settings.json');
  expect((await ask((macmail) => macmail.settings())).ownCount).toBe(0);

  await addAccount({ port });
  await expect(ownList()).toBeVisible();
  // The same address in other letters.
  await addAccount({ address: server.address.toUpperCase(), name: 'Again' });
  await expect(alert()).toContainText('There is an account with this address already.');
  await button('Cancel').click();
  await expect(settings.getByRole('listitem')).toHaveCount(1);
  expect(saved().accounts).toHaveLength(1);
});

test('the known providers bring their servers along, which can be changed', async () => {
  await openSettings();
  await button('Add Account…').click();
  await settings.getByText('Servers', { exact: true }).click();
  const hosts = async () => {
    const fields = await settings.getByLabel('Host').all();
    return Promise.all(fields.map((one) => one.inputValue()));
  };
  expect(await hosts()).toEqual(['imap.gmail.com', 'smtp.gmail.com']);
  const link = settings.getByRole('link');
  await expect(link).toHaveAttribute('href', /^https:\/\/support\.google\.com\//);
  await settings.getByRole('radio', { name: 'Zoho' }).check();
  expect(await hosts()).toEqual(['imap.zoho.com', 'smtp.zoho.com']);
  await expect(link).toHaveAttribute('href', /^https:\/\/help\.zoho\.com\//);
  await settings.getByLabel('Region').selectOption('com.au');
  await settings.getByRole('switch').check();
  expect(await hosts()).toEqual(['imappro.zoho.com.au', 'smtppro.zoho.com.au']);
  for (const [index, port] of ['993', '465'].entries()) {
    await expect(settings.getByLabel('Port').nth(index)).toHaveValue(port);
    await expect(settings.getByLabel('Encryption').nth(index)).toHaveValue('immediate');
  }

  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openExternal = async (address) => {
      opened.push(address);
    };
  });
  await link.click();
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
    .toEqual([expect.stringMatching(/^https:\/\/help\.zoho\.com\//)]);
});

test('a refused sign-in leads from the sidebar to the password, and a new one works', async () => {
  await server.start(password);
  await openSettings();
  await addOwnAccount();
  await settings.close();
  await server.stop();
  await server.start('another one');
  await window.evaluate(() => macmail.networkReturned());
  const mark = ownGroup().getByRole('button', { name: 'Sign-in refused' });
  await expect(mark).toBeVisible({ timeout: 30_000 });

  const opened = app.waitForEvent('window');
  await mark.focus();
  await window.keyboard.press('Enter');
  settings = await opened;
  const field = settings.getByLabel('Password');
  await expect(field).toBeFocused();
  await expect(settings.getByText('The server refused the password.')).toBeVisible();
  // It leads there also when the window is open and shows something else.
  await goTo('Reading');
  await mark.click();
  await expect(field).toBeFocused();

  await settings.keyboard.type('still wrong');
  await settings.keyboard.press('Enter');
  await expect(alert().locator('p')).toHaveCount(2);
  await field.fill('another one');
  await settings.keyboard.press('Enter');
  await expect(ownList()).toContainText('Up to date', { timeout: 20_000 });
  await expect(mark).toHaveCount(0);
});

test('an account is removed with its mail and its password, and not while it has unsent mail', async () => {
  await server.start(password);
  await openSettings();
  await addOwnAccount();
  await app.close();
  const [account] = saved().accounts;
  const id = account.id as string;
  // The app has no window for writing yet, so a message gets into the outbox past it.
  await server.stop();
  const own = new OwnAccounts({
    directory: join(userData, 'mail'),
    accounts: [{ ...account, password }],
  });
  const from = { name: '', address: server.address };
  await own.engine.outbox.send(outgoingMail(id, { from }));
  await own.stop();

  await launch();
  await openSettings();
  await expect(ownList()).toContainText('Offline', { timeout: 20_000 });
  await button('Remove…').click();
  const question = settings.getByRole('alertdialog');
  await expect(question).toContainText('Remove “Work”?');
  await question.getByRole('button', { name: 'Remove' }).click();
  await expect(question).toContainText('the Outbox still has 1 message of it');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(ownList()).toBeVisible();
  expect(saved().accounts).toHaveLength(1);

  await server.start(password);
  await window.evaluate(() => macmail.networkReturned());
  // Once the message is sent, nothing holds the account.
  await expect(async () => {
    await button('Remove…').click();
    await question.getByRole('button', { name: 'Remove' }).click();
    await expect(ownList()).toHaveCount(0, { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  expect(saved().accounts).toEqual([]);
  await expect(window.getByRole('button', { name: 'Open Settings…' })).toBeVisible();
  await app.close();
  const { engine } = new OwnAccounts({ directory: join(userData, 'mail'), accounts: [] });
  expect(engine.folders(id)).toEqual([]);
  await engine.stop();
  await launch();
});

test('the demo and the own accounts take turns, and each keeps its mail', async () => {
  const isResetOffered = () =>
    app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('reset-demo')?.visible);
  await server.start(password);
  await upToDate(window);
  expect(await isResetOffered()).toBe(true);
  await window.evaluate(() => macmail.createFolder('demo-gmail', 'Kept'));
  await openSettings();
  await addOwnAccount();
  expect(await isResetOffered()).toBe(false);
  await expect(window.getByRole('group', { name: 'Gmail demo' })).toHaveCount(0);
  await expect(setServer(app, 'demo-gmail')).rejects.toThrow();
  const id = saved().accounts[0].id as string;
  await window.evaluate((id) => macmail.createFolder(id, 'Kept too'), id);

  const demo = settings.getByRole('switch', { name: 'Show the demo accounts' });
  await demo.check();
  await expect(settings.getByRole('listitem', { name: 'Gmail demo' })).toBeVisible();
  await expect(settings.getByText('Your account is kept')).toBeVisible();
  const kept = (account: string, name: string) =>
    window.getByRole('group', { name: account }).getByRole('treeitem', { name, exact: true });
  await expect(kept('Gmail demo', 'Kept')).toBeVisible();
  expect(await isResetOffered()).toBe(true);
  await demo.uncheck();
  await expect(kept('Work', 'Kept too')).toBeVisible();
  await expect(ownList()).toContainText('Up to date', { timeout: 20_000 });
});

test('without accounts the main window leads to the settings', async () => {
  await openSettings();
  await settings.getByRole('switch', { name: 'Show the demo accounts' }).uncheck();
  await expect(settings.getByText('There are no accounts yet.')).toBeVisible();
  await expect(window.getByText('No Accounts')).toBeVisible();
  await settings.close();
  await app.close();

  await launch();
  await expect(window.getByText('No Accounts')).toBeVisible();
  const opened = app.waitForEvent('window');
  await window.getByRole('button', { name: 'Open Settings…' }).click();
  settings = await opened;
  await expect(button('Add Account…')).toBeVisible();
});

test('deleting forever is refused for own accounts until it is allowed', async () => {
  await server.start(password);
  await openSettings();
  await addOwnAccount();
  await settings.close();
  await ownGroup().getByRole('treeitem', { name: 'Trash' }).click();
  await expect(window.getByRole('heading', { level: 1, name: 'Trash' })).toBeVisible();
  const rows = window.getByRole('listbox', { name: 'Messages' }).getByRole('option');
  await expect(rows.first()).toBeVisible();
  const count = await rows.count();
  // Asked past the window, the engine says no by itself.
  const id = saved().accounts[0].id as string;
  const [first] = await messagesIn(window, id, 'Trash');
  const code = await window.evaluate(
    ([account, id]) =>
      macmail.act(account, 'Trash', [id], { type: 'delete-forever' }).then(
        () => 'done',
        (failure) => failure.code,
      ),
    [id, first?.id ?? 0] as const,
  );
  expect(code).toBe('deleting-forever-off');

  const deleteFirst = async () => {
    await rows.first().click();
    await window.keyboard.press('Delete');
    await window.getByRole('alertdialog').getByRole('button', { name: 'Delete Forever' }).click();
  };
  await deleteFirst();
  const answer = window.getByRole('alertdialog', { name: 'Deleting forever is turned off' });
  await expect(answer).toContainText('in Settings, under Reading');
  await expect(rows).toHaveCount(count);
  const opened = app.waitForEvent('window');
  await answer.getByRole('button', { name: 'Open Settings…' }).click();
  settings = await opened;
  await goTo('Reading');
  await settings.getByRole('switch', { name: 'Allow deleting forever' }).check();
  await expect.poll(() => savedSettings()?.allowsDeletingForever).toBe(true);
  await deleteFirst();
  await expect(rows).toHaveCount(count - 1);
});

test('emptying Trash is offered only while deleting forever is allowed', async () => {
  await server.start(password);
  await openSettings();
  await addOwnAccount();
  const isOffered = () =>
    app.evaluate(({ Menu }) => {
      const menu = Menu.getApplicationMenu();
      return ['empty-trash', 'empty-junk'].map((id) => menu?.getMenuItemById(id)?.enabled);
    });
  await ownGroup().getByRole('treeitem', { name: 'Trash' }).click();
  await expect(window.getByRole('heading', { level: 1, name: 'Trash' })).toBeVisible();
  await expect.poll(isOffered).toEqual([false, false]);
  await goTo('Reading');
  const allowing = settings.getByRole('switch', { name: 'Allow deleting forever' });
  await allowing.check();
  await expect.poll(isOffered).toEqual([true, true]);
  await allowing.uncheck();
  await expect.poll(isOffered).toEqual([false, false]);
});

test('the settings are saved at once and are there after a restart', async () => {
  await openSettings('Checking Mail');
  await expect(settings.getByLabel('Check for mail every')).toHaveValue('30');
  await settings.getByLabel('Check for mail every').selectOption('2 minutes');
  await goTo('Composing');
  await expect(settings.getByLabel('Time to undo sending')).toHaveValue('10');
  await settings.getByLabel('Time to undo sending').selectOption('Off');
  await goTo('Reading');
  await settings.getByRole('switch', { name: 'Allow deleting forever' }).check();
  await goTo('Pasting');
  await settings.getByRole('switch', { name: 'Bold' }).check();
  const wanted = {
    ...{ showsDemo: true, checkEvery: 120, undoSending: 0, allowsDeletingForever: true },
    pasting: { ...defaultPasting, bold: true },
  };
  await expect.poll(savedSettings).toEqual(wanted);

  await app.close();
  await launch();
  await openSettings('Pasting');
  await expect(settings.getByRole('switch', { name: 'Bold' })).toBeChecked();
  await goTo('Composing');
  await expect(settings.getByLabel('Time to undo sending')).toHaveValue('0');
  await goTo('Reading');
  await expect(settings.getByRole('switch', { name: 'Allow deleting forever' })).toBeChecked();
  await goTo('Checking Mail');
  await expect(settings.getByLabel('Check for mail every')).toHaveValue('120');

  // The file cannot be written while a folder has the name of its unfinished copy.
  mkdirSync(join(userData, 'settings.json.new'));
  await settings.getByLabel('Check for mail every').selectOption('15 seconds');
  await expect(alert()).toContainText('The settings could not be saved on this Mac.');
  await expect(settings.getByLabel('Check for mail every')).toHaveValue('120');
  expect(saved().settings).toEqual(wanted);
});

test('another time between two checks counts at once', async () => {
  test.slow();
  await server.start(password, { idle: false });
  await openSettings('Checking Mail');
  await settings.getByLabel('Check for mail every').selectOption('10 minutes');
  await goTo('Accounts');
  await addOwnAccount();
  server.deliver(rawMail('Found by a check'));
  const found = window.getByText('Found by a check', { exact: true });
  await window.waitForTimeout(2_000);
  await expect(found).toHaveCount(0);
  await goTo('Checking Mail');
  await settings.getByLabel('Check for mail every').selectOption('15 seconds');
  await expect(found.first()).toBeVisible({ timeout: 25_000 });
});

test('a damaged file is kept beside a new one, and the user is told', async () => {
  await app.close();
  writeFileSync(
    join(userData, 'settings.json'),
    '{"version": 1, "settings": {"checkEvery": 60, "und',
  );
  // It takes the place of the message box, which no test can read.
  const instead = join(userData, 'instead.cjs');
  writeFileSync(
    instead,
    `require('electron').dialog.showMessageBox = async (options) => {
      globalThis.told = options.detail;
      return { response: 0 };
    };`,
  );
  await launch('-r', instead);
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { told?: string }).told))
    .toContain('was damaged');
  expect(saved()).toMatchObject({ version: 1, settings: { checkEvery: 30 }, accounts: [] });
  const [kept = ''] = readdirSync(userData).filter((name) => name.startsWith('settings-damaged-'));
  expect(readFileSync(join(userData, kept), 'utf8')).toContain('"checkEvery": 60, "und');
});

test('each switch for pasting changes the sample, which begins with links and bulleted lists', async () => {
  await openSettings('Pasting');
  const sample = settings.getByRole('textbox', { name: 'How pasted text looks' });
  const html = () => sample.evaluate((box) => box.innerHTML);
  const parts = () =>
    sample.evaluate((box) => [
      ...new Set([...box.querySelectorAll('*')].map((one) => one.localName)),
    ]);
  const usual = await html();
  expect((await parts()).sort()).toEqual(['a', 'br', 'div', 'li', 'ul']);
  expect(usual).not.toContain('style');
  const switches = await settings.getByRole('switch').all();
  expect(switches).toHaveLength(Object.keys(defaultPasting).length);
  for (const one of switches) {
    await one.click();
    await expect.poll(html).not.toBe(usual);
    await one.click();
    await expect.poll(html).toBe(usual);
  }
  for (const one of switches) await one.check();
  await expect.poll(html).toContain('<table>');
  await button('Use Defaults').click();
  await expect.poll(html).toBe(usual);
  await expect.poll(() => savedSettings()?.pasting).toEqual(defaultPasting);

  // Something of the user's own. Nothing else changes the box.
  await settings.getByRole('switch', { name: 'Bold' }).check();
  await sample.focus();
  await settings.evaluate(`{
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/html', '<p style="color: red">My <b>own</b> <i>text</i></p>');
    const event = { clipboardData, cancelable: true, bubbles: true };
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', event));
  }`);
  await expect.poll(html).toBe('<div>My <b>own</b> text</div>');
  await settings.keyboard.type('x');
  await settings.keyboard.press('Delete');
  expect(await html()).toBe('<div>My <b>own</b> text</div>');
  await settings.getByRole('switch', { name: 'Italic' }).check();
  await expect.poll(html).toBe('<div>My <b>own</b> <i>text</i></div>');
  await button('Show the Sample').click();
  await expect.poll(html).toContain('A Day at the Lake');
});

test('what is on the clipboard can be pasted into the sample and saved in a file', async () => {
  await openSettings('Pasting');
  const sample = settings.getByRole('textbox', { name: 'How pasted text looks' });
  await sample.focus();
  const edit = (name: 'selectAll' | 'copy' | 'paste') =>
    app.evaluate(({ BrowserWindow }, name) => {
      BrowserWindow.getAllWindows()
        .find((one) => one.webContents.getURL().endsWith('settings.html'))
        ?.webContents[name]();
    }, name);
  const copied = () => app.evaluate(({ clipboard }) => clipboard.readText());
  await app.evaluate(({ clipboard }) => clipboard.clear());
  await edit('selectAll');
  await edit('copy');
  // The page copies in its own time.
  await expect.poll(copied).toContain('A thermos of tea');
  await edit('paste');
  await expect(settings.getByText('What you pasted')).toBeVisible();
  await expect(sample).toContainText('A thermos of tea');

  const path = join(userData, 'sample.json');
  await app.evaluate(({ dialog }, filePath) => {
    const answers = [
      { canceled: true, filePath: '' },
      { canceled: false, filePath },
    ];
    Object.assign(dialog, { showSaveDialog: async () => answers.shift() });
  }, path);
  await button('Save Clipboard as a Sample…').click();
  await button('Save Clipboard as a Sample…').click();
  await expect(settings.getByText('Saved', { exact: true })).toBeVisible();
  const found = JSON.parse(readFileSync(path, 'utf8'));
  expect(Object.keys(found)).toEqual(['html', 'text', 'otherTypes']);
  expect(found.html).toContain('<li');
  expect(found.text).toContain('A thermos of tea');
  expect(found.otherTypes).not.toContain('text/html');
});

test('the account check shows its lines, and its report can be copied', async () => {
  await upToDate(window);
  await openSettings();
  await settings
    .getByRole('listitem', { name: 'Gmail demo' })
    .getByRole('button', { name: 'Check This Account…' })
    .click();
  await expect(settings.getByText('sends one test message')).toBeVisible();
  await button('Start the Check').click();
  await expect(button('Copy Report')).toBeVisible({ timeout: 100_000 });
  await expect(settings.getByRole('listitem')).toHaveCount(20);
  // The demo's servers cannot encrypt. Everything else works.
  await expect(settings.getByRole('listitem').filter({ hasText: 'Failed' })).toHaveCount(1);
  await expect(settings.getByText('Nothing of the test is left on the server.')).toBeVisible();
  await button('Copy Report').click();
  await expect(settings.getByRole('status')).toContainText('Copied.');
  const report = await app.evaluate(({ clipboard }) => clipboard.readText());
  expect(report).toContain('Type of account: Gmail');
  expect(report).not.toMatch(/@|127\.0\.0\.1|alex|demo|INBOX|\[Gmail\]|test message /);

  // Closing the window stops a check, so that another can begin.
  await button('Done').click();
  await button('Check This Account…').first().click();
  await button('Start the Check').click();
  await expect(settings.getByRole('listitem').first()).toContainText('Passed');
  await settings.close();
  await openSettings();
  await expect(async () => {
    // One that begins before the other has ended is refused, and says so.
    if (await button('Done').isVisible()) await button('Done').click();
    await button('Check This Account…').first().click();
    await button('Start the Check').click();
    await expect(button('Stop')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await button('Stop').click();
  await expect(button('Done')).toBeVisible({ timeout: 30_000 });
  await expect(settings.getByRole('listitem').filter({ hasText: 'Not run' })).not.toHaveCount(0);
});

test('only the settings page can make its calls, and only with arguments that fit', async () => {
  const preload = join(userData, 'preload.cjs');
  writeFileSync(
    preload,
    `const { contextBridge, ipcRenderer } = require('electron');
    contextBridge.exposeInMainWorld('ask', (...values) => ipcRenderer.invoke(...values));`,
  );
  const opened = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }, preload) => {
    const window = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true } });
    void window.loadURL('app://macmail/index.html');
  }, preload);
  const other = await opened;
  const codeOf = (name: string, ...values: unknown[]) =>
    other.evaluate(
      async (all) => {
        type Answer = { ok: boolean; failure?: { code: string } };
        const { ask } = globalThis as unknown as { ask(...all: unknown[]): Promise<Answer> };
        const answer = await ask(...all);
        return answer.ok ? 'answered' : answer.failure?.code;
      },
      [`call:${name}`, ...values],
    );

  const incoming = { host: 'mail.example.com', port: 993, encryption: 'immediate' };
  const details = { name: 'Kim', senderName: '', incoming, outgoing: incoming };
  const account = { kind: 'other', address: 'kim@example.com', ...details };
  const fitting: Partial<Record<(typeof settingsCallNames)[number], unknown[]>> = {
    changeSettings: [{ allowsDeletingForever: true }],
    addAccount: [account, 'x'],
    changeAccount: ['x', details, 'x'],
    removeAccount: ['x'],
    checkAccount: ['demo-gmail'],
    changeSignatures: [{ list: [], chosen: {} }],
  };
  for (const page of ['index.html', 'self-test.html']) {
    await other.goto(`app://macmail/${page}`);
    for (const name of settingsCallNames) {
      expect([name, await codeOf(name, ...(fitting[name] ?? []))]).toEqual([name, 'not-allowed']);
    }
  }
  expect(readdirSync(userData)).not.toContain('settings.json');

  await other.goto('app://macmail/settings.html');
  expect(await codeOf('settings')).toBe('answered');
  expect(await codeOf('accounts')).toBe('not-allowed');
  const wrong: Record<(typeof settingsCallNames)[number], unknown[][]> = {
    settings: [['more']],
    changeSettings: [
      [],
      [{ checkEvery: 14 }],
      [{ checkEvery: 601 }],
      [{ checkEvery: 30.5 }],
      [{ undoSending: 61 }],
      [{ undoSending: -1 }],
      [{ showsDemo: 'yes' }],
      [{ pasting: { bold: 1 } }],
      [{ pasting: { sound: true } }],
      [{ accounts: [] }],
      [{ checksSpelling: 1 }],
      [{ newMessagesFrom: null }],
      [{ loadsPictures: 'always' }],
      [{ picturesFrom: ['Pat <pat@prints.example>'] }],
      [{ marksRead: 'never' }],
      [{ isByConversation: 0 }],
      [{ notifiesAbout: 'some' }],
      [{ showsUnreadCount: null }],
    ],
    resetPasting: [[1]],
    signatures: [[1]],
    changeSignatures: [
      [],
      [{ list: [] }],
      [{ list: [{ id: 'a', name: '', html: '' }], chosen: {} }],
      [{ list: [{ id: 'a', name: 'A', html: 'x'.repeat(150_001) }], chosen: {} }],
      [{ list: [], chosen: { 'a@example.com': { other: 'a' } } }],
    ],
    opensMailLinks: [[1]],
    takeMailLinks: [['https']],
    addAccount: [
      [account],
      [account, ''],
      [{ ...account, address: 'kim' }, 'x'],
      [{ ...account, name: ' ' }, 'x'],
      [{ ...account, senderName: undefined }, 'x'],
      [{ ...account, senderName: 'a'.repeat(201) }, 'x'],
      [{ ...account, kind: 'exchange' }, 'x'],
      [{ ...account, incoming: { ...incoming, host: 'a b' } }, 'x'],
      [{ ...account, incoming: { ...incoming, port: 0 } }, 'x'],
      [{ ...account, incoming: { ...incoming, encryption: 'maybe' } }, 'x'],
      [{ ...account, id: 'mine' }, 'x'],
    ],
    changeAccount: [
      ['x', details],
      ['x', { ...details, address: 'kim@example.com' }, null],
    ],
    removeAccount: [[], [1]],
    checkAccount: [[], [null]],
    stopAccountCheck: [[1]],
    copyReport: [['text']],
    saveClipboard: [['/tmp/x']],
    accent: [['red']],
  };
  for (const name of settingsCallNames) {
    for (const values of wrong[name]) {
      expect([name, await codeOf(name, ...values)]).toEqual([name, 'wrong-arguments']);
    }
  }
  // The demo accounts are not the user's to change.
  expect(await codeOf('removeAccount', 'demo-gmail')).toBe('no-such-account');
  expect(await codeOf('changeAccount', 'demo-gmail', details, 'x')).toBe('no-such-account');
});

test('the window works by keyboard', async () => {
  await openSettings();
  await settings.getByRole('tab', { name: 'Accounts' }).focus();
  await settings.keyboard.press('ArrowDown');
  await settings.keyboard.press('ArrowDown');
  await expect(settings.getByRole('tab', { name: 'Reading' })).toBeFocused();
  await expect(settings.getByLabel('Mark a message as read')).toBeVisible();
  await settings.keyboard.press('Tab');
  await settings.keyboard.press(' ');
  await expect.poll(() => savedSettings()?.isByConversation).toBe(false);
  await settings.keyboard.press('Tab');
  await expect(settings.getByLabel('Mark a message as read')).toBeFocused();
  // Past the choice about pictures, and nobody is in the list below it.
  await settings.keyboard.press('Tab');
  await settings.keyboard.press('Tab');
  await settings.keyboard.press(' ');
  await expect.poll(() => savedSettings()?.allowsDeletingForever).toBe(true);
  await settings.getByRole('tab', { name: 'Accounts' }).click();
  await button('Add Account…').focus();
  await settings.keyboard.press('Enter');
  await expect(settings.getByRole('radio', { name: 'Gmail' })).toBeFocused();
  await settings.keyboard.press('Escape');
  await expect(settings.getByRole('heading', { name: 'Accounts' })).toBeFocused();
});

test('pictures of each section', async () => {
  await upToDate(window);
  await openSettings();
  const directory = join(root, 'out', 'settings');
  const picture = async (name: string) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await settings.emulateMedia({ colorScheme });
      await settings.screenshot({ path: join(directory, `${name}-${colorScheme}.png`) });
    }
  };
  const fits = () =>
    settings.evaluate('document.documentElement.scrollWidth <= innerWidth && innerWidth === 700');
  await expect(settings.getByRole('listitem')).toHaveCount(2);
  await picture('accounts');
  await button('Add Account…').click();
  await picture('add-gmail');
  await settings.getByRole('radio', { name: 'Zoho' }).check();
  await settings.getByText('Servers', { exact: true }).click();
  await picture('add-zoho');
  await settings.getByLabel('Address').fill('kim@example.com');
  await settings.getByLabel('App password').fill('abcd');
  await button('Add Account').click();
  await expect(settings.getByText(/demo servers/)).toHaveCount(2);
  await button('Add Account').scrollIntoViewIfNeeded();
  await picture('add-refused');
  expect(await fits()).toBe(true);
  await button('Cancel').click();
  await button('Check This Account…').last().click();
  await picture('check');
  await button('Start the Check').click();
  await expect(button('Copy Report')).toBeVisible({ timeout: 100_000 });
  await picture('check-done');
  for (const [tab, name] of [
    ['Checking Mail', 'checking'],
    ['Reading', 'reading'],
    ['Composing', 'composing'],
    ['Notifications', 'notifications'],
    ['Pasting', 'pasting'],
  ] as const) {
    await goTo(tab);
    await picture(name);
    expect(await fits()).toBe(true);
  }
  for (const one of await settings.getByRole('switch').all()) await one.check();
  await picture('pasting-all');
});
