import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { type NewAccount, readingSettings, type SettingsChange } from '../shared/settings.ts';
import { defaultSettings, newAccount, SettingsFile, type Vault } from './settingsFile.ts';

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'settings-'));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const path = () => join(directory, 'settings.json');
const read = () => readFileSync(path(), 'utf8');
const kept = () => readdirSync(directory).filter((name) => name.includes('damaged'));

/** Turns every letter into another one, which is enough to see what is written. */
const turn = (bytes: Buffer) => Buffer.from(bytes.map((byte) => byte ^ 0x55));
const vault: Vault = {
  isAvailable: async () => true,
  encrypt: async (text) => turn(Buffer.from(text)),
  decrypt: async (encrypted) => turn(encrypted).toString(),
};
const open = (changes: Partial<Vault> = {}) =>
  new SettingsFile(directory, { ...vault, ...changes });

const server = { host: 'mail.example.com', port: 993, encryption: 'immediate' } as const;
const kim: NewAccount = {
  kind: 'other',
  name: 'Work',
  senderName: 'Kim Example',
  address: 'kim@example.com',
  incoming: server,
  outgoing: { ...server, port: 465 },
};
const password = 'opal-lantern-42';

test('without a file there are the usual settings, and nothing is written', () => {
  const file = open();
  expect(file.settings).toEqual(defaultSettings);
  expect(file.settings).toMatchObject({
    showsDemo: true,
    checkEvery: 30,
    undoSending: 10,
    allowsDeletingForever: false,
  });
  expect(file.problem).toBeUndefined();
  expect(readdirSync(directory)).toEqual([]);
});

test('every change is there after a restart, and only the owner can read the file', () => {
  const file = open();
  file.change({ checkEvery: 60, undoSending: 0, allowsDeletingForever: true });
  file.change({ pasting: { bold: true } });
  file.change({ showsDemo: false, pasting: { links: false } });
  const { pasting, ...others } = open().settings;
  expect(others).toEqual({
    showsDemo: false,
    checkEvery: 60,
    undoSending: 0,
    allowsDeletingForever: true,
  });
  expect(pasting).toEqual({ ...defaultSettings.pasting, bold: true, links: false });
  expect(statSync(path()).mode & 0o777).toBe(0o600);
  expect(open().problem).toBeUndefined();
});

test('a file of the version before is read without loss, and keeps what is new', async () => {
  // As that version wrote it.
  const settings = {
    ...{ showsDemo: false, checkEvery: 60, undoSending: 5, allowsDeletingForever: true },
    pasting: { ...defaultSettings.pasting, bold: true },
  };
  const encrypted = turn(Buffer.from(password)).toString('base64');
  const accounts = [{ id: 'one', ...kim, password: encrypted }];
  writeFileSync(path(), JSON.stringify({ version: 1, settings, accounts }));
  const file = open();
  expect(file.settings).toEqual(settings);
  expect(file.accounts).toEqual([{ id: 'one', ...kim }]);
  expect(await file.password('one')).toBe(password);
  expect(file.signatures).toEqual({ list: [], chosen: {} });

  const otherAddresses = [{ name: 'The desk', address: 'desk@example.com' }];
  const { kind: _, address: __, ...details } = kim;
  await file.changeAccount('one', { ...details, otherAddresses }, null);
  const signatures = {
    list: [{ id: 'a', name: 'Home', html: '<div>Kim</div>' }],
    chosen: { 'desk@example.com': { new: 'a' } },
  };
  file.changeSignatures(signatures);
  // Neither of these leaves the signatures out when it writes the file.
  file.change({ newMessagesFrom: 'one', checksSpelling: false });
  file.removeAccount(await file.addAccount({ ...kim, address: 'jo@example.com' }, 'x'));
  const again = open();
  expect(again.settings).toEqual({ ...settings, newMessagesFrom: 'one', checksSpelling: false });
  expect(again.accounts).toEqual([{ id: 'one', ...kim, otherAddresses }]);
  expect(again.signatures).toEqual(signatures);
  expect(await again.password('one')).toBe(password);
  expect(again.problem).toBeUndefined();
  expect(kept()).toEqual([]);
});

