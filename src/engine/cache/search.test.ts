import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { SearchQuery } from '../../shared/mail.ts';
import { Indexer, saveText } from '../indexer.ts';
import { Cache, type FolderMessage, type Headers } from './cache.ts';
import { ChangeList } from './changes.ts';
import { openCache, transaction } from './schema.ts';
import { search } from './search.ts';

let directory: string;
let database: DatabaseSync;
let cache: Cache;
let inbox: number;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'mail-search-'));
  database = openCache(join(directory, 'cache.db'));
  cache = new Cache(database);
  const folder = { delimiter: '/', selectable: true };
  cache.saveFolders('a', [
    { ...folder, path: 'INBOX', name: 'INBOX', role: 'inbox' },
    { ...folder, path: 'Archive', name: 'Archive', role: 'archive' },
    { ...folder, path: 'Trash', name: 'Trash', role: 'trash' },
  ]);
  inbox = cache.folders('a').find(({ path }) => path === 'INBOX')?.id ?? 0;
});
afterEach(() => {
  database.close();
  rmSync(directory, { recursive: true });
});

const robin = { name: 'Robin Example', address: 'robin@example.com' };
const message = (uid: number, headers: Partial<Headers> = {}): FolderMessage => ({
  uid,
  flags: ['\\Seen'],
  gmailId: null,
  date: uid * 1000,
  headers: {
    size: 10,
    hasAttachments: false,
    subject: `Mail ${uid}`,
    from: [robin],
    to: [{ name: 'Kim Example', address: 'kim@example.com' }],
    cc: [],
    bcc: [],
    replyTo: [robin],
    sentAt: null,
    messageId: `<${uid}@example.com>`,
    inReplyTo: null,
    references: [],
    ...headers,
  },
});

const find = (text: string, changes: Partial<SearchQuery> = {}) =>
  search(database, { text, offset: 0, limit: 50, ...changes });
const subjects = (text: string) => find(text).messages.map(({ subject }) => subject);

const checkIndex = () => database.exec("INSERT INTO search (search) VALUES ('integrity-check')");

test('every word has to match the beginning of a word, in any part', () => {
  cache.addMessages('a', inbox, [
    message(1, { subject: 'Quarterly report' }),
    message(2, { subject: 'Report of the quarter', cc: [{ name: 'Åsa', address: 'asa@b.test' }] }),
    message(3, { subject: 'Zürich, don’t', bcc: [{ name: '', address: 'li@sub.b.test' }] }),
  ]);
  saveText(database, 1, { body: 'Numbers inside', attachments: 'sales_2025.pdf' });
  expect(subjects('REP quart')).toEqual(['Report of the quarter', 'Quarterly report']);
  expect(subjects('report numb sales robin')).toEqual(['Quarterly report']);
  expect(subjects('2025.pdf')).toEqual(['Quarterly report']);
  expect(subjects('uarter')).toEqual([]);
  expect(subjects('"quarterly rep"')).toEqual(['Quarterly report']);
  expect(subjects('"report quarterly"')).toEqual([]);
  expect(subjects('"report" "quarterly"')).toEqual(['Quarterly report']);
  expect(subjects('zurich')).toEqual(['Zürich, don’t']);
  expect(subjects("ZU\u0308RICH don't")).toEqual(['Zürich, don’t']);
  expect(subjects('ÄSA')).toEqual(['Report of the quarter']);
  expect(find('kim@example.com').total).toBe(3);
  expect(find('example.com').total).toBe(3);
  expect(subjects('b.test')).toEqual(['Zürich, don’t', 'Report of the quarter']);
});

test('from:, to: and subject: limit the word after them', () => {
  cache.addMessages('a', inbox, [
    message(1, { subject: 'About Kim' }),
    message(2, { from: [{ name: 'Kim Example', address: 'kim@example.com' }], to: [robin] }),
    message(3, { to: [], cc: [robin] }),
    message(4, { to: [], bcc: [robin] }),
  ]);
  expect(subjects('from:kim')).toEqual(['Mail 2']);
  expect(subjects('to:robin')).toEqual(['Mail 4', 'Mail 3', 'Mail 2']);
  expect(subjects('Subject: KIM')).toEqual(['About Kim']);
  expect(subjects('to:"kim example" about')).toEqual(['About Kim']);
  expect(subjects('from:"kim example')).toEqual(['Mail 2']);
  expect(subjects('from:robin@example.com to:')).toEqual(['Mail 4', 'Mail 3', 'About Kim']);
});

