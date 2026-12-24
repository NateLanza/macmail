import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Cache, type FolderInfo, type FolderMessage, type FolderState } from './cache.ts';
import { openCache, transaction } from './schema.ts';
import { readDetails, readFolders, readPage } from './views.ts';

let directory: string;
let database: DatabaseSync;
let cache: Cache;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'mail-cache-'));
  database = openCache(join(directory, 'cache.db'));
  cache = new Cache(database);
});
afterEach(() => {
  database.close();
  rmSync(directory, { recursive: true });
});

const folder = (path: string): FolderInfo => ({
  path,
  name: path,
  delimiter: '/',
  role: null,
  selectable: true,
});

const state: FolderState = {
  uidValidity: 4_294_967_295,
  uidNext: 100,
  highestModseq: '9223372036854775807',
  total: 2,
  unread: 1,
};

const message = (uid: number, gmailId: string | null = null): FolderMessage => ({
  uid,
  flags: ['\\Seen'],
  gmailId,
  date: uid * 1000,
  headers: {
    size: 10,
    hasAttachments: false,
    subject: `Mail ${uid}`,
    from: [{ name: 'Zoë', address: 'zoe@example.com' }],
    to: [],
    cc: [],
    bcc: [],
    replyTo: [],
    sentAt: null,
    messageId: null,
    inReplyTo: null,
    references: [],
  },
});

const folderId = (path: string) => cache.folders('a').find((one) => one.path === path)?.id ?? 0;

test('keeps a folder’s state exactly, also numbers too large for JavaScript', () => {
  cache.saveFolders('a', [folder('INBOX')]);
  expect(cache.folders('a')[0]?.state).toBeNull();
  cache.saveState(folderId('INBOX'), state);
  expect(cache.folders('a')[0]?.state).toEqual(state);
  expect(readFolders(database, 'a')).toEqual([{ ...folder('INBOX'), total: 2, unread: 1 }]);
});

test('says which folders are different, and forgets those that are gone', () => {
  expect(cache.saveFolders('a', [folder('INBOX'), folder('Old')])).toEqual(['INBOX', 'Old']);
  cache.addMessages('a', folderId('Old'), [message(1)]);
  const id = readPage(database, 'a', 'Old', 0, 1).messages[0]?.id ?? 0;
  expect(cache.saveFolders('a', [folder('INBOX'), folder('Old')])).toEqual([]);
  expect(cache.saveFolders('b', [folder('INBOX')])).toEqual(['INBOX']);
  expect(cache.saveFolders('a', [{ ...folder('INBOX'), role: 'inbox' }])).toEqual(['Old', 'INBOX']);
  cache.dropHomeless('a');
  expect(readDetails(database, id)).toBeUndefined();
  expect(cache.folders('b')).toHaveLength(1);
});

test('a Gmail message is stored once, for other accounts each copy is its own', () => {
  cache.saveFolders('a', [folder('One'), folder('Two')]);
  cache.addMessages('a', folderId('One'), [message(1, '77'), message(2)]);
  cache.addMessages('a', folderId('Two'), [message(5, '77'), message(6)]);
  const ids = (path: string) =>
    readPage(database, 'a', path, 0, 9).messages.map(({ id, subject }) => `${id} ${subject}`);
  expect(ids('One')).toEqual(['2 Mail 2', '1 Mail 1']);
  expect(ids('Two').sort()).toEqual(['1 Mail 1', '3 Mail 6']);
  expect(cache.knownGmailIds('a', ['77', '78'])).toEqual(new Set(['77']));
  expect(cache.knownGmailIds('b', ['77'])).toEqual(new Set());
});

test('adding a message again changes its flags only', () => {
  cache.saveFolders('a', [folder('INBOX')]);
  const id = folderId('INBOX');
  cache.addMessages('a', id, [message(1)]);
  cache.addMessages('a', id, [{ ...message(1), flags: ['\\Flagged'] }]);
  const page = readPage(database, 'a', 'INBOX', 0, 9);
  expect(page.total).toBe(1);
  expect(page.messages[0]).toMatchObject({ id: 1, unread: true, flagged: true });
  expect(cache.saveFlags(id, [{ uid: 1, flags: ['\\Flagged'] }])).toBe(false);
  expect(cache.saveFlags(id, [{ uid: 9, flags: ['\\Flagged'] }])).toBe(false);
  expect(cache.saveFlags(id, [{ uid: 1, flags: [] }])).toBe(true);
});

test('a replaced folder is all new or all old', () => {
  cache.saveFolders('a', [folder('INBOX')]);
  const id = folderId('INBOX');
  cache.addMessages('a', id, [message(1), message(2)]);
  const { headers: _, ...withoutHeaders } = message(4);
  expect(() => cache.replaceFolder('a', id, [message(3), withoutHeaders], state)).toThrow();
  expect(cache.uids(id)).toEqual([1, 2]);
  expect(cache.folders('a')[0]?.state).toBeNull();
  cache.replaceFolder('a', id, [message(3)], state);
  expect(cache.uids(id)).toEqual([3]);
});

test('a page from the middle of 50,000 messages takes under 20 ms', () => {
  cache.saveFolders('a', [folder('INBOX')]);
  const id = folderId('INBOX');
  const messages = Array.from({ length: 50_000 }, (_, index) => message(index + 1));
  cache.addMessages('a', id, messages);
  const times = Array.from({ length: 5 }, (_, index) => {
    const start = performance.now();
    const page = readPage(database, 'a', 'INBOX', 25_000 + index, 100);
    const time = performance.now() - start;
    expect(page.total).toBe(50_000);
    expect(page.messages).toHaveLength(100);
    expect(page.messages[0]?.subject).toBe(`Mail ${25_000 - index}`);
    return time;
  });
  // The median, because another program can take the processor at any moment.
  expect(times.sort((a, b) => a - b)[2]).toBeLessThan(20);
}, 20_000);

test('an existing cache is opened as it is, and one from a newer version is left alone', () => {
  const path = join(directory, 'other.db');
  const first = openCache(path);
  new Cache(first).saveFolders('a', [folder('INBOX')]);
  first.close();
  const second = openCache(path);
  expect(new Cache(second).folders('a')).toHaveLength(1);
  second.exec('PRAGMA user_version = 99');
  second.close();
  expect(() => openCache(path)).toThrow('newer version');
});

test('a failed transaction leaves nothing behind', () => {
  expect(() =>
    transaction(database, () => {
      cache.saveBody(1, new Uint8Array());
      database.exec("INSERT INTO downloads VALUES ('a', 1, 1)");
      throw new Error('stop');
    }),
  ).toThrow('stop');
  expect(cache.downloads('a', 0)).toEqual([]);
});
