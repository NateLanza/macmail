import { afterEach, beforeEach, expect, test } from 'vitest';
import { startGmailFake } from '../fakes/gmail.ts';
import type { FakeMessage, FakeServer } from '../fakes/server.ts';
import { startZohoFake } from '../fakes/zoho.ts';
import { allAccounts, type ListQuery, mostFromServer } from '../shared/lists.ts';
import { Bench, commands, manyMails, rawMail, startTime, until } from './testing.ts';

let bench: Bench;
beforeEach(() => {
  bench = new Bench();
});
afterEach(() => bench.close());

const now = () => bench.clock.now();
const month = 31 * 24 * 60 * 60_000;

/** Older than a month, so that only its headers are downloaded. */
const old = (subject: string, text: string, folders = ['INBOX'], minutes = 0): FakeMessage => ({
  folders,
  raw: rawMail(subject, text),
  date: startTime - month - minutes * 60_000,
  flags: ['\\Seen'],
});

const everywhere = { account: 'zoho', folder: 'INBOX', isEverywhere: true };
const search = (text: string, query: Partial<ListQuery> = everywhere) =>
  bench.engine.searchServers({ ...everywhere, ...query, text });

function subjects(text: string, found: number[], query: Partial<ListQuery> = everywhere): string[] {
  const listed = bench.engine.list({
    ...{ ...everywhere, text, isByConversation: false, filters: [], kept: [] },
    ...{ ...query, found },
  });
  return bench.engine.rows(listed.map((row) => [row].flat())).map(({ subject }) => subject);
}

async function begin(kind: 'gmail' | 'zoho', mail: FakeMessage[]): Promise<FakeServer> {
  const start = kind === 'gmail' ? startGmailFake : startZohoFake;
  const fake = await bench.fake(start({ now, mail, idle: false }));
  bench.start(kind, fake);
  await bench.upToDate(kind);
  return fake;
}

test('finds words in messages whose text is not here, on both servers', async () => {
  await begin('gmail', [old('Boat', 'The harbour is closed.', ['INBOX', 'Travel'])]);
  await begin('zoho', [
    old('House', 'Behind the harbour.', ['Templates']),
    old('Thrown away', 'The harbour again.', ['Trash']),
    old('Half', 'A closed door.'),
  ]);
  expect(subjects('harbour', [])).toEqual([]);
  const { found, cut, failures } = await search('harbour');
  expect([cut, failures]).toEqual([[], []]);
  expect(subjects('harbour', found).sort()).toEqual(['Boat', 'House']);
  // Every word has to be there, and one can be in a part of the message.
  expect(subjects('x', (await search('closed harbour')).found)).toEqual(['Boat']);
  expect(subjects('x', (await search('subject:house harbour')).found)).toEqual(['House']);
  expect((await search('from:harbour')).found).toEqual([]);
  expect((await search('to:kim "the harbour"')).found).toHaveLength(2);
});

test('only the mailbox of the search is asked', async () => {
  await begin('gmail', [old('Boat', 'The harbour is closed.')]);
  await begin('zoho', [old('House', 'Behind the harbour.', ['Templates']), old('Inn', 'harbour')]);
  const named = async (query: Partial<ListQuery>) => {
    const { found } = await search('harbour', query);
    return subjects('x', found, { isEverywhere: true }).sort();
  };
  expect(await named({ isEverywhere: false })).toEqual(['Inn']);
  const inbox = { account: allAccounts, folder: 'inbox', isEverywhere: false };
  expect(await named(inbox)).toEqual(['Boat', 'Inn']);
  expect(await named({ ...inbox, folder: 'flagged' })).toEqual([]);
});