test('nothing that can be typed is an error or a command', () => {
  cache.addMessages('a', inbox, [message(1, { subject: 'Re: near or not and body' })]);
  for (const text of [
    'near',
    'not',
    'NEAR( re body)',
    're*',
    '*re',
    're NOT',
    'AND OR',
    '-re',
    're - * body',
    '+re ^re',
    '(re',
    '{re}: body',
    '"re',
    '"re"near"',
    '""re""',
    're:near',
    'near:',
    're\0near',
    'from: "" re',
    "re'; --",
    'near \ud800',
    `${'not '.repeat(100_000)}`,
    `"${'\0'.repeat(500)}re`,
  ]) {
    expect(find(text).total, JSON.stringify(text.slice(0, 40))).toBe(1);
  }
  // Read as words, and these are not in the message.
  for (const text of ['subject : robin', 'body:near', 'NEAR( re absent)', 'near NOT absent']) {
    expect(find(text).total, text).toBe(0);
  }
  for (const text of ['', ' ', '"', '""', '*', '-', '...', '():^', 'from:', 'to:""', '\0', '🙂']) {
    expect(find(text), JSON.stringify(text)).toEqual({ total: 0, messages: [] });
  }
  const long = Array.from({ length: 50_000 }, (_, index) => `word${index}`).join(' ');
  for (const text of [long, `"${long}"`, 'a.b,'.repeat(100_000), '"'.repeat(100_001)]) {
    expect(find(text).total).toBe(0);
  }
});

test('Trash is searched only when it is asked for, and an account only when it is meant', () => {
  const trash = cache.folders('a').find(({ path }) => path === 'Trash')?.id ?? 0;
  cache.addMessages('a', inbox, [message(1), message(2, { subject: 'Marked' })]);
  cache.saveFlags(inbox, [{ uid: 2, flags: ['\\Deleted'] }]);
  cache.addMessages('a', trash, [message(3)]);
  cache.saveFolders('b', [
    { path: 'INBOX', name: 'INBOX', delimiter: '/', role: 'inbox', selectable: true },
  ]);
  cache.addMessages('b', cache.folders('b')[0]?.id ?? 0, [message(4)]);
  expect(find('robin').messages.map(({ account, folders }) => [account, folders])).toEqual([
    ['b', ['INBOX']],
    ['a', ['INBOX']],
  ]);
  expect(find('robin', { account: 'a' }).total).toBe(1);
  expect(find('robin', { folder: 'INBOX' }).total).toBe(2);
  expect(find('robin', { account: 'a', folder: 'Trash' }).messages).toMatchObject([
    { subject: 'Mail 3', folders: ['Trash'] },
  ]);
  expect(find('robin', { account: 'a', folder: 'Gone' }).total).toBe(0);
  expect(find('marked').total).toBe(0);
});

test('a part of the results still says how many there are', () => {
  cache.addMessages('a', inbox, [message(1), message(2), message(3)]);
  const part = (offset: number, limit: number) => {
    const { total, messages } = find('mail', { offset, limit });
    return [total, ...messages.map(({ subject }) => subject)];
  };
  expect(part(0, 2)).toEqual([3, 'Mail 3', 'Mail 2']);
  expect(part(2, 2)).toEqual([3, 'Mail 1']);
  expect(part(9, 2)).toEqual([3]);
  expect(part(0, 0)).toEqual([3]);
});

const waiting = () => database.prepare('SELECT * FROM unindexed_bodies').all().length;
async function indexAll(): Promise<void> {
  const indexer = new Indexer(database);
  indexer.wake();
  while (waiting() > 0) await new Promise((resolve) => setImmediate(resolve));
  await indexer.stop();
}

test('a message that cannot be parsed is tried once and found by its headers', async () => {
  cache.addMessages('a', inbox, [message(1), message(2)]);
  const cut = '--cut\r\n\r\n'.repeat(10_001);
  cache.saveBody(1, Buffer.from(`Content-Type: multipart/mixed; boundary=cut\r\n\r\n${cut}`));
  cache.saveBody(2, Buffer.from('\r\nBefore\0 after'));
  await indexAll();
  expect(subjects('mail')).toEqual(['Mail 2', 'Mail 1']);
  expect(subjects('after')).toEqual(['Mail 2']);
});