test('what a file of the version before does not say is as it was there', () => {
  // `file.settings` above shows that nothing is added to it.
  expect(readingSettings(defaultSettings)).toEqual({
    marksRead: 'after-a-second',
    isByConversation: true,
  });
  const file = open();
  const changes: SettingsChange = {
    ...{ loadsPictures: true, picturesFrom: ['pat@prints.example'], marksRead: 'by-hand' },
    ...{ isByConversation: false, notifiesAbout: ['one'], showsUnreadCount: false },
  };
  file.change(changes);
  expect(open().settings).toMatchObject(changes);
  // Wrong values must not tell a sender anything.
  const settings = {
    ...{ ...defaultSettings, loadsPictures: 'yes', picturesFrom: ['*'] },
    ...{ marksRead: 1, notifiesAbout: 'some' },
  };
  writeFileSync(path(), JSON.stringify({ version: 1, settings, accounts: [] }));
  expect(open().settings).toMatchObject({
    ...{ loadsPictures: false, picturesFrom: [], marksRead: 'after-a-second' },
    notifiesAbout: 'all',
  });
});

test('no other address is saved that is not a single one', () => {
  const isRight = (name: string, address: string) =>
    newAccount.safeParse({ ...kim, otherAddresses: [{ name, address }] }).success;
  expect(isRight('Desk', 'desk@example.com')).toBe(true);
  for (const wrong of [
    ...['', 'desk', 'desk@example.com, eve@example.com', 'Desk <desk@example.com>'],
    ...['desk@example.com\r\nBcc: eve@example.com', 'desk@example.com>'],
  ]) {
    expect([wrong, isRight('Desk', wrong)]).toEqual([wrong, false]);
  }
  expect(isRight('Desk\r\nBcc: eve@example.com', 'desk@example.com')).toBe(false);
});

test('one wrong value gets its default, and the others stay', () => {
  const settings = {
    showsDemo: false,
    checkEvery: 5,
    allowsDeletingForever: 'yes',
    pasting: { links: false, bold: 'very', more: true },
  };
  writeFileSync(path(), JSON.stringify({ version: 1, settings, accounts: [] }));
  const file = open();
  expect(file.settings).toEqual({
    ...defaultSettings,
    showsDemo: false,
    pasting: { ...defaultSettings.pasting, links: false },
  });
  expect(file.problem).toBeUndefined();
  expect(kept()).toEqual([]);
});

test('an account is saved with its password encrypted, and the own accounts are shown', async () => {
  const file = open();
  const id = await file.addAccount(kim, password);
  expect(file.accounts).toEqual([{ id, ...kim }]);
  expect(file.settings.showsDemo).toBe(false);
  for (const form of [password, Buffer.from(password).toString('base64')]) {
    expect(read()).not.toContain(form);
  }
  const again = open();
  expect(again.accounts).toEqual([{ id, ...kim }]);
  expect(await again.password(id)).toBe(password);
  expect(await again.password('nobody')).toBe('');

  await expect(file.addAccount({ ...kim, address: 'KIM@Example.com' }, 'x')).rejects.toMatchObject({
    code: 'account-exists',
  });
  const both = await Promise.allSettled([
    file.addAccount({ ...kim, address: 'jo@example.com' }, 'x'),
    file.addAccount({ ...kim, address: 'jo@example.com' }, 'y'),
  ]);
  expect(both.map(({ status }) => status)).toEqual(['fulfilled', 'rejected']);
});

test('an account is changed with or without its password, and removed with it', async () => {
  const file = open();
  const id = await file.addAccount(kim, password);
  const other = await file.addAccount({ ...kim, address: 'jo@example.com' }, 'other');
  const servers = { incoming: { ...server, port: 143 }, outgoing: server };
  const details = { name: 'Home', senderName: '', ...servers };
  await file.changeAccount(id, details, null);
  expect(open().accounts[0]).toEqual({ ...kim, ...details, id });
  expect(await open().password(id)).toBe(password);
  await file.changeAccount(id, details, 'new');
  expect(await open().password(id)).toBe('new');
  file.removeAccount(id);
  expect(open().accounts.map((one) => one.id)).toEqual([other]);
  expect(read()).not.toContain(turn(Buffer.from('new')).toString('base64'));
});

