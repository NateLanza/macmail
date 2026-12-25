import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { FolderRole } from '../shared/mail.ts';
import { Cache, type FolderMessage, type Headers } from './cache/cache.ts';
import { openCache } from './cache/schema.ts';
import { readNumberPragma } from './database.ts';
import { forgetMail } from './forgetMail.ts';
import { People } from './people.ts';

const day = 86_400_000;
const now = Date.UTC(2026, 5, 1);

let database: ReturnType<typeof openCache>;
let cache: Cache;
let people: People;
let forgotten: Map<string, number>;
let nextUid = 1;

beforeEach(() => {
  database = openCache(':memory:');
  cache = new Cache(database);
  forgotten = new Map();
  people = new People({
    database,
    forgotten: () => forgotten,
    own: () => ['Me@example.com'],
  });
  const folder = (path: string, role: FolderRole | null) => ({
    ...{ path, name: path, delimiter: '/', role, selectable: true },
  });
  cache.saveFolders('a', [
    folder('INBOX', 'inbox'),
    folder('Sent', 'sent'),
    folder('Drafts', 'drafts'),
    folder('Junk', 'junk'),
    folder('All', 'all'),
  ]);
});
afterEach(async () => {
  await people.stop();
  database.close();
});

const person = (text: string) => {
  const [, name = '', address = text] = /^(.*) <(.*)>$/.exec(text) ?? [];
  return { name, address };
};

function mail(from: string, to: string[], ago: number, more: Partial<Headers> = {}): FolderMessage {
  const headers: Headers = {
    ...{ size: 1, hasAttachments: false, subject: '', cc: [], bcc: [], replyTo: [] },
    ...{ sentAt: null, messageId: null, inReplyTo: null, references: [] },
    ...{ from: [person(from)], to: to.map(person), ...more },
  };
  return { uid: nextUid++, flags: [], gmailId: null, date: now - ago * day, headers };
}

function add(path: string, messages: FolderMessage[]): void {
  const id = cache.folders('a').find((one) => one.path === path)?.id ?? 0;
  cache.addMessages('a', id, messages);
}

async function suggest(typed: string): Promise<string[]> {
  people.wake();
  await expect
    .poll(() => database.prepare('SELECT COUNT(*) AS count FROM uncounted').get()?.count)
    .toBe(0);
  return people
    .suggest(typed)
    .map(({ name, address }) => (name ? `${name} <${address}>` : address));
}

const me = 'Me <me@example.com>';

test('finds people by the beginning of any part of the name or the address', async () => {
  add('INBOX', [
    mail('Kim Müller-Lee <k.sommer@mail.example.com>', [me], 1),
    mail('robin@example.org', [me], 2),
  ]);
  const kim = 'Kim Müller-Lee <k.sommer@mail.example.com>';
  for (const typed of ['k', 'KIM', 'mull', 'Mül', 'lee', 'kim m', 'som', 'k.som', 'mail', '"Kim']) {
    expect([typed, await suggest(typed)]).toEqual([typed, [kim]]);
  }
  expect(await suggest('exam')).toEqual([kim, 'robin@example.org']);
  for (const typed of ['im', 'ommer', 'x', '%', '', ' ']) expect(await suggest(typed)).toEqual([]);
});

test('puts those first whom the user has written to, then the recent and frequent ones', async () => {
  add('INBOX', [
    mail('Pat New <pat.new@example.com>', [me], 0),
    mail('Pat Old <pat.old@example.com>', [me], 60),
    ...Array.from({ length: 5 }, () => mail('Pat Often <pat.often@example.com>', [me], 3)),
  ]);
  add('Sent', [
    mail(me, ['Pat Once <pat.once@example.com>'], 200),
    mail(me, ['pat.cc@example.com'], 100, {
      cc: [person('Pat Copy <pat.copy@example.com>')],
      bcc: [person('pat.hidden@example.com')],
    }),
    mail(me, ['Pat Copy <PAT.copy@example.com>'], 99),
  ]);
  expect(await suggest('pat')).toEqual([
    'Pat Copy <PAT.copy@example.com>',
    'pat.cc@example.com',
    'pat.hidden@example.com',
    'Pat Once <pat.once@example.com>',
    'Pat Often <pat.often@example.com>',
    'Pat New <pat.new@example.com>',
    'Pat Old <pat.old@example.com>',
  ]);
  expect(await suggest('me')).toEqual([]);
  add(
    'INBOX',
    Array.from({ length: 20 }, (_, at) => mail(`pat${at}@example.com`, [me], at)),
  );
  expect(await suggest('pat')).toHaveLength(8);
});

