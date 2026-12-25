import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { FakeServer } from '../fakes/server.ts';
import { TestClock } from './clock.ts';
import { Demo } from './demo.ts';
import { elsewhere, outgoingMail, rawMail, startTime, until } from './testing.ts';

let folder: string;
let running: Demo[];
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'mail-demo-'));
  running = [];
});
afterEach(async () => {
  await Promise.all(running.map((demo) => demo.stop()));
  rmSync(folder, { recursive: true });
});

const directory = () => join(folder, 'demo');
const gmailFile = () => join(directory(), 'demo-gmail.json');

type Options = Partial<Parameters<typeof Demo.start>[0]>;

async function start(options: Options = {}): Promise<Demo> {
  const clock = new TestClock(startTime);
  const demo = await Demo.start({ directory: directory(), clock, ...options });
  running.push(demo);
  return demo;
}

async function stop(demo: Demo): Promise<void> {
  running = running.filter((one) => one !== demo);
  await demo.stop();
}

const upToDate = (demo: Demo) =>
  until(() => demo.accounts().every(({ status }) => status.state === 'up-to-date'), 20_000);

/** Counts and messages of every folder, but for the ids. */
const contents = (demo: Demo) =>
  demo.accounts().map(({ id }) =>
    demo.engine.folders(id).map((one) => ({
      ...one,
      messages: demo.engine.page(id, one.path, 0, 1_000).messages.map(({ id, ...rest }) => rest),
    })),
  );

const subjects = (demo: Demo) =>
  demo.engine.page('demo-gmail', 'INBOX', 0, 1_000).messages.map(({ subject }) => subject);

test('starts two accounts and finds the same mail the next time', async () => {
  const first = await start();
  await upToDate(first);
  expect(first.accounts().map(({ name, address }) => [name, address])).toEqual([
    ['Gmail demo', 'alex@gmail-like.test'],
    ['Zoho demo', 'alex@studio.example'],
  ]);
  const before = contents(first);
  expect(before.flat().flatMap(({ messages }) => messages).length).toBeGreaterThan(50);
  await stop(first);

  // A later day must not make the invented mail newer.
  const second = await start({ clock: new TestClock(startTime + 1_000_000_000) });
  await upToDate(second);
  expect(contents(second)).toEqual(before);
});

test('what a server has confirmed is on the disk already', async () => {
  const demo = await start();
  const server = await demo.switchServer('demo-gmail', true);
  const crashed = join(folder, 'crashed');
  await elsewhere(server, 'INBOX', async (client) => {
    await client.append('INBOX', rawMail('Just before the crash'), ['\\Flagged']);
    cpSync(directory(), crashed, { recursive: true });
  });
  // What was being written when the power went does no harm.
  writeFileSync(join(crashed, 'demo-gmail.json.new'), '{"storage":');

  const again = await start({ directory: crashed });
  await upToDate(again);
  const [newest] = again.engine.page('demo-gmail', 'INBOX', 0, 1).messages;
  expect(newest).toMatchObject({ subject: 'Just before the crash', flagged: true });
});

test.each([
  ['cut off', () => writeFileSync(gmailFile(), readFileSync(gmailFile(), 'utf8').slice(0, 5_000))],
  ['of another kind', () => writeFileSync(gmailFile(), '{"storage":{"INBOX":{"messages":7}}}')],
  ['gone', () => rmSync(gmailFile())],
])('a file that is %s brings back the invented mail', async (_, damage) => {
  const first = await start();
  await elsewhere(await first.switchServer('demo-gmail', true), 'INBOX', (client) =>
    client.append('INBOX', rawMail('Lost')),
  );
  await until(() => subjects(first).includes('Lost'));
  await stop(first);
  damage();
  const second = await start();
  await upToDate(second);
  expect(subjects(second)).toContain('Walk on Saturday?');
  expect(subjects(second)).not.toContain('Lost');
});

test('a new start throws everything away', async () => {
  const first = await start();
  await upToDate(first);
  const invented = contents(first);
  const { messages } = first.engine.page('demo-gmail', 'INBOX', 0, 5);
  first.engine.act(
    'demo-gmail',
    'INBOX',
    messages.map(({ id }) => id),
    { type: 'trash' },
  );
  expect(contents(first)).not.toEqual(invented);
  writeFileSync(join(directory(), 'more'), '');
  await stop(first);

  const second = await start({ isNew: true });
  await upToDate(second);
  expect(contents(second)).toEqual(invented);
  expect(existsSync(join(directory(), 'more'))).toBe(false);
});

