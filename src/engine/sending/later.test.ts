import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { FakeServer } from '../../fakes/server.ts';
import { startZohoFake } from '../../fakes/zoho.ts';
import type { Clock } from '../clock.ts';
import { Bench, day, outgoingMail, settle, startTime, until } from '../testing.ts';
import { finishMessage } from './compose.ts';
import { openOutbox, outboxSteps } from './schema.ts';
import { OutboxStore } from './store.ts';

vi.setConfig({ testTimeout: 40_000 });

const minute = 60_000;
const hour = 60 * minute;

let bench: Bench;
let missed: string[][];
beforeEach(() => {
  bench = new Bench();
  listen();
});
afterEach(() => bench.close());

const now = () => bench.clock.now();
const outbox = () => bench.engine.outbox;
const state = (id: number) => outbox().history(id)?.message.state;
const zoho = () => bench.fake(startZohoFake({ now, mail: [], idle: false }));

function listen(): void {
  missed = [];
  outbox().on('missed', (messages) => missed.push(messages.map(({ subject }) => subject)));
}

/** A message that the user sends later, from a window. */
function plan(account: string, subject: string, at: number): Promise<number> {
  const { drafts } = outbox();
  const { files: _, ...fields } = outgoingMail(account, { subject });
  const draft = drafts.add({ fields, files: [] });
  return outbox().sendDraft(draft.id, at, true);
}

const subjectsAt = ({ smtp }: FakeServer) =>
  smtp.taken.map(({ source }) => /^Subject: (.*)$/m.exec(String(source))?.[1]);
const sentAll = () =>
  until(
    () =>
      !outbox()
        .list()
        .some((one) => one.state === 'sending'),
    20_000,
  );

test('it goes at its time, and another time counts in place of the first', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  const at = startTime + 20 * hour;
  const first = await plan('zoho', 'First', at);
  const second = await plan('zoho', 'Second', at);
  expect(outbox().list()).toMatchObject([
    { state: 'waiting', nextAt: at, plannedAt: at },
    { state: 'waiting', nextAt: at, plannedAt: at },
  ]);
  outbox().sendLater(second, at + day);
  bench.clock.advance(20 * hour - 1);
  await settle();
  expect(fake.smtp.taken).toHaveLength(0);
  bench.clock.advance(1);
  await until(() => state(first) !== 'waiting' && fake.smtp.taken.length === 1);
  await sentAll();
  bench.clock.advance(day - 1);
  await settle();
  expect(subjectsAt(fake)).toEqual(['First']);
  // Earlier works too.
  outbox().sendLater(second, now());
  await until(() => fake.smtp.taken.length === 2);
  expect(subjectsAt(fake)).toEqual(['First', 'Second']);
  expect(missed).toEqual([]);
});

test('what was missed goes at the next start, once, and is told together', async () => {
  const fakes = [await zoho(), await zoho()];
  const [one, two] = fakes as [FakeServer, FakeServer];
  const start = () => {
    bench.start('zoho', one, { id: 'one' });
    bench.start('zoho', two, { id: 'two' });
  };
  start();
  await plan('one', 'A', startTime + hour);
  await plan('one', 'B', startTime + 2 * hour);
  await plan('two', 'C', startTime + hour);
  const later = await plan('two', 'D', startTime + 2 * day);
  await bench.restart();
  bench.clock.advance(day);
  listen();
  start();
  await until(() => missed.length > 0, 20_000);
  expect(missed.map((subjects) => subjects.sort())).toEqual([['A', 'B', 'C']]);
  await sentAll();
  await bench.restart();
  listen();
  start();
  bench.clock.advance(minute);
  await settle();
  expect(missed).toEqual([]);
  expect([subjectsAt(one), subjectsAt(two)]).toEqual([['A', 'B'], ['C']]);
  expect(state(later)).toBe('waiting');
});

