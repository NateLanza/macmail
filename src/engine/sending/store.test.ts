import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { startZohoFake } from '../../fakes/zoho.ts';
import type { OutgoingMessage } from '../../shared/outbox.ts';
import { TestClock } from '../clock.ts';
import { Bench, outgoingMail, startTime, until } from '../testing.ts';
import { finishMessage } from './compose.ts';
import { DraftStore } from './draftStore.ts';
import { Outbox } from './outbox.ts';
import { openOutbox, outboxSteps } from './schema.ts';
import { OutboxStore } from './store.ts';

vi.setConfig({ testTimeout: 30_000 });

let directory: string;
let path: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'mail-outbox-'));
  path = join(directory, 'outbox.db');
});
afterEach(() => rmSync(directory, { recursive: true }));

const add = async (store: OutboxStore, changes: Partial<OutgoingMessage> = {}) => {
  const message = outgoingMail('any', changes);
  return store.add(message, await finishMessage(message), startTime, startTime);
};

test('undo and the start of sending never both succeed', async () => {
  const database = openOutbox(path, startTime);
  database.exec('PRAGMA busy_timeout = 10000');
  const store = new OutboxStore(database);
  const ids: number[] = [];
  for (let count = 0; count < 300; count++) ids.push(await add(store));

  // Another thread with a connection of its own, so that the two really happen at the same time.
  const shared = new Int32Array(new SharedArrayBuffer(8));
  const code = `
    const { parentPort, workerData } = require('node:worker_threads');
    const { ids, shared, path, now, modules } = workerData;
    Promise.all(modules.map((address) => import(address))).then(([schema, store]) => {
      const database = schema.openOutbox(path, now);
      database.exec('PRAGMA busy_timeout = 10000');
      const outbox = new store.OutboxStore(database);
      const taken = ids.map((id, round) => {
        Atomics.add(shared, 1, 1);
        while (Atomics.load(shared, 0) <= round);
        return outbox.takeBack(id, now) !== undefined;
      });
      database.close();
      parentPort.postMessage(taken);
    });
  `;
  const modules = ['./schema.ts', './store.ts'].map((name) => new URL(name, import.meta.url).href);
  const workerData = { ids, shared, path, now: startTime, modules };
  const worker = new Worker(code, { eval: true, workerData });
  const answer = new Promise<boolean[]>((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  await until(() => Atomics.load(shared, 1) === 1, 20_000);
  const begun = ids.map((id, round) => {
    while (Atomics.load(shared, 1) <= round);
    Atomics.add(shared, 0, 1);
    // Gives the other a head start that is different each time.
    for (let turn = (round % 30) * 2_000; turn > 0; turn--) Atomics.load(shared, 0);
    return store.begin(id, startTime) !== undefined;
  });
  const taken = await answer;
  expect(begun.map((isBegun, index) => Number(isBegun) + Number(taken[index]))).toEqual(
    ids.map(() => 1),
  );
  // Otherwise the two never met.
  expect(begun).toContain(true);
  expect(taken).toContain(true);
  store.close();
});

test('undo at the last moment wins or loses, but never both', async () => {
  const bench = new Bench();
  const fake = await bench.fake(startZohoFake({ now: () => bench.clock.now(), mail: [] }));
  bench.start('zoho', fake);
  const { outbox } = bench.engine;
  let undone = 0;
  for (let round = 0; round < 40; round++) {
    let id = 0;
    const undo = () => {
      try {
        outbox.takeBack(id);
        undone += 1;
      } catch (error) {
        expect(error).toMatchObject({ code: 'too-late' });
      }
    };
    // In the moment in which it is due, before the engine's own timer or after it, and also just
    // before that moment and just after it has begun.
    if (round % 4 === 0) bench.clock.after(1000, undo);
    id = await outbox.send(outgoingMail('zoho'), bench.clock.now() + 1000);
    if (round % 4 === 1) bench.clock.after(1000, undo);
    bench.clock.advance(999);
    if (round % 4 === 2) undo();
    bench.clock.advance(1);
    if (round % 4 === 3) undo();
    await until(() => !outbox.list().some(({ state }) => state === 'sending'));
  }
  expect(undone).toBe(20);
  expect(fake.smtp.taken).toHaveLength(40 - undone);
  await bench.close();
});

test('a full disk saves nothing of a message', async () => {
  const database = openOutbox(path, startTime);
  const store = new OutboxStore(database);
  const pages = Number(database.prepare('PRAGMA page_count').get()?.page_count);
  database.exec(`PRAGMA max_page_count = ${pages + 20}`);
  const file = { name: 'a', type: '', content: new Uint8Array(50_000), contentId: null };
  await expect(add(store, { files: [file] })).rejects.toThrow('full');
  for (const table of ['messages', 'contents', 'files', 'recipients']) {
    expect(database.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count).toBe(0);
  }
  // And it goes on.
  expect(await add(store)).toBeGreaterThan(0);
  store.close();
});

test('a failed write is an error of `send`, and the message is not sent', async () => {
  const bench = new Bench();
  const fake = await bench.fake(startZohoFake({ now: () => bench.clock.now(), mail: [] }));
  bench.start('zoho', fake);
  const { outbox } = bench.engine;
  const other = new DatabaseSync(join(bench.directory, 'outbox.db'));
  // The way SQLite itself ends a transaction when there is no more room.
  other.exec(`CREATE TRIGGER no_room BEFORE INSERT ON recipients
    BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END`);
  await expect(outbox.send(outgoingMail('zoho'))).rejects.toMatchObject({ code: 'not-saved' });
  other.exec('DROP TRIGGER no_room');
  expect(outbox.list()).toEqual([]);

  // The same in the middle of an attempt: without the record there is no end of the message.
  other.exec(`CREATE TRIGGER no_room BEFORE UPDATE OF reached ON attempts
    WHEN new.reached = 'handed-over' BEGIN SELECT RAISE(ROLLBACK, 'full'); END`);
  const id = await outbox.send(outgoingMail('zoho'));
  await until(() => outbox.list()[0]?.state === 'retrying');
  expect(outbox.list()[0]?.reason).toBe('The outbox could not be saved on this Mac.');
  expect(fake.smtp.taken).toEqual([]);
  other.exec('DROP TRIGGER no_room');

  // And of its result, which is written down as soon as that works.
  other.exec(`CREATE TRIGGER no_room BEFORE UPDATE OF ended_at ON attempts
    BEGIN SELECT RAISE(ROLLBACK, 'full'); END`);
  outbox.sendNow(id);
  await until(() => fake.smtp.taken.length === 1);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(outbox.list()[0]?.state).toBe('sending');
  other.exec('DROP TRIGGER no_room');
  other.close();
  bench.clock.advance(10_000);
  await until(() => outbox.history(id)?.message.state === 'confirmed');
  expect(fake.smtp.taken).toHaveLength(1);
  await bench.close();
});

test('a message without a time to go is not taken, because it would never go', async () => {
  const store = new OutboxStore(openOutbox(path, startTime));
  const message = outgoingMail('any');
  const finished = await finishMessage(message);
  expect(() => store.add(message, finished, startTime, Number.NaN)).toThrow();
  expect(store.nextTime('any', 0)).toBeUndefined();
  store.close();
});

test('a database from a newer version is refused and stays as it is', () => {
  const database = openOutbox(path, startTime);
  database.exec('PRAGMA user_version = 99');
  database.close();
  expect(() => new Outbox(path, new TestClock(startTime))).toThrow('newer version');
  const again = new DatabaseSync(path);
  expect(again.prepare('PRAGMA user_version').get()).toEqual({ user_version: 99 });
  again.close();
  expect(readdirSync(directory)).toEqual(['outbox.db']);
});

test('an older database is copied whole before it changes', async () => {
  const database = openOutbox(path, startTime);
  const id = await add(new OutboxStore(database), { subject: 'Do not lose me' });
  // Not closed, so the message is still in the write-ahead log and not in the file.
  const newer = [...outboxSteps, 'ALTER TABLE messages ADD COLUMN more TEXT'];
  const changed = openOutbox(path, startTime, newer);
  expect(changed.prepare('SELECT subject, more FROM messages').all()).toEqual([
    { subject: 'Do not lose me', more: null },
  ]);
  changed.close();
  database.close();
  const [copy = ''] = readdirSync(directory).filter((name) => /^outbox .*\.db$/.test(name));
  expect(copy).toBe('outbox 2026-01-15T12-00-00.000Z.db');
  const whole = openOutbox(join(directory, copy), startTime);
  const kept = new OutboxStore(whole);
  expect(kept.read(id)?.subject).toBe('Do not lose me');
  const draft = kept.takeBack(id, startTime) ?? 0;
  expect(new DraftStore(whole).read(draft)?.fields.text).toBe('Hello.');
  kept.close();

  // Opening it once more changes nothing, so there is nothing to copy.
  openOutbox(path, startTime + 1, newer).close();
  expect(readdirSync(directory).filter((name) => name.startsWith('outbox '))).toHaveLength(1);
});

test('files and attempts from before the last steps stay as they were', async () => {
  const before = openOutbox(path, startTime, outboxSteps.slice(0, -2));
  before.exec(`
    INSERT INTO drafts (id, account, mark, state, content, version, made_at, changed_at)
      VALUES (7, 'any', 'm', 'closed', '${JSON.stringify(outgoingMail('any'))}', 1, 1, 1);
    INSERT INTO draft_files (id, draft_id, name, type, content) VALUES (3, 7, 'a.txt', '', x'41');`);
  before.close();
  const drafts = new DraftStore(openOutbox(path, startTime));
  const file = { name: 'b.txt', type: '', content: new Uint8Array(1), contentId: null };
  const id = drafts.addFile(7, file, 'key', startTime);
  expect(drafts.addFile(7, file, 'key', startTime)).toBe(id);
  expect(drafts.read(7)?.files.map(({ name }) => name)).toEqual(['a.txt', 'b.txt']);
});

/** Tries to send it, and says what came of that. */
function attempt(
  store: OutboxStore,
  id: number,
  now: number,
  result: 'later' | 'refused' | 'no-sign-in' | 'unclear' | 'accepted',
  answers: Record<string, 'taken' | 'refused' | 'later'> = { 'kim@example.com': 'taken' },
): void {
  const begun = store.begin(id, now);
  if (!begun) throw new Error('It did not begin');
  const recipients = Object.entries(answers).map(([address, answer]) => ({
    ...{ address, answer, words: answer === 'taken' ? null : '550 No' },
  }));
  const reached = result === 'unclear' ? 'handed-over' : 'answered';
  store.finish(begun, { reached, result, recipients, words: '450 Words' }, now);
}

const minute = 60_000;

test.each(['sendNow', 'sendAgain', 'signInAgain'] as const)(
  'a message that was late is told as late once more after %s',
  async (what) => {
    const store = new OutboxStore(openOutbox(path, startTime));
    const id = await add(store);
    attempt(store, id, startTime, 'later');
    let now = startTime + 15 * minute;
    expect(store.takeLate('any', now)).toEqual([id]);
    attempt(
      store,
      id,
      now,
      ({ sendNow: 'refused', sendAgain: 'unclear', signInAgain: 'no-sign-in' } as const)[what],
    );
    now += 60 * minute;
    if (what === 'signInAgain') expect(store.signInAgain('any', now)).toEqual([id]);
    else expect(store[what](id, now)).toBe(true);
    attempt(store, id, now, 'later');
    expect(store.takeLate('any', now + 15 * minute - 1)).toEqual([]);
    expect(store.nextTime('any', now + minute)).toBe(now + 15 * minute);
    expect(store.takeLate('any', now + 15 * minute)).toEqual([id]);
    expect(store.takeLate('any', now + 60 * minute)).toEqual([]);
    store.close();
  },
);

test('a message says as long as it is so that an earlier try may have arrived', async () => {
  const store = new OutboxStore(openOutbox(path, startTime));
  const mayHave = (id: number) => store.read(id)?.mayHaveArrived;
  const sam = { name: 'Sam', address: 'sam@example.com' };
  const [kims, sams] = ['kim@example.com', sam.address];

  const id = await add(store, { cc: [sam] });
  attempt(store, id, startTime, 'later');
  expect(store.read(id)).not.toHaveProperty('mayHaveArrived');
  let now = startTime + minute;
  attempt(store, id, now, 'unclear', { [kims]: 'taken', [sams]: 'taken' });
  expect(mayHave(id)).toBe(true);
  store.sendAgain(id, now);
  expect(store.list(['retrying'])).toMatchObject([{ mayHaveArrived: true }]);
  attempt(store, id, now, 'later', {});
  expect(mayHave(id)).toBe(true);
  // Kim has it now for certain, and of Sam nobody knows it.
  now += minute;
  attempt(store, id, now, 'accepted', { [kims]: 'taken', [sams]: 'refused' });
  expect(store.read(id)).toMatchObject({ state: 'needs-attention', mayHaveArrived: true });
  store.sendNow(id, now);
  attempt(store, id, now, 'accepted', { [sams]: 'taken' });
  expect(store.read(id)).toMatchObject({ state: 'accepted' });
  expect(mayHave(id)).toBeUndefined();

  // The server had refused Sam before it got the message, so Sam cannot have it.
  const other = await add(store, { cc: [sam] });
  attempt(store, other, now, 'unclear', { [kims]: 'taken', [sams]: 'refused' });
  store.markAsSent(other, now);
  expect(store.read(other)).toMatchObject({ state: 'needs-attention' });
  expect(mayHave(other)).toBeUndefined();
  store.close();
});

test('a look in Sent that shows that it did not arrive settles that', async () => {
  const store = new OutboxStore(openOutbox(path, startTime));
  const teaching = await add(store);
  attempt(store, teaching, startTime, 'accepted');
  const look = { startedAt: startTime, copies: ['<1@example.com>'], isComplete: true };
  store.settle(teaching, look, startTime);
  const id = await add(store);
  attempt(store, id, startTime, 'unclear');
  expect(store.read(id)?.mayHaveArrived).toBe(true);
  const later = startTime + 5 * minute;
  store.settle(id, { startedAt: later, copies: [], isComplete: true }, later);
  expect(store.read(id)).toMatchObject({ state: 'retrying' });
  expect(store.read(id)?.mayHaveArrived).toBeUndefined();
  store.close();
});

test('what was being sent at a crash is tried again, or in question', async () => {
  const store = new OutboxStore(openOutbox(path, startTime));
  const attempts = [];
  for (const subject of ['Early', 'Late']) {
    const attempt = store.begin(await add(store, { subject }), startTime);
    if (!attempt) throw new Error('It did not begin');
    attempts.push(attempt);
  }
  const [early, late] = attempts;
  if (!early || !late) throw new Error('Too few');
  store.reach(early, 'body');
  store.handOver(late, [{ address: 'kim@example.com', answer: 'taken', words: null }]);
  store.close();

  const next = new OutboxStore(openOutbox(path, startTime));
  next.recover(startTime + 1);
  expect(next.read(early.message)).toMatchObject({ state: 'retrying', nextAt: startTime + 10_001 });
  expect(next.read(late.message)).toMatchObject({ state: 'unclear', needsAnswer: false });
  expect(next.history(late.message)?.attempts).toMatchObject([
    { reached: 'handed-over', result: 'unclear', endedAt: startTime + 1 },
  ]);
  // Nobody can hand over the end of a message that is not being sent any more.
  expect(() => next.handOver(early, [])).toThrow();
  next.close();
});

test('one account is recovered without touching what another is sending', async () => {
  const store = new OutboxStore(openOutbox(path, startTime));
  const [own, other] = [await add(store), await add(store, { account: 'other' })];
  for (const id of [own, other]) store.begin(id, startTime);
  expect(store.recover(startTime, 'any')).toEqual([own]);
  expect(store.read(own)?.state).toBe('retrying');
  expect(store.read(other)?.state).toBe('sending');
  expect(store.recover(startTime, 'any')).toEqual([]);
  store.close();
});

test.each([true, false])(
  'a result that could not be written is looked after when the account starts again (room: %s)',
  async (hasRoom) => {
    const bench = new Bench();
    const fake = await bench.fake(startZohoFake({ now: () => bench.clock.now(), mail: [] }));
    bench.start('zoho', fake);
    const { outbox } = bench.engine;
    const other = new DatabaseSync(join(bench.directory, 'outbox.db'));
    const state = (id: number) => outbox.history(id)?.message.state;
    const first = await outbox.send(outgoingMail('zoho', { subject: 'First' }));
    await until(() => state(first) === 'confirmed');
    // One of which the server says yes and nobody can write that down, and one that it never gets.
    for (const fault of [undefined, { at: 'data', does: 'drop' }] as const) {
      other.exec(`CREATE TRIGGER no_room BEFORE UPDATE OF ended_at ON attempts
        BEGIN SELECT RAISE(ROLLBACK, 'full'); END`);
      if (fault) fake.smtp.failNext(fault);
      const before = fake.smtp.taken.length;
      let isDropped = false;
      fake.smtp.onPoint = (point) => {
        if (point === 'data') isDropped = true;
      };
      const id = await outbox.send(outgoingMail('zoho', { subject: 'Second' }));
      await until(() => (fault ? isDropped : fake.smtp.taken.length > before));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(state(id)).toBe('sending');
      await bench.engine.stopAccount('zoho');
      expect(state(id)).toBe('sending');
      if (hasRoom) other.exec('DROP TRIGGER no_room');
      const told: (string | undefined)[] = [];
      outbox.on('changed', ({ message }) => told.push(message?.state));
      bench.start('zoho', fake);
      if (!hasRoom) {
        // Nothing else goes until this is written down, and then it is as if there had been room.
        const next = await outbox.send(outgoingMail('zoho', { subject: 'Next' }));
        expect([state(id), state(next)]).toEqual(['sending', 'waiting']);
        other.exec('DROP TRIGGER no_room');
        bench.clock.advance(10_000);
      }
      if (fault) {
        expect(state(id)).toBe('retrying');
        bench.clock.advance(10_000);
      } else expect(told[hasRoom ? 0 : 1]).toBe('unclear');
      await until(() => state(id) === 'confirmed', 20_000);
      await until(() => outbox.list().length === 0, 20_000);
      outbox.removeAllListeners();
    }
    const subjects = fake.smtp.taken.map(
      ({ source }) => /Subject: (.*)\r/.exec(String(source))?.[1],
    );
    expect(subjects.filter((subject) => subject === 'Second')).toHaveLength(2);
    other.close();
    await bench.close();
  },
);

test('an account cannot start while its last message is still on its way', async () => {
  const bench = new Bench();
  const fake = await bench.fake(startZohoFake({ now: () => bench.clock.now(), mail: [] }));
  bench.start('zoho', fake);
  const { outbox } = bench.engine;
  fake.smtp.failNext({ at: 'end', does: 'silence' });
  const id = await outbox.send(outgoingMail('zoho'));
  await until(() => outbox.history(id)?.attempts[0]?.reached === 'handed-over');
  const { host, port, user, password, smtp } = fake;
  const account = { id: 'zoho', kind: 'zoho', host, port, user, password } as const;
  const outgoing = { host, port: smtp.port, encryption: 'none' } as const;
  const start = () =>
    outbox.startAccount({ ...account, encryption: 'none', outgoing }, async () => {});
  expect(start).toThrow('sending already');
  const stopped = [bench.engine.stopAccount('zoho'), outbox.stopAccount('zoho')];
  expect(start).toThrow('sending already');
  expect(outbox.history(id)?.message.state).toBe('sending');
  await Promise.all(stopped);
  expect(outbox.history(id)?.message.state).toBe('unclear');
  await bench.close();
});