test('what is not here at all is downloaded as headers and can be read and filed', async () => {
  // The oldest message is far behind, and nothing older than a month is downloaded with its text.
  const fake = await begin('zoho', [old('Boat', 'The harbour is closed.')]);
  const search0 = fake.script.add({ on: 'command', command: 'UID FETCH', delay: 100 });
  // It comes in behind the back of the app, which has not looked again yet.
  fake.control.addMessage('INBOX', {
    raw: rawMail('Ship', 'A harbour.'),
    internaldate: new Date(startTime),
  });
  search0.remove();
  const { found } = await search('harbour');
  expect(subjects('harbour', found)).toEqual(['Ship', 'Boat']);
  const [ship = 0] = found.filter((id) => bench.engine.message(id)?.subject === 'Ship');
  expect(Buffer.from(await bench.engine.body(ship)).toString()).toContain(
    Buffer.from('A harbour.').toString('base64'),
  );
  bench.engine.act('zoho', 'INBOX', [ship], { type: 'flag' });
  await until(() =>
    fake.control.listMessages('INBOX').some(({ flags }) => flags.includes('\\Flagged')),
  );
});

test('words in other scripts and with quotes reach the server whole', async () => {
  const fake = await begin('zoho', [
    old('Weather', 'Schöne Grüße aus Zürich.'),
    old('Other', 'Nothing.'),
  ]);
  expect(subjects('x', (await search('grüße')).found)).toEqual(['Weather']);
  // It must not become a command of its own.
  expect((await search('nothing\\" ALL')).found).toEqual([]);
  expect(commands(fake)).not.toContain('CLOSE');
});

test('of many results the newest 200 are fetched, and the answer says that there are more', async () => {
  const mail = manyMails(mostFromServer + 50, 'INBOX', startTime - month).map((one, index) => ({
    ...one,
    raw: rawMail(`Mail ${index + 1}`, 'The harbour.'),
  }));
  await begin('zoho', mail);
  const { found, cut } = await search('harbour');
  expect(cut).toEqual(['zoho']);
  expect(found).toHaveLength(mostFromServer);
  const names = subjects('harbour', found);
  expect(names[0]).toBe('Mail 250');
  expect(names.at(-1)).toBe('Mail 51');
}, 20_000);

test('a folder that is wholly here is not asked about', async () => {
  const recent = { ...old('Boat', 'The harbour is closed.'), date: startTime - 60_000 };
  const fake = await begin('zoho', [recent]);
  const { length } = commands(fake);
  expect(await search('harbour')).toEqual({ found: [], cut: [], failures: [] });
  // The empty folders have nothing to ask for either.
  expect(commands(fake).slice(length)).not.toContain('UID SEARCH');
  expect(subjects('harbour', [])).toEqual(['Boat']);
});

test('an account that cannot be asked is named, and the others answer', async () => {
  const gmail = await begin('gmail', [old('Boat', 'The harbour is closed.')]);
  await begin('zoho', [old('House', 'Behind the harbour.')]);
  await gmail.stop();
  await until(() => bench.state('gmail') === 'offline');
  const { found, failures } = await search('harbour');
  expect(subjects('harbour', found)).toEqual(['House']);
  expect(failures).toEqual([{ account: 'gmail', reason: 'The server refused the connection.' }]);
});

test('a folder that the server refuses is said, and the others are searched', async () => {
  const fake = await begin('zoho', [
    old('House', 'Behind the harbour.', ['Templates']),
    old('Boat', 'The harbour is closed.'),
  ]);
  const send = '$TAG NO Not now\r\n';
  fake.script.add({ on: 'command', command: 'UID SEARCH', times: 1, send });
  const { found, failures } = await search('harbour');
  expect(found).toHaveLength(1);
  expect(failures).toEqual([{ account: 'zoho', reason: 'The server refused a request.' }]);
});

test('a search that is stopped asks for nothing more', async () => {
  const folders = ['Drafts', 'INBOX', 'Sent', 'Templates'];
  const fake = await begin(
    'zoho',
    folders.map((folder) => old(folder, 'Behind the harbour.', [folder])),
  );
  fake.script.add({ on: 'command', command: 'UID SEARCH', delay: 200 });
  const asked = () =>
    fake.control.journal().filter((entry) => JSON.stringify(entry).includes('"harbour"'));
  const searching = search('harbour');
  await until(() => asked().length > 0);
  bench.engine.stopServerSearch();
  expect(await searching).toEqual({ found: [], cut: [], failures: [] });
  // The journal has a command only when it is answered, and the next one can be on its way then.
  expect(asked().length).toBeLessThan(3);
});