test('without encryption a password is refused and written nowhere', async () => {
  for (const changes of [
    { isAvailable: async () => false },
    { encrypt: () => Promise.reject(new Error(`Not ${password}`)) },
  ]) {
    const file = open(changes);
    const failure = await file.addAccount(kim, password).catch((error) => error);
    expect(failure).toMatchObject({ code: 'no-secure-storage' });
    expect(failure.message).not.toContain(password);
    expect(file.accounts).toEqual([]);
    expect(readdirSync(directory)).toEqual([]);
  }
  const id = await open().addAccount(kim, password);
  const before = read();
  const shut = open({ isAvailable: async () => false });
  await expect(shut.changeAccount(id, kim, 'new')).rejects.toMatchObject({
    code: 'no-secure-storage',
  });
  expect(read()).toBe(before);
  // The account stays, and so does the text, for the time when the Keychain opens again.
  expect(await shut.password(id)).toBe('');
  expect(shut.accounts).toHaveLength(1);
  const broken = open({ decrypt: () => Promise.reject(new Error('Not yours')) });
  expect(await broken.password(id)).toBe('');
  expect(await open().password(id)).toBe(password);
});

test('a damaged file is kept under another name, and the user is told once', () => {
  writeFileSync(path(), '{"version": 1, "accounts": [{"id"');
  const file = open();
  expect(file.settings).toEqual(defaultSettings);
  expect(file.problem).toContain('damaged');
  const [name = ''] = kept();
  expect(readFileSync(join(directory, name), 'utf8')).toContain('[{"id"');
  expect(open().problem).toBeUndefined();
  expect(kept()).toHaveLength(1);
});

test('an account that cannot be read is not dropped without a word', async () => {
  const file = open();
  await file.addAccount(kim, password);
  await file.addAccount({ ...kim, address: 'jo@example.com' }, 'other');
  file.change({ checkEvery: 60 });
  const contents = JSON.parse(read());
  contents.accounts[0].incoming.port = 'many';
  writeFileSync(path(), JSON.stringify(contents));
  const again = open();
  expect(again.accounts.map(({ address }) => address)).toEqual(['jo@example.com']);
  expect(again.settings.checkEvery).toBe(60);
  expect(again.problem).toContain('with 1 account.');
  expect(readFileSync(join(directory, kept()[0] ?? ''), 'utf8')).toContain('kim@example.com');
  // The password is no part of what makes an account.
  contents.accounts[0].incoming.port = 993;
  contents.accounts[0].password = null;
  writeFileSync(path(), JSON.stringify(contents));
  expect(open().accounts).toHaveLength(2);
});

test('a file from a newer version is kept, and what fits is used', async () => {
  const file = open();
  const id = await file.addAccount(kim, password);
  const contents = JSON.parse(read());
  const newer = JSON.stringify({ ...contents, version: 2, more: true });
  writeFileSync(path(), newer);
  const again = open();
  expect(again.accounts).toEqual([{ id, ...kim }]);
  expect(await again.password(id)).toBe(password);
  expect(again.problem).toContain('newer version');
  expect(readFileSync(join(directory, kept()[0] ?? ''), 'utf8')).toBe(newer);
});

test('a write that fails leaves the old file and the old settings', async () => {
  const file = open();
  const id = await file.addAccount(kim, password);
  const before = read();
  // A folder in the place of the unfinished file, as a disk that takes nothing more.
  mkdirSync(`${path()}.new`);
  expect(() => file.change({ checkEvery: 60 })).toThrow(
    expect.objectContaining({ code: 'settings-not-saved' }),
  );
  expect(() => file.removeAccount(id)).toThrow('could not be saved');
  await expect(file.addAccount({ ...kim, address: 'jo@example.com' }, 'x')).rejects.toMatchObject({
    code: 'settings-not-saved',
  });
  expect(read()).toBe(before);
  expect(file.settings.checkEvery).toBe(30);
  expect(file.accounts).toHaveLength(1);
  rmSync(`${path()}.new`, { recursive: true });
  file.change({ checkEvery: 60 });
  expect(open().settings.checkEvery).toBe(60);
});

test('a damaged file is not replaced before it is kept', () => {
  writeFileSync(path(), 'not JSON');
  mkdirSync(`${path()}.new`);
  const file = open();
  expect(file.problem).toContain('damaged');
  expect(read()).toBe('not JSON');
  expect(kept()).toHaveLength(1);
});

test('a file that cannot be opened is left alone', () => {
  // A folder can be opened by nobody as a file, whoever runs the tests.
  mkdirSync(path());
  const file = open();
  expect(file.problem).toContain('could not read');
  expect(() => file.change({ checkEvery: 60 })).toThrow('could not be saved');
  expect(statSync(path()).isDirectory()).toBe(true);
});
