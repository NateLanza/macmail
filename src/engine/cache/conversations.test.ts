import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { ListQuery } from '../../shared/lists.ts';
import { forgetMail } from '../forgetMail.ts';
import { Cache, type FolderMessage } from './cache.ts';
import { conversationKeys } from './conversations.ts';
import { readList, readRows } from './lists.ts';
import { openCache } from './schema.ts';

let directory: string;
let database: DatabaseSync;
let cache: Cache;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'mail-conversations-'));
  database = openCache(join(directory, 'cache.db'));
  cache = new Cache(database);
  addAccount('a');
});
afterEach(() => {
  database.close();
  rmSync(directory, { recursive: true });
});

const addAccount = (account: string) =>
  cache.saveFolders(account, [
    { path: 'INBOX', name: 'INBOX', delimiter: '/', role: 'inbox', selectable: true },
  ]);

interface Mail {
  /** Also the name that the tests know it by. */
  id: string;
  references?: string[];
  inReplyTo?: string;
  threadId?: string;
  subject?: string;
}

let uid = 0;
function toMessage({ id, references = [], inReplyTo, threadId, subject = id }: Mail) {
  uid += 1;
  return {
    uid,
    flags: [],
    gmailId: threadId === undefined ? null : `${uid}`,
    threadId: threadId ?? null,
    date: uid,
    headers: {
      ...{ size: 1, hasAttachments: false, subject, sentAt: null },
      ...{ from: [], to: [], cc: [], bcc: [], replyTo: [] },
      messageId: `<${id}>`,
      inReplyTo: inReplyTo === undefined ? null : `<${inReplyTo}>`,
      references: references.map((one) => `<${one}>`),
    },
  } satisfies FolderMessage;
}

const folderId = (account: string) => cache.folders(account)[0]?.id ?? 0;

/** One at a time, as mail arrives, or all together. */
function add(mails: readonly Mail[], account = 'a'): void {
  cache.addMessages(account, folderId(account), mails.map(toMessage));
}

const query: ListQuery = {
  ...{ account: 'a', folder: 'INBOX', text: null, isEverywhere: false, found: [] },
  ...{ isByConversation: true, filters: [], kept: [] },
};

/** Which messages are together, whatever the order of the list. */
function together(account = 'a'): string[] {
  const rows = readList(database, { ...query, account }).map((row) => [row].flat());
  const names = new Map(
    readRows(
      database,
      rows.flat().map((id) => [id]),
    ).map(({ id, subject }) => [id, subject]),
  );
  return rows
    .map((row) =>
      row
        .map((id) => names.get(id))
        .sort()
        .join(' '),
    )
    .sort();
}

/** The same numbers in every run, so that a failure can be looked at. */
function randomNumbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

function shuffled<T>(list: readonly T[], random: () => number): T[] {
  const left = [...list];
  const result: T[] = [];
  while (left.length > 0) result.push(...left.splice(Math.floor(random() * left.length), 1));
  return result;
}

test('the same mail gives the same conversations in every order of arrival', () => {
  const mails: Mail[] = [
    // A conversation with two branches, of which one names only what it answers.
    { id: 'a1' },
    { id: 'a2', inReplyTo: 'a1', references: ['a1'] },
    { id: 'a3', inReplyTo: 'a2', references: ['a1', 'a2'] },
    { id: 'a4', inReplyTo: 'a2' },
    // The message that both answer never comes.
    { id: 'b1', references: ['gone'] },
    { id: 'b2', inReplyTo: 'gone' },
    // One that joins two others.
    { id: 'c1' },
    { id: 'c2' },
    { id: 'c3', inReplyTo: 'c1', references: ['c2'] },
    { id: 'd1' },
  ];
  const wanted = ['a1 a2 a3 a4', 'b1 b2', 'c1 c2 c3', 'd1'];
  const random = randomNumbers(7);
  for (let round = 0; round < 100; round += 1) {
    const account = `account ${round}`;
    addAccount(account);
    for (const mail of shuffled(mails, random)) add([mail], account);
    expect(together(account)).toEqual(wanted);
  }
});

