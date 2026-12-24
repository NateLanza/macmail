import type { ImapFlow } from 'imapflow';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { manyMails, otherClient, rawMail, startTime } from '../engine/testing.ts';
import { startGmailFake } from './gmail.ts';
import { allMail, spam, starred, trash } from './gmailRules.ts';
import type { FakeServer } from './server.ts';

const now = () => startTime;

let fake: FakeServer;
let client: ImapFlow;
beforeEach(async () => {
  const mail = [
    ...manyMails(1).map((message) => ({ ...message, folders: ['INBOX', 'Travel'] })),
    ...manyMails(2, 'Receipts'),
  ];
  fake = await startGmailFake({ now, mail });
  client = await otherClient(fake);
});
afterEach(async () => {
  await client.logout();
  await fake.stop();
});

/** Every copy of the message with that ID, as `folder: flags`, asked for over IMAP. */
async function copies(id: string): Promise<Record<string, string[]>> {
  const found: Record<string, string[]> = {};
  const other = await otherClient(fake);
  for (const { path, flags } of await other.list()) {
    if (flags.has('\\Noselect')) continue;
    const mailbox = await other.mailboxOpen(path, { readOnly: true });
    if (mailbox.exists === 0) continue;
    for await (const message of other.fetch('1:*', { flags: true })) {
      if (message.emailId === id)
        found[path] = [...(message.flags ?? [])].filter((flag) => flag !== '\\Recent').sort();
    }
  }
  await other.logout();
  return found;
}

async function idOf(uid: number): Promise<string> {
  const message = await client.fetchOne(`${uid}`, { uid: true }, { uid: true });
  return message ? (message.emailId ?? '') : '';
}

/** Opens the folder and gives the ID of its first message. */
async function open(path: string): Promise<string> {
  await client.mailboxOpen(path);
  return idOf(1);
}

const seen = ['\\Seen'];

test('has Gmail’s folders with their special-use flags, and its extension', async () => {
  const folders = await client.list();
  expect(client.capabilities.has('X-GM-EXT-1')).toBe(true);
  expect(folders.find(({ path }) => path === '[Gmail]')?.flags).toContain('\\Noselect');
  await expect(client.mailboxOpen('[Gmail]')).rejects.toThrow();
  const special = folders
    .filter(({ path }) => path.startsWith('[Gmail]/'))
    .map(({ path, flags }) => [path, [...flags].filter((flag) => !flag.startsWith('\\Has'))]);
  expect(Object.fromEntries(special)).toEqual({
    '[Gmail]/All Mail': ['\\All'],
    '[Gmail]/Drafts': ['\\Drafts'],
    '[Gmail]/Important': ['\\Important'],
    '[Gmail]/Sent Mail': ['\\Sent'],
    '[Gmail]/Spam': ['\\Junk'],
    '[Gmail]/Starred': ['\\Flagged'],
    '[Gmail]/Trash': ['\\Trash'],
  });
});

test('a message delivered to the Inbox is also in All Mail, with the same ID', async () => {
  const { uid } = fake.control.addMessage('INBOX', { raw: rawMail('New') });
  await client.mailboxOpen('INBOX');
  const id = await idOf(uid);
  expect(id).toMatch(/^\d{19}$/);
  expect(await copies(id)).toEqual({ INBOX: [], [allMail]: [] });
});

test('one message can have several labels', async () => {
  const id = await open('INBOX');
  await client.messageCopy('1', 'Receipts');
  await client.messageCopy('1', 'Receipts');
  expect(await copies(id)).toEqual({ INBOX: seen, Receipts: seen, Travel: seen, [allMail]: seen });
  expect(fake.control.listMessages('Receipts')).toHaveLength(3);
});

test('a flag set on one copy shows on the others', async () => {
  const id = await open('Travel');
  await client.messageFlagsAdd('1', ['\\Answered', 'Later']);
  const flags = ['Later', '\\Answered', '\\Seen'];
  expect(await copies(id)).toEqual({ INBOX: flags, Travel: flags, [allMail]: flags });
  await client.messageFlagsRemove('1', ['\\Seen']);
  expect((await copies(id)).INBOX).toEqual(['Later', '\\Answered']);
});

test('deleting from a label leaves the message in All Mail', async () => {
  const id = await open('INBOX');
  await client.messageDelete('1');
  expect(await copies(id)).toEqual({ Travel: seen, [allMail]: seen });
});

test('moving to another label changes the label only', async () => {
  const id = await open('INBOX');
  await client.messageMove('1', 'Receipts');
  expect(await copies(id)).toEqual({ Receipts: seen, Travel: seen, [allMail]: seen });
  // From All Mail, a move adds the label.
  await client.mailboxOpen(allMail);
  const uids = await client.search({ emailId: id }, { uid: true });
  await client.messageMove(uids || [], 'INBOX', { uid: true });
  expect(Object.keys(await copies(id)).sort()).toEqual(['INBOX', 'Receipts', 'Travel', allMail]);
});

test('archiving is moving from the Inbox to All Mail', async () => {
  const id = await open('INBOX');
  await client.messageMove('1', allMail);
  expect(await copies(id)).toEqual({ Travel: seen, [allMail]: seen });
  expect(fake.control.listMessages(allMail)).toHaveLength(3);
});

test.each([trash, spam])('moving to %s takes the message out of everything else', async (bin) => {
  const id = await open('INBOX');
  await client.messageMove('1', bin);
  expect(await copies(id)).toEqual({ [bin]: seen });
  // And back.
  await client.mailboxOpen(bin);
  await client.messageMove('1', 'INBOX');
  expect(await copies(id)).toEqual({ INBOX: seen, [allMail]: seen });
});

test('the star and the Starred folder agree', async () => {
  const id = await open('INBOX');
  const flagged = ['\\Flagged', '\\Seen'];
  await client.messageFlagsAdd('1', ['\\Flagged']);
  expect(await copies(id)).toEqual({
    INBOX: flagged,
    Travel: flagged,
    [allMail]: flagged,
    [starred]: flagged,
  });
  await client.messageFlagsRemove('1', ['\\Flagged']);
  expect(await copies(id)).toEqual({ INBOX: seen, Travel: seen, [allMail]: seen });
  await client.messageCopy('1', starred);
  expect((await copies(id)).Travel).toEqual(flagged);
  await client.mailboxOpen(starred);
  await client.messageDelete('1');
  expect(await copies(id)).toEqual({ INBOX: seen, Travel: seen, [allMail]: seen });
});

test('a stop and a start from a snapshot keep everything, and no ID is used twice', async () => {
  const id = await open('Receipts');
  await client.messageMove('1', trash);
  const { uid } = fake.control.addMessage('INBOX', { raw: rawMail('Short-lived') });
  await client.mailboxOpen('INBOX');
  const gone = await idOf(uid);
  await client.messageMove(String(uid), trash, { uid: true });
  await client.mailboxOpen(trash);
  await client.messageDelete('2');
  const state = JSON.parse(JSON.stringify(fake.snapshot()));
  await client.logout();
  await fake.stop();

  fake = await startGmailFake({ now, state });
  client = await otherClient(fake);
  expect(fake.snapshot()).toEqual(state);
  expect(await copies(id)).toEqual({ [trash]: seen });
  const next = fake.control.addMessage('INBOX', { raw: rawMail('Next') });
  await client.mailboxOpen('INBOX');
  expect(BigInt(await idOf(next.uid))).toBeGreaterThan(BigInt(gone));
});
