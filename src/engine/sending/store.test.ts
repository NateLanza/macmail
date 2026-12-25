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