test('changing, editing, deleting and sending now at the last moment: once, or as chosen', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  const actions = {
    change: (id: number) => outbox().sendLater(id, now() + hour),
    edit: (id: number) => void outbox().takeBack(id),
    delete: (id: number) => outbox().delete(id),
    'send-now': (id: number) => outbox().sendNow(id),
  };
  const done = { change: 0, edit: 0, delete: 0, 'send-now': 0 };
  const expected = new Map<string, number>();
  for (let round = 0; round < 80; round += 1) {
    const name = (Object.keys(actions) as (keyof typeof actions)[])[round % 4] ?? 'edit';
    const subject = `${name} ${round}`;
    let id = 0;
    let isDone = false;
    const act = () => {
      try {
        actions[name](id);
        isDone = true;
        done[name] += 1;
      } catch (error) {
        expect(error).toMatchObject({ code: 'too-late' });
      }
    };
    const when = Math.floor(round / 4) % 5;
    const goAt = now() + 1000;
    if (when === 0) bench.clock.after(1000, act);
    if (when === 4) {
      // The server has the whole message, and nobody knows yet what it says.
      fake.smtp.onPoint = (point) => {
        if (point === 'end') act();
      };
    }
    id = await plan('zoho', subject, goAt);
    if (when === 1) bench.clock.after(1000, act);
    bench.clock.advance(999);
    if (when === 2) act();
    bench.clock.advance(1);
    if (when === 3) act();
    await sentAll();
    fake.smtp.onPoint = undefined;
    // Too late for good.
    if (!isDone) act();
    expected.set(subject, isDone && (name === 'edit' || name === 'delete') ? 0 : 1);
  }
  bench.clock.advance(hour);
  // Time does not run away while one of them is on its way.
  for (let count = 0; count < 30 && outbox().list().length > 0; count += 1) {
    await sentAll();
    bench.clock.advance(minute);
    await settle();
  }
  const taken = subjectsAt(fake);
  const counts = [...expected.keys()].map((subject) => [
    subject,
    taken.filter((one) => one === subject).length,
  ]);
  expect(counts).toEqual([...expected]);
  for (const count of Object.values(done)) {
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(20);
  }
});

test('another time for a message that is on its way, or has gone, sends it no second time', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  const goAt = now() + minute;
  const refused: string[] = [];
  const change = (id: number, when: string) => {
    try {
      outbox().sendLater(id, now() + hour);
    } catch {
      refused.push(when);
    }
  };
  const id = await plan('zoho', 'Only once', goAt);
  fake.smtp.onPoint = (point) => {
    // The server has it by then.
    if (point === 'end') change(id, 'on its way');
  };
  bench.clock.advance(minute);
  await until(() => fake.smtp.taken.length === 1);
  await until(() => state(id) !== 'sending');
  fake.smtp.onPoint = undefined;
  change(id, 'gone');
  for (let count = 0; count < 5; count += 1) {
    bench.clock.advance(hour);
    await sentAll();
    await settle();
  }
  expect(subjectsAt(fake)).toEqual(['Only once']);
  expect(refused).toEqual(['on its way', 'gone']);
});

test('a clock that is set forward or back is noticed within a minute', async () => {
  const fake = await zoho();
  let ahead = 0;
  const clock: Clock = {
    now: () => now() + ahead,
    after: (milliseconds, run) => bench.clock.after(milliseconds, run),
  };
  await bench.restart({ clock });
  listen();
  bench.start('zoho', fake);
  const at = startTime + 5 * hour;
  const id = await plan('zoho', 'By the clock', at);
  ahead = 4 * hour;
  bench.clock.advance(minute);
  await settle();
  expect(state(id)).toBe('waiting');
  // Back again: the moment is the same one.
  ahead = -2 * hour;
  bench.clock.advance(5 * hour);
  await settle();
  expect(state(id)).toBe('waiting');
  ahead = 0;
  bench.clock.advance(minute);
  await until(() => fake.smtp.taken.length === 1);
});

test('a message in an outbox of the version before is kept and has no chosen time', async () => {
  const path = `${bench.directory}/old.db`;
  const old = openOutbox(path, startTime, outboxSteps.slice(0, 2));
  const { source, messageId, mark, from, subject } = await finishMessage(outgoingMail('any'));
  old
    .prepare(
      `INSERT INTO messages (account, header_id, mark, sender_name, sender_address, subject,
        saved_at, state, next_at) VALUES ('any', ?, ?, '', ?, ?, 1, 'waiting', 5)`,
    )
    .run(messageId, mark, from, subject);
  old.prepare("INSERT INTO contents VALUES (1, ?, '{}')").run(source);
  old.close();
  const store = new OutboxStore(openOutbox(path, startTime));
  const [kept] = store.list(['waiting']);
  expect(kept).toMatchObject({ subject: 'Plans', nextAt: 5 });
  expect(kept).not.toHaveProperty('plannedAt');
  store.close();
});
