import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { FakeServer } from '../fakes/server.ts';
import { startZohoFake } from '../fakes/zoho.ts';
import type { AccountSetup } from '../shared/engineCalls.ts';
import { TestClock } from './clock.ts';
import { OwnAccounts } from './ownAccounts.ts';
import { commands, outgoingMail, startTime, until } from './testing.ts';

let directory: string;
let own: OwnAccounts;
let fake: FakeServer;
let clock: TestClock;
let kim: AccountSetup;
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'own-'));
  clock = new TestClock(startTime);
  fake = await startZohoFake({ now: () => clock.now() });
  const { host, port, user: address, password, smtp } = fake;
  kim = {
    ...{ id: 'kim', kind: 'zoho', name: 'Work', address, password },
    incoming: { host, port, encryption: 'none' },
    outgoing: { host, port: smtp.port, encryption: 'none' },
  };
  own = new OwnAccounts({ directory, accounts: [], clock });
});
afterEach(async () => {
  await own.stop();
  await fake.stop();
  rmSync(directory, { recursive: true });
});

const state = (id = 'kim') => own.accounts().find((one) => one.id === id)?.status.state;
const signIns = () => commands(fake).filter((name) => name.startsWith('AUTHENTICATE')).length;

test('an account is added while the engine runs, and signs in again only when it has to', async () => {
  expect(own.accounts()).toEqual([]);
  await own.save(kim);
  await until(() => state() === 'up-to-date');
  expect(own.accounts()).toMatchObject([{ id: 'kim', name: 'Work', address: fake.user }]);
  const before = signIns();
  await own.save({ ...kim, name: 'Home' });
  expect(own.accounts()).toMatchObject([{ name: 'Home', status: { state: 'up-to-date' } }]);
  expect(signIns()).toBe(before);
  // What is written from now on has the new name.
  const { drafts } = own.engine.outbox;
  expect(drafts.make('kim').fields.from).toEqual({ name: 'Home', address: fake.user });

  await own.save({ ...kim, password: 'wrong' });
  await until(() => state() === 'sign-in-refused');
  // Two changes at once, as a quick user makes them.
  await Promise.all([own.save({ ...kim, password: 'wrong too' }), own.save(kim)]);
  await until(() => state() === 'up-to-date');
  expect(own.engine.folders('kim').length).toBeGreaterThan(3);
});

test('the same password again signs in again after a refusal', async () => {
  fake.script.add({
    ...{ on: 'command', command: 'AUTHENTICATE PLAIN', times: 1 },
    send: '$TAG NO [AUTHENTICATIONFAILED] Not yet\r\n',
  });
  await own.save(kim);
  await until(() => state() === 'sign-in-refused');
  await own.save(kim);
  await until(() => state() === 'up-to-date');
});

test('removing an account takes its mail from the cache and nothing from the server', async () => {
  await own.save(kim);
  await own.save({ ...kim, id: 'other', name: 'Same mail again' });
  await until(() => state() === 'up-to-date' && state('other') === 'up-to-date');
  const before = fake.snapshot();
  const [message] = own.engine.page('kim', 'INBOX', 0, 1).messages;
  const count = own.engine.page('other', 'INBOX', 0, 1).total;
  expect(own.engine.message(message?.id ?? 0)).toBeDefined();
  await own.remove('kim');
  expect(own.accounts().map(({ id }) => id)).toEqual(['other']);
  expect(own.engine.folders('kim')).toEqual([]);
  expect(own.engine.message(message?.id ?? 0)).toBeUndefined();
  const search = { text: message?.subject.split(' ')[0] ?? '', offset: 0, limit: 100 };
  const found = own.engine.search(search).messages;
  expect(found.length).toBeGreaterThan(0);
  expect(found.every(({ account }) => account === 'other')).toBe(true);
  expect(own.engine.page('other', 'INBOX', 0, 1).total).toBe(count);
  expect(fake.snapshot()).toEqual(before);
  await own.remove('nobody');
});

test('an account with unsent messages is not removed and goes on', async () => {
  await own.save(kim);
  await until(() => state() === 'up-to-date');
  const id = await own.engine.outbox.send(outgoingMail('kim'), clock.now() + 60_000);
  await expect(own.remove('kim')).rejects.toMatchObject({
    code: 'unsent-messages',
    message: expect.stringContaining('1 message'),
  });
  expect(own.engine.folders('kim').length).toBeGreaterThan(3);
  own.engine.outbox.takeBack(id);
  await own.remove('kim');
  expect(own.accounts()).toEqual([]);
});

test('the accounts of an earlier start keep their mail while there is no server', async () => {
  await own.save(kim);
  await until(() => state() === 'up-to-date');
  const count = own.engine.page('kim', 'INBOX', 0, 1).total;
  await own.stop();
  const elsewhere = { ...kim.incoming, port: 1 };
  own = new OwnAccounts({ directory, accounts: [{ ...kim, incoming: elsewhere }], clock });
  expect(own.engine.page('kim', 'INBOX', 0, 1).total).toBe(count);
});
