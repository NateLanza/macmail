import { connect } from 'node:net';
import { text } from 'node:stream/consumers';
import type { ImapFlow } from 'imapflow';
import { afterEach, expect, test } from 'vitest';
import { commands, manyMails, otherClient, startTime } from '../engine/testing.ts';
import type { FakeServer } from './server.ts';
import { startZohoFake, type ZohoOptions } from './zoho.ts';

const now = () => startTime;

let fake: FakeServer;
let client: ImapFlow;
async function start(options: Partial<ZohoOptions> = {}): Promise<void> {
  fake = await startZohoFake({ now, ...options });
  client = await otherClient(fake);
}
afterEach(async () => {
  await client.logout();
  await fake.stop();
});

test('announces after login what a Zoho account does, and no SPECIAL-USE', async () => {
  await start();
  expect([...client.capabilities.keys()].join(' ')).toBe(
    'IMAP4rev1 UNSELECT CHILDREN XLIST NAMESPACE IDLE MOVE ID AUTH=PLAIN SASL-IR XOAUTH2 UIDPLUS ' +
      'ESEARCH LIST-EXTENDED LIST-STATUS WITHIN LITERAL- ACL CONDSTORE',
  );
});

test('XLIST gives the roles of the folders', async () => {
  await start();
  const folders = await client.list({ listOnly: true });
  expect(commands(fake).at(-1)).toBe('XLIST');
  const roles = folders.map(({ path, flags }) => [
    path,
    [...flags].filter((flag) => !flag.startsWith('\\Has')).join(' '),
  ]);
  // imapflow keeps \Inbox to itself.
  expect(Object.fromEntries(roles)).toEqual({
    INBOX: '',
    Drafts: '\\Drafts',
    Outbox: '',
    Sent: '\\Sent',
    Snoozed: '',
    Spam: '\\Spam',
    Templates: '',
    Trash: '\\Trash',
  });
});

test('has Zoho’s folders, and an Archive folder only when asked for', async () => {
  await start();
  const paths = async () => (await client.list()).map(({ path }) => path).sort();
  const usual = ['Drafts', 'INBOX', 'Outbox', 'Sent', 'Snoozed', 'Spam', 'Templates', 'Trash'];
  expect(await paths()).toEqual(usual);
  await client.logout();
  await fake.stop();
  await start({ archive: true });
  expect(await paths()).toEqual([...usual, 'Archive'].sort());
  expect(fake.control.listMessages('Archive').length).toBeGreaterThan(0);
});

test('finds messages by their age', async () => {
  // Five messages, one minute apart. The newest is a minute old.
  await start({ mail: manyMails(5) });
  const login = Buffer.from(`\0${fake.user}\0${fake.password}`).toString('base64');
  const socket = connect(fake.port, fake.host);
  // imapflow cannot ask this.
  socket.end(
    `A AUTHENTICATE PLAIN ${login}\r\nB EXAMINE INBOX\r\n` +
      'C UID SEARCH OLDER 150\r\nD UID SEARCH YOUNGER 150\r\nE SEARCH OLDER soon\r\nF LOGOUT\r\n',
  );
  const answers = await text(socket);
  expect(answers.match(/^\* SEARCH.*$/gm)?.map((line) => line.trim())).toEqual([
    '* SEARCH 1 2 3',
    '* SEARCH 4 5',
  ]);
  expect(answers).toMatch(/^E BAD/m);
});

test('a stop and a start from a snapshot keep everything', async () => {
  await start();
  fake.control.moveMessages('INBOX', [1], 'Trash');
  const state = JSON.parse(JSON.stringify(fake.snapshot()));
  await client.logout();
  await fake.stop();
  await start({ state });
  expect(fake.snapshot()).toEqual(state);
});
