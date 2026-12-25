import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { allAccounts, type ListQuery } from '../../shared/lists.ts';
import type { FolderRole } from '../../shared/mail.ts';
import { Cache, type FolderMessage } from './cache.ts';
import { ChangeList } from './changes.ts';
import { countFlagged, placesToFile, readConversation, readList, readRows } from './lists.ts';
import { openCache } from './schema.ts';

let directory: string;
let database: DatabaseSync;
let cache: Cache;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'mail-lists-'));
  database = openCache(join(directory, 'cache.db'));
  cache = new Cache(database);
  const roles: Record<string, FolderRole | null> = {
    ...{ INBOX: 'inbox', Work: null, Sent: 'sent', Trash: 'trash', All: 'all', Starred: 'flagged' },
  };
  for (const account of ['a', 'b']) {
    cache.saveFolders(
      account,
      Object.entries(roles).map(([path, role]) => ({
        ...{ path, name: path, delimiter: '/', role, selectable: true },
      })),
    );
  }
});
afterEach(() => {
  database.close();
  rmSync(directory, { recursive: true });
});

interface Mail {
  subject: string;
  date: number;
  flags?: string[];
  gmailId?: string;
  answers?: string;
  from?: string;
  hasAttachments?: boolean;
}

const folderId = (account: string, path: string) =>
  cache.folders(account).find((one) => one.path === path)?.id ?? 0;

function add(account: string, path: string, mails: readonly Mail[]): void {
  const id = folderId(account, path);
  const first = (cache.uids(id).at(-1) ?? 0) + 1;
  cache.addMessages(
    account,
    id,
    mails.map(
      ({ subject, date, flags = ['\\Seen'], gmailId, answers, from, hasAttachments }, index) =>
        ({
          ...{ uid: first + index, flags, gmailId: gmailId ?? null, date },
          headers: {
            ...{ size: 1, hasAttachments: hasAttachments ?? false, subject, sentAt: null },
            from: [{ name: from ?? '', address: `${from ?? 'robin'}@example.com` }],
            ...{ to: [], cc: [], bcc: [], replyTo: [] },
            messageId: `<${subject}@example.com>`,
            inReplyTo: null,
            references: answers === undefined ? [] : [`<${answers}@example.com>`],
          },
        }) satisfies FolderMessage,
    ),
  );
}

const query = (changes: Partial<ListQuery>): ListQuery => ({
  ...{ account: 'a', folder: 'INBOX', text: null, isEverywhere: false, found: [] },
  ...{ isByConversation: false, filters: [], kept: [] },
  ...changes,
});

const list = (changes: Partial<ListQuery>) => readList(database, query(changes));
const rows = (changes: Partial<ListQuery>) =>
  readRows(
    database,
    list(changes).map((row) => [row].flat()),
  );
const subjects = (changes: Partial<ListQuery>) => rows(changes).map(({ subject }) => subject);
const everyone = (folder: string) => ({ account: allAccounts, folder });

test('a mailbox of all accounts has the mail of each, newest first and each message once', () => {
  add('a', 'INBOX', [
    { subject: 'a1', date: 1, flags: ['\\Flagged'], gmailId: '7' },
    { subject: 'a3', date: 3, gmailId: '8' },
  ]);
  for (const path of ['Work', 'All', 'Starred']) {
    add('a', path, [{ subject: 'a1', date: 1, flags: ['\\Flagged'], gmailId: '7' }]);
  }
  add('b', 'INBOX', [{ subject: 'b2', date: 2 }]);
  add('b', 'Work', [{ subject: 'b4', date: 4, flags: ['\\Flagged', '\\Seen'] }]);
  add('b', 'Trash', [{ subject: 'b5', date: 5, flags: ['\\Flagged'] }]);
  add('b', 'Sent', [{ subject: 'b6', date: 6 }]);
  expect(subjects(everyone('inbox'))).toEqual(['a3', 'b2', 'a1']);
  // Not what was thrown away.
  expect(subjects(everyone('flagged'))).toEqual(['b4', 'a1']);
  expect(countFlagged(database)).toBe(2);
  expect(subjects(everyone('sent'))).toEqual(['b6']);
  expect(rows(everyone('flagged')).map(({ account }) => account)).toEqual(['b', 'a']);
});

test('a changed flag shows in the mailbox of all flagged messages at once', () => {
  add('a', 'INBOX', [
    { subject: 'one', date: 1, flags: ['\\Flagged'] },
    { subject: 'two', date: 2 },
  ]);
  const changes = new ChangeList(database);
  const [two = 0, one = 0] = list({}).flat();
  for (const [id, kind] of [
    [one, 'remove-flag'],
    [two, 'add-flag'],
  ] as const) {
    const message = changes.look(id);
    if (!message) throw new Error('There is no such message');
    const step = { kind, flag: '\\Flagged', path: 'INBOX', target: null };
    changes.add('a', [{ ...step, action: 'flag', message }]);
  }
  expect(subjects(everyone('flagged'))).toEqual(['two']);
  expect(countFlagged(database)).toBe(1);
});

test('a conversation is one row with the people and marks of all its messages', () => {
  add('a', 'INBOX', [
    { subject: 'one', date: 1, from: 'Robin', flags: [], hasAttachments: true },
    { subject: 'other', date: 2 },
    { subject: 'two', date: 3, answers: 'one', from: 'Kim', flags: ['\\Seen', '\\Flagged'] },
    { subject: 'three', date: 4, answers: 'one', from: 'Robin' },
  ]);
  const [first, second] = rows({ isByConversation: true });
  expect(first).toMatchObject({
    ...{ subject: 'three', count: 3, size: 3, folders: ['INBOX'] },
    ...{ unread: true, flagged: true, hasAttachments: true },
  });
  expect(first?.from.map(({ name }) => name)).toEqual(['Robin', 'Kim']);
  expect(second).toMatchObject({ subject: 'other', count: 1, unread: false });
});

