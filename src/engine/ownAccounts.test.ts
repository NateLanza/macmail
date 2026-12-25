import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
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
    ...{ id: 'kim', kind: 'zoho', name: 'Work', senderName: 'Kim Example', address, password },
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
  await own.save({ ...kim, name: 'Home', senderName: 'Kim Smith' });
  expect(own.accounts()).toMatchObject([{ name: 'Home', status: { state: 'up-to-date' } }]);
  expect(signIns()).toBe(before);
  // What is written from now on has the new name of the user, and never that of the account.
  const { drafts } = own.engine.outbox;
  expect(drafts.make('kim').fields.from).toEqual({ name: 'Kim Smith', address: fake.user });
  await own.save({ ...kim, senderName: '' });
  expect(drafts.make('kim').fields.from).toEqual({ name: '', address: fake.user });

  await own.save({ ...kim, password: 'wrong' });
  await until(() => state() === 'sign-in-refused');
  // Two changes at once, as a quick user makes them.
  await Promise.all([own.save({ ...kim, password: 'wrong too' }), own.save(kim)]);
  await until(() => state() === 'up-to-date');
  expect(own.engine.folders('kim').length).toBeGreaterThan(3);
});

test('the addresses of an account are told as they are in sent mail', async () => {
  const otherAddresses = [{ name: 'Kim', address: 'Kim@Müller.example' }];
  await own.save({ ...kim, otherAddresses });
  expect(own.accounts()[0]?.aliases).toEqual([fake.user, 'kim@xn--mller-kva.example']);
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
  const { outbox } = own.engine;
  outbox.drafts.discard(outbox.takeBack(id));
  await own.remove('kim');
  expect(own.accounts()).toEqual([]);
});

/** How many rows each table of the outbox has. */
function rowCounts(): Record<string, number> {
  const database = new DatabaseSync(join(directory, 'outbox.db'), { readOnly: true });
  const tables = ['messages', 'recipients', 'attempts', 'contents', 'files', 'drafts'];
  const counts = [...tables, 'draft_files', 'errands', 'accounts'].map((table) => {
    const row = database.prepare(`SELECT count(*) AS count FROM ${table}`).get();
    return [table, Number(row?.count)] as const;
  });
  database.close();
  return Object.fromEntries(counts);
}

test('an account with a draft that is only here is not removed, and later nothing is left', async () => {
  await own.save(kim);
  await until(() => state() === 'up-to-date');
  const { outbox } = own.engine;
  const sent = await outbox.send(outgoingMail('kim'));
  await until(() => outbox.history(sent)?.message.state === 'confirmed');
  const file = { name: 'a.txt', type: '', content: new Uint8Array(3), contentId: null };
  const taken = await outbox.send(
    outgoingMail('kim', { subject: 'A draft', files: [file] }),
    clock.now() + 60_000,
  );
  const draft = outbox.takeBack(taken);
  await expect(own.remove('kim')).rejects.toMatchObject({
    code: 'uncopied-drafts',
    message: expect.stringContaining('1 draft of it is only on this Mac so far'),
  });
  // It goes on as before.
  await until(() => state() === 'up-to-date');
  outbox.drafts.close(draft);
  await until(() => outbox.drafts.uncopied('kim') === 0);
  expect(outbox.drafts.list()).toHaveLength(1);
  await own.remove('kim');
  expect(own.accounts()).toEqual([]);
  expect(outbox.drafts.list()).toEqual([]);
  const nothing = { contents: 0, files: 0, drafts: 0, draft_files: 0, errands: 0, accounts: 0 };
  expect(rowCounts()).toEqual({ ...nothing, messages: 1, recipients: 1, attempts: 1 });
  expect(outbox.history(sent)?.attempts).toHaveLength(1);
  // The copy on the server is the user's, and stays.
  const copies = fake.control.listMessages('Drafts', { raw: true }).map(({ raw }) => String(raw));
  expect(copies.filter((raw) => raw.includes('Subject: A draft'))).toHaveLength(1);
});

test('a draft that comes in while its account is being removed is kept, and so is the account', async () => {
  await own.save(kim);
  await until(() => state() === 'up-to-date');
  const { engine } = own;
  const stop = engine.stopAccount.bind(engine);
  vi.spyOn(engine, 'stopAccount').mockImplementationOnce(async (id) => {
    await stop(id);
    const { id: draft, fields } = engine.outbox.drafts.make('kim');
    engine.outbox.drafts.save(draft, { ...fields, subject: 'Just now' });
  });
  await expect(own.remove('kim')).rejects.toMatchObject({ code: 'uncopied-drafts' });
  expect(own.accounts().map(({ id }) => id)).toEqual(['kim']);
  expect(engine.outbox.drafts.list()).toMatchObject([{ subject: 'Just now' }]);
  await until(() => state() === 'up-to-date');
});

const kimsFriend = { name: 'Sam', address: 'sam@example.com' };

test('nothing is taken in for an account that is going away', async () => {
  await own.save(kim);
  await until(() => state() === 'up-to-date');
  const { outbox } = own.engine;
  const draft = outbox.drafts.make('kim');
  outbox.drafts.save(draft.id, { ...draft.fields, to: [kimsFriend], subject: 'Half' });
  // Both make the message for a moment, and in that the account stops.
  const sendings = [outbox.send(outgoingMail('kim')), outbox.sendDraft(draft.id)];
  const stopped = own.engine.stopAccount('kim');
  const refused = { status: 'rejected', reason: { code: 'account-not-running' } };
  expect(await Promise.allSettled(sendings)).toMatchObject([refused, refused]);
  await stopped;
  expect(outbox.list()).toEqual([]);
  expect(outbox.drafts.list().map(({ subject }) => subject)).toEqual(['Half']);

  outbox.forgetAccount('kim');
  const gone = expect.objectContaining({ code: 'no-such-account' });
  expect(() => outbox.drafts.make('kim')).toThrow(gone);
  expect(outbox.drafts.list()).toEqual([]);
  // The settings could not be saved, so it is started again.
  await own.save({ ...kim, password: 'another' });
  expect(outbox.drafts.make('kim').id).toBeGreaterThan(0);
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