test('one huge message does not fill the index', async () => {
  cache.addMessages('a', inbox, [message(1)]);
  cache.saveBody(1, Buffer.from(`\r\nfirst ${'word '.repeat(50_000)}last`));
  await indexAll();
  expect(subjects('first word')).toEqual(['Mail 1']);
  expect(subjects('last')).toEqual([]);
});

test('an index that cannot be written stops nothing, and the message is indexed later', async () => {
  cache.addMessages('a', inbox, [message(1)]);
  database.exec(`
    CREATE TRIGGER full BEFORE DELETE ON unindexed_bodies BEGIN SELECT RAISE(ABORT, 'full'); END`);
  const indexer = new Indexer(database);
  cache.saveBody(1, Buffer.from('\r\nLater'));
  indexer.wake();
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  expect(subjects('later')).toEqual([]);
  expect(waiting()).toBe(1);
  database.exec('DROP TRIGGER full');
  indexer.wake();
  while (waiting() > 0) await new Promise((resolve) => setImmediate(resolve));
  expect(subjects('later')).toEqual(['Mail 1']);
  await indexer.stop();
});

test('the index stays sound and without leftovers through many insertions and deletions', () => {
  for (let round = 0; round < 10; round += 1) {
    const uids = Array.from({ length: 300 }, (_, index) => round * 300 + index + 1);
    cache.addMessages(
      'a',
      inbox,
      uids.map((uid) => message(uid)),
    );
    const ids = find('mail', { limit: 5000 }).messages.map(({ id }) => id);
    for (const id of ids) saveText(database, id, { body: `Round ${round}`, attachments: '' });
    cache.removeUids(
      inbox,
      uids.filter((uid) => uid % 3 > 0),
    );
    cache.dropHomeless('a');
  }
  checkIndex();
  expect(find('round').total).toBe(1000);
  const rows = (table: string, id: string) =>
    database.prepare(`SELECT ${id} AS id FROM ${table} ORDER BY id`).all();
  expect(rows('search', 'rowid')).toEqual(rows('messages', 'id'));
  cache.removeUids(inbox, cache.uids(inbox));
  cache.dropHomeless('a');
  checkIndex();
  expect(rows('search', 'rowid')).toEqual([]);
}, 30_000);

test('50,000 messages are searched in under 100 ms, or 300 ms for a word in all of them', () => {
  const vocabulary = Array.from({ length: 20_000 }, (_, index) =>
    ((index * 7_919_993) % 11_881_376)
      .toString(26)
      .replace(/\d/g, (digit) => 'qrstuvwxyz'[+digit] ?? ''),
  );
  // Few words are frequent and most are rare, as in a language.
  let state = 1;
  const word = () => {
    state = (state * 48_271) % 2_147_483_647;
    return vocabulary[Math.floor(vocabulary.length ** (state / 2_147_483_647)) - 1];
  };
  for (let start = 0; start < 50_000; start += 1000) {
    const uids = Array.from({ length: 1000 }, (_, index) => start + index + 1);
    cache.addMessages(
      'a',
      inbox,
      uids.map((uid) => message(uid)),
    );
    transaction(database, () => {
      for (const id of uids) {
        const text = Array.from({ length: 200 }, word).join(' ');
        const body = `${text} Regards ${id % 1000 === 0 ? 'Zeppelin' : ''}`;
        saveText(database, id, { body, attachments: '' });
      }
    });
  }
  const changes = new ChangeList(database);
  const moved = Array.from({ length: 500 }, (_, index) => changes.look(index * 100 + 50));
  changes.add(
    'a',
    moved.flatMap((seen) =>
      seen
        ? {
            action: 'move',
            kind: 'move',
            flag: null,
            path: 'INBOX',
            target: 'Archive',
            message: seen,
          }
        : [],
    ),
  );

  const time = (text: string, folder: string | undefined, total: number) => {
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      const results = find(text, folder ? { folder } : {});
      const milliseconds = performance.now() - start;
      expect(results.total).toBe(total);
      expect(results.messages).toHaveLength(Math.min(50, total));
      return milliseconds;
    });
    // The median, because another program can take the processor at any moment.
    return times.sort((a, b) => a - b)[2];
  };
  expect(time('zeppelin', undefined, 50)).toBeLessThan(100);
  expect(time('regards', undefined, 50_000)).toBeLessThan(300);
  expect(time('regards', 'INBOX', 49_500)).toBeLessThan(300);
  expect(time('r', 'Archive', 500)).toBeLessThan(300);
}, 120_000);