test('the subject alone joins nothing, and neither does another account', () => {
  addAccount('b');
  add([{ id: 'one', subject: 'Plans' }]);
  add([{ id: 'two', subject: 'Plans' }]);
  expect(together()).toEqual(['Plans', 'Plans']);
  add([{ id: 'one', subject: 'Plans', references: ['two'] }], 'b');
  expect(together()).toEqual(['Plans', 'Plans']);
  expect(together('b')).toEqual(['Plans']);
});

test('where Gmail says what belongs together, nothing else counts', () => {
  add([
    { id: 'one', threadId: '7' },
    { id: 'two', threadId: '7' },
    { id: 'three', threadId: '8', inReplyTo: 'one', references: ['one'] },
  ]);
  expect(together()).toEqual(['one two', 'three']);
});

test('a chain that comes back to itself is one conversation', () => {
  add([
    { id: 'self', inReplyTo: 'self', references: ['self', 'self'] },
    { id: 'x', inReplyTo: 'z' },
    { id: 'y', inReplyTo: 'x' },
    { id: 'z', inReplyTo: 'y' },
  ]);
  expect(together()).toEqual(['self', 'x y z']);
});

test('a chain of 10,000 messages is one conversation, in any order and quickly', () => {
  const names = Array.from({ length: 10_000 }, (_, index) => `m${index}`);
  const mails = names.map((id, index): Mail => {
    const before = names.slice(Math.max(0, index - 100), index);
    return index === 0 ? { id } : { id, inReplyTo: names[index - 1] ?? '', references: before };
  });
  const start = performance.now();
  add(shuffled(mails, randomNumbers(3)));
  expect(readList(database, query).map((row) => [row].flat().length)).toEqual([10_000]);
  // It takes about two seconds. Looking at every message for each other one takes many minutes.
  expect(performance.now() - start).toBeLessThan(20_000);
}, 30_000);

test('of many references the first and the newest count, and an endless ID does not', () => {
  const references = Array.from({ length: 10_000 }, (_, index) => `<r${index}>`);
  const keys = conversationKeys({ messageId: '<own>', inReplyTo: 'Your mail <r9999>', references });
  expect(keys).toHaveLength(22);
  expect(keys.slice(0, 4)).toEqual(['<own>', '<r9999>', '<r0>', '<r9980>']);
  const messageId = `<${'x'.repeat(2_000)}>`;
  expect(conversationKeys({ messageId, inReplyTo: null, references: [] })).toEqual([]);
});

test('what is gone leaves nothing behind that could join others', () => {
  add([{ id: 'one' }, { id: 'two', references: ['one'] }, { id: 'three' }]);
  const count = (table: string) =>
    database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count;
  expect(count('conversation_keys')).toBe(3);
  const [first = 0, second = 0] = cache.uids(folderId('a'));
  cache.removeUids(folderId('a'), [first]);
  cache.dropHomeless('a');
  expect(together()).toEqual(['three', 'two']);
  expect(count('conversation_keys')).toBe(3);
  cache.removeUids(folderId('a'), [second]);
  cache.dropHomeless('a');
  expect(count('conversation_keys')).toBe(1);
  forgetMail(database, 'a');
  expect([count('conversation_keys'), count('conversation_members')]).toEqual([0, 0]);
});

test.each([1, 2])('mail in a cache of version %i has what later versions know of it', (version) => {
  add([{ id: 'one' }, { id: 'two', references: ['one'] }, { id: 'three' }]);
  const path = join(directory, 'cache.db');
  // Version 1 had no conversations, and before version 3 nobody counted people.
  if (version === 1) {
    database.exec(`
      DROP TABLE conversation_members;
      DROP TABLE conversation_keys;
      DROP INDEX placements_flagged;
      DROP INDEX messages_with_attachments`);
  }
  database.exec(`
    DROP TRIGGER place_added;
    DROP TABLE uncounted;
    DROP TABLE people;
    ALTER TABLE messages DROP COLUMN is_bulk;
    ALTER TABLE messages DROP COLUMN counted;
    PRAGMA user_version = ${version}`);
  database.close();
  database = openCache(path);
  cache = new Cache(database);
  expect(together()).toEqual(['one two', 'three']);
  expect(database.prepare('SELECT COUNT(*) AS count FROM uncounted').get()?.count).toBe(3);
});