test('filters are about the whole row, and two have to be true together', () => {
  add('a', 'INBOX', [
    { subject: 'one', date: 1, flags: [] },
    { subject: 'two', date: 2, answers: 'one', flags: ['\\Seen', '\\Flagged'] },
    { subject: 'read', date: 3, hasAttachments: true },
    { subject: 'unread', date: 4, flags: [] },
  ]);
  const isByConversation = true;
  expect(subjects({ filters: ['unread'] })).toEqual(['unread', 'one']);
  expect(subjects({ filters: ['unread', 'flagged'] })).toEqual([]);
  expect(subjects({ filters: ['unread', 'flagged'], isByConversation })).toEqual(['two']);
  expect(rows({ filters: ['unread', 'flagged'], isByConversation })[0]?.count).toBe(2);
  expect(subjects({ filters: ['attachments'] })).toEqual(['read']);
  const kept = [list({ filters: ['attachments'] })[0] as number];
  expect(subjects({ filters: ['unread'], kept })).toEqual(['unread', 'read', 'one']);
});

test('a search finds in the folder, everywhere, and what the servers have found', () => {
  add('a', 'INBOX', [
    { subject: 'plan one', date: 1 },
    { subject: 'other', date: 4 },
  ]);
  add('a', 'Trash', [{ subject: 'plan two', date: 2 }]);
  add('b', 'Work', [{ subject: 'plan three', date: 3, flags: [] }]);
  const [other = 0] = list({}).flat();
  expect(subjects({ text: 'plan' })).toEqual(['plan one']);
  expect(subjects({ text: 'plan', isEverywhere: true })).toEqual(['plan three', 'plan one']);
  expect(subjects({ text: 'plan', found: [other] })).toEqual(['other', 'plan one']);
  expect(subjects({ text: 'plan', isEverywhere: true, filters: ['unread'] })).toEqual([
    'plan three',
  ]);
  expect(subjects({ text: '  ', found: [other] })).toEqual([]);
  expect(subjects({ ...everyone('flagged'), text: 'plan' })).toEqual([]);
});

test('a message is filed from the folder of the list, or from where it says the most', () => {
  add('a', 'INBOX', [{ subject: 'one', date: 1, gmailId: '7', flags: ['\\Flagged'] }]);
  for (const path of ['Work', 'All', 'Starred']) {
    add('a', path, [{ subject: 'one', date: 1, gmailId: '7', flags: ['\\Flagged'] }]);
  }
  add('a', 'All', [{ subject: 'two', date: 2, gmailId: '8' }]);
  add('b', 'INBOX', [{ subject: 'three', date: 3 }]);
  const [three = 0, one = 0] = list(everyone('inbox')).flat();
  const [two = 0] = list({ folder: 'All' }).flat();
  const places = (changes: Partial<ListQuery>, ids: number[]) =>
    placesToFile(database, query(changes), ids);
  expect(places(everyone('inbox'), [three, one])).toEqual([
    { account: 'b', folder: 'INBOX', ids: [three] },
    { account: 'a', folder: 'INBOX', ids: [one] },
  ]);
  // It is in no Inbox any more, and nothing is done with it somewhere else instead.
  expect(places(everyone('inbox'), [two])).toEqual([]);
  expect(places(everyone('flagged'), [one])).toEqual([
    { account: 'a', folder: 'INBOX', ids: [one] },
  ]);
  expect(places({ isEverywhere: true }, [two])).toEqual([
    { account: 'a', folder: 'All', ids: [two] },
  ]);
  expect(places({ folder: 'Work' }, [one])).toEqual([{ account: 'a', folder: 'Work', ids: [one] }]);
});

test('the pane has the messages of the row and those in Sent, oldest first', () => {
  add('a', 'INBOX', [
    { subject: 'one', date: 1 },
    { subject: 'three', date: 3, answers: 'one' },
    { subject: 'to myself', date: 5, answers: 'one' },
  ]);
  add('a', 'Sent', [
    { subject: 'two', date: 2, answers: 'one' },
    { subject: 'to myself', date: 5, answers: 'one' },
    { subject: 'other', date: 6 },
  ]);
  add('a', 'Trash', [{ subject: 'four', date: 4, answers: 'one' }]);
  add('b', 'Sent', [{ subject: 'five', date: 5, answers: 'one' }]);
  const ids = [list({ isByConversation: true })[0] ?? []].flat();
  const messages = readConversation(database, query({}), ids);
  expect(messages.map((one) => [one.subject, one.folder, one.isContext])).toEqual([
    ['one', 'INBOX', false],
    ['two', 'Sent', true],
    ['three', 'INBOX', false],
    ['to myself', 'INBOX', false],
  ]);
});

test('100,000 messages of two accounts are listed in under 150 ms, by conversation too', () => {
  for (const account of ['a', 'b']) {
    add(
      account,
      'INBOX',
      Array.from({ length: 50_000 }, (_, index) => ({
        subject: `${index}`,
        date: index * 2 + Number(account === 'b'),
        ...(index % 3 === 0 ? {} : { answers: `${index - (index % 3)}` }),
      })),
    );
  }
  for (const isByConversation of [false, true]) {
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      const listed = list({ ...everyone('inbox'), isByConversation });
      const time = performance.now() - start;
      expect(listed.flat()).toHaveLength(100_000);
      return time;
    });
    // The median, because another program can take the processor at any moment.
    expect(times.sort((a, b) => a - b)[2]).toBeLessThan(150);
  }
}, 60_000);