test('a server that is off refuses connections and comes back with its mail', async () => {
  const demo = await start({ areServersOn: false });
  const state = () => demo.accounts().map(({ status }) => status.state);
  await until(() => state().every((one) => one === 'offline'));
  await demo.switchServer('demo-gmail', true);
  demo.engine.checkNow('demo-gmail');
  await until(() => state()[0] === 'up-to-date', 20_000);
  expect(state()[1]).toBe('offline');
  expect(subjects(demo)).toContain('Walk on Saturday?');
});

test('mail goes from one demo account to the other, also when that one is off', async () => {
  const clock = new TestClock(startTime);
  const demo = await start({ clock });
  await upToDate(demo);
  const { outbox } = demo.engine;
  const send = (account: string, to: string, subject: string) =>
    outbox.send(outgoingMail(account, { to: [{ name: '', address: to }], subject }));
  const inbox = (server: FakeServer) =>
    server.control.listMessages('INBOX', { raw: true }).map(({ raw }) => String(raw));
  const gmail = await demo.switchServer('demo-gmail', true);

  const first = await send('demo-gmail', 'alex@studio.example', 'To Zoho');
  await until(() => outbox.history(first)?.message.state === 'confirmed');
  let zoho = await demo.switchServer('demo-zoho', true);
  expect(inbox(zoho).filter((raw) => raw.includes('Subject: To Zoho'))).toHaveLength(1);

  zoho = await demo.switchServer('demo-zoho', false);
  const second = await send('demo-gmail', 'alex@studio.example', 'While it was off');
  const third = await send('demo-zoho', 'alex@gmail-like.test', 'To Gmail');
  await until(() => outbox.history(second)?.message.state === 'confirmed');
  await until(() => outbox.history(third)?.message.state === 'retrying');
  expect(outbox.history(third)?.message.reason).toBe('The server refused the connection.');

  zoho = await demo.switchServer('demo-zoho', true);
  expect(inbox(zoho).filter((raw) => raw.includes('Subject: While it was off'))).toHaveLength(1);
  demo.engine.networkReturned();
  await until(() => outbox.history(third)?.message.state === 'confirmed');
  expect(inbox(gmail).filter((raw) => raw.includes('Subject: To Gmail'))).toHaveLength(1);
});

test.each([
  ['refuse', 'needs-attention', /^550 /, 0],
  ['no-answer', 'retrying', /did not answer in time/, 0],
  ['drop', 'unclear', /connection to the server was lost/, 1],
  ['offline', 'retrying', /./, 0],
] as const)('the servers can be set to %s until they are set again', async (...expected) => {
  const [mode, wanted, reason, taken] = expected;
  const clock = new TestClock(startTime);
  const first = await start({ clock });
  await upToDate(first);
  expect(first.mode).toBe('working');
  await first.setMode(mode);
  await stop(first);

  const demo = await start({ clock });
  expect(demo.mode).toBe(mode);
  for (const { id: account } of demo.accounts()) {
    const { outbox } = demo.engine;
    const states: string[] = [];
    outbox.on('changed', ({ message }) => states.push(message?.state ?? ''));
    const id = await outbox.send(outgoingMail(account));
    if (mode === 'no-answer') {
      await until(() => outbox.history(id)?.attempts.length === 1);
      clock.advance(61_000);
    }
    await until(() => states.includes(wanted), 20_000);
    const { attempts = [] } = outbox.history(id) ?? {};
    expect(attempts[0]?.words ?? outbox.history(id)?.message.reason).toMatch(reason);
    if (mode !== 'offline') {
      expect((await demo.switchServer(account, true)).smtp.taken).toHaveLength(taken);
    }
  }
  await stop(demo);
  // A new demo has servers that work.
  expect((await start({ isNew: true })).mode).toBe('working');
});

test('changes of the servers that come quickly happen one after the other', async () => {
  const demo = await start();
  await upToDate(demo);
  await Promise.all([demo.setMode('offline'), demo.setMode('refuse'), demo.setMode('working')]);
  expect(demo.mode).toBe('working');
  await until(() => demo.accounts().every(({ status }) => status.state === 'up-to-date'), 20_000);
  const id = await demo.engine.outbox.send(outgoingMail('demo-gmail'));
  await until(() => demo.engine.outbox.history(id)?.message.state === 'confirmed', 20_000);
});
