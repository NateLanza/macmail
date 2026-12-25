import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Cache, type FolderMessage, type FolderState } from './cache.ts';
import { ChangeList, type NewChange } from './changes.ts';
import { openCache } from './schema.ts';
import { readFolders, readIds, readPage } from './views.ts';

let directory: string;
let database: DatabaseSync;
let cache: Cache;
let changes: ChangeList;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'mail-cache-'));
  database = openCache(join(directory, 'cache.db'));
  cache = new Cache(database);
  changes = new ChangeList(database);
});
afterEach(() => {
  database.close();
  rmSync(directory, { recursive: true });
});

const message = (uid: number, flags = ['\\Seen']): FolderMessage => ({
  uid,
  flags,
  gmailId: null,
  date: uid * 1000,
  headers: {
    size: 10,
    hasAttachments: false,
    subject: `Mail ${uid}`,
    from: [],
    to: [],
    cc: [],
    bcc: [],
    replyTo: [],
    sentAt: null,
    messageId: `<${uid}@example.com>`,
    inReplyTo: null,
    references: [],
  },
});

const state = (count: number, unread = 0): FolderState => ({
  uidValidity: 1,
  uidNext: count + 1,
  highestModseq: null,
  total: count,
  unread,
});

function fill(messages: FolderMessage[]): void {
  const folders = ['INBOX', 'Archive'].map((path) => ({
    path,
    name: path,
    delimiter: '/',
    role: null,
    selectable: true,
  }));
  cache.saveFolders('a', folders);
  const id = cache.folders('a').find(({ path }) => path === 'INBOX')?.id ?? 0;
  cache.addMessages('a', id, messages);
  const unread = messages.filter(({ flags }) => ![...flags].includes('\\Seen')).length;
  cache.saveState(id, state(messages.length, unread));
}

/** A change to every message that it is asked for, as the user sees them now. */
function change(ids: readonly number[], step: Pick<NewChange, 'kind' | 'flag' | 'target'>): void {
  const planned = ids.flatMap((id) => {
    const seen = changes.look(id);
    return seen ? { action: 'move' as const, path: 'INBOX', message: seen, ...step } : [];
  });
  changes.add('a', planned);
}

const page = (path: string, offset = 0, limit = 1000) =>
  readPage(database, 'a', path, offset, limit);

test('a page from the middle of 50,000 messages takes under 20 ms with 500 waiting changes', () => {
  fill(Array.from({ length: 50_000 }, (_, index) => message(index + 1)));
  // Spread over the whole folder, before the page as well as in it.
  const ids = page('INBOX', 0, 50_000).messages.map(({ id }) => id);
  const oneIn200 = (first: number) => ids.filter((_, index) => index % 200 === first);
  change(oneIn200(0), { kind: 'move', flag: null, target: 'Archive' });
  change(oneIn200(100), { kind: 'add-flag', flag: '\\Flagged', target: null });
  expect(changes.next('a')).toHaveLength(250);

  const times = Array.from({ length: 5 }, (_, index) => {
    const start = performance.now();
    const { total, messages } = page('INBOX', 25_000 + index, 200);
    const time = performance.now() - start;
    expect(total).toBe(49_750);
    expect(messages).toHaveLength(200);
    expect(messages.some(({ flagged }) => flagged)).toBe(true);
    return time;
  });
  // The median, because another program can take the processor at any moment.
  expect(times.sort((a, b) => a - b)[2]).toBeLessThan(20);
}, 20_000);

test('the ids of 50,000 messages come quickly and in the order of the pages', () => {
  // Several with the same date, which only their numbers put in order.
  const all = Array.from({ length: 50_000 }, (_, index) => ({
    ...message(index + 1, index % 7 === 0 ? ['\\Deleted'] : []),
    date: Math.floor(index / 3) * 1_000,
  }));
  fill(all);
  const ids = page('INBOX', 0, 50_000).messages.map(({ id }) => id);
  const oneIn200 = ids.filter((_, index) => index % 200 === 0);
  change(oneIn200, { kind: 'move', flag: null, target: 'Archive' });
  change(oneIn200.slice(0, 50), { kind: 'move', flag: null, target: 'INBOX' });
  for (const path of ['INBOX', 'Archive']) {
    const { total, messages } = page(path, 0, 50_000);
    expect(messages.length).toBeGreaterThan(100);
    expect(messages).toHaveLength(total);
    expect(readIds(database, 'a', path)).toEqual(messages.map(({ id }) => id));
  }
  const times = Array.from({ length: 5 }, () => {
    const start = performance.now();
    readIds(database, 'a', 'INBOX');
    return performance.now() - start;
  });
  // The window waits for it at every change to a folder.
  expect(times.sort((a, b) => a - b)[2]).toBeLessThan(200);
}, 20_000);

test('messages marked as deleted are neither shown nor counted', () => {
  fill([message(1), message(2, ['\\Deleted']), message(3, []), message(4, ['\\Seen'])]);
  expect(page('INBOX').messages.map(({ subject }) => subject)).toEqual([
    'Mail 4',
    'Mail 3',
    'Mail 1',
  ]);
  expect(readFolders(database, 'a').find(({ path }) => path === 'INBOX')).toMatchObject({
    total: 3,
    unread: 1,
  });
});

test('a waiting change outlives the rows of its message and of its folder', () => {
  fill([message(1), message(2)]);
  const [id = 0] = page('INBOX').messages.map((one) => one.id);
  change([id], { kind: 'move', flag: null, target: 'Archive' });
  cache.saveFolders('a', []);
  cache.dropHomeless('a');
  expect(changes.read(changes.next('a'))).toMatchObject([
    { path: 'INBOX', uid: 2, uidValidity: 1, headerId: '<2@example.com>', target: 'Archive' },
  ]);
});