test('leaves out bulk senders to whom the user never wrote', async () => {
  const list = { isBulk: true };
  add('INBOX', [
    mail('Shop <offers@shop.example>', [me], 1, list),
    mail('Shop <no-reply@shop.example>', [me], 1),
    mail('Shop <orders.noreply+7@shop.example>', [me], 1),
    mail('Shop <DoNotReply2@shop.example>', [me], 1),
    mail('Shop <replies@shop.example>', [me], 1),
    mail('Shop Club <club@shop.example>', [me], 1, list),
  ]);
  add('Sent', [mail(me, ['Shop Club <club@shop.example>'], 30)]);
  expect(await suggest('shop')).toEqual([
    'Shop Club <club@shop.example>',
    'Shop <replies@shop.example>',
  ]);
});

test('drafts and junk count for nothing, and one message in two folders counts once', async () => {
  add('Drafts', [mail(me, ['Sam Draft <sam@example.com>'], 1)]);
  add('Junk', [mail('Sam Junk <junk@example.com>', [me], 1)]);
  const gmail = { ...mail('Sam <real@example.com>', [me], 1), gmailId: '7' };
  add('INBOX', [gmail]);
  add('All', [{ ...gmail, uid: nextUid++ }]);
  expect(await suggest('sam')).toEqual(['Sam <real@example.com>']);
  expect(database.prepare('SELECT received FROM people').all()).toEqual([{ received: 1 }]);
});

test('what is no address is never suggested', async () => {
  add('INBOX', [
    mail('Kim <kim@example.com, eve@example.com>', [me], 1),
    mail('Kim <kim>', [me], 1),
    mail('Kim <kim\n@example.com>', [me], 1),
  ]);
  expect(await suggest('kim')).toEqual([]);
});

test('somebody who was removed comes back when the user writes to them again', async () => {
  add('Sent', [mail(me, ['Kim <kim@example.com>'], 5)]);
  expect(await suggest('kim')).toHaveLength(1);
  forgotten.set('kim@example.com', now - day);
  add('INBOX', [mail('Kim <kim@example.com>', [me], 0)]);
  expect(await suggest('kim')).toEqual([]);
  people.addSent('a', [{ name: 'Kim', address: 'Kim@example.com', at: now }]);
  expect(await suggest('kim')).toHaveLength(1);
});

test('the people of an account go with it', async () => {
  add('INBOX', [mail('Kim <kim@example.com>', [me], 1)]);
  expect(await suggest('kim')).toHaveLength(1);
  forgetMail(database, 'a');
  people.lookAgain();
  expect(await suggest('kim')).toEqual([]);
});

test('is quick with 100,000 messages, also when each is from somebody else', async () => {
  const names = ['Kim', 'Robin', 'Sam', 'Alex', 'Kai', 'Jo', 'Kerstin', 'Ola'];
  for (let part = 0; part < 10; part += 1) {
    add(
      part === 0 ? 'Sent' : 'INBOX',
      Array.from({ length: 10_000 }, (_, index) => {
        const at = part * 10_000 + index;
        const other = `${names[at % 8]} Person${at} <${names[at % 8]}.${at}@mail${at % 500}.example>`;
        return part === 0 ? mail(me, [other], at / 100) : mail(other, [me], at / 100);
      }),
    );
  }
  people.wake();
  await expect
    .poll(() => database.prepare('SELECT COUNT(*) AS count FROM uncounted').get()?.count, {
      timeout: 60_000,
    })
    .toBe(0);
  const times = ['k', 'ki', 'kim', 'person1', 'person12345', 'e', 'm', 'nobody'].map((typed) => {
    const start = performance.now();
    people.suggest(typed);
    return performance.now() - start;
  });
  expect(times.toSorted((a, b) => a - b)[4]).toBeLessThan(50);
}, 120_000);

test.each([false, true])(
  'counting does not wait for the drive, and all that comes after it does (fails: %s)',
  async (fails) => {
    add('INBOX', [mail('Kim <kim@example.com>', [me], 1)]);
    const waits = () => readNumberPragma(database, 'synchronous');
    const atCommit: number[] = [];
    const exec = database.exec.bind(database);
    vi.spyOn(database, 'exec').mockImplementation((sql) => {
      if (sql === 'COMMIT') {
        atCommit.push(waits());
        if (fails) throw new Error('The disk is full');
      }
      exec(sql);
    });
    people.wake();
    await expect.poll(() => atCommit).toEqual([1]);
    expect(waits()).toBe(2);
    expect(database.isTransaction).toBe(false);
  },
);
