import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import PostalMime from 'postal-mime';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { startGmailFake } from '../../fakes/gmail.ts';
import { allMail } from '../../fakes/gmailRules.ts';
import type { FakeMessage, FakeServer } from '../../fakes/server.ts';
import { startZohoFake } from '../../fakes/zoho.ts';
import type { DraftChange, DraftFields } from '../../shared/drafts.ts';
import { AccountSync } from '../sync/accountSync.ts';
import { deleteFromTrash } from '../sync/draftsFolder.ts';
import {
  Bench,
  day,
  elsewhere,
  otherClient,
  outgoingMail,
  rawMail,
  settle,
  startTime,
  until,
} from '../testing.ts';

// Many of these wait for sockets, next to other tests that need the computer as well.
vi.setConfig({ testTimeout: 40_000 });

const second = 1000;
const minute = 60 * second;

type Kind = 'gmail' | 'zoho';
const kinds: Kind[] = ['gmail', 'zoho'];
const folders = {
  gmail: { drafts: '[Gmail]/Drafts', trash: '[Gmail]/Trash', sent: '[Gmail]/Sent Mail' },
  zoho: { drafts: 'Drafts', trash: 'Trash', sent: 'Sent' },
};

let bench: Bench;
let kind: Kind;
let fake: FakeServer;
/** Called after each change on the server, before anybody hears of it. */
let onServerChange: () => void;

const now = () => bench.clock.now();
const outbox = () => bench.engine.outbox;
const drafts = () => bench.engine.outbox.drafts;

beforeEach(() => {
  bench = new Bench();
  onServerChange = () => {};
});
afterEach(() => bench.close());

async function begin(which: Kind, mail: FakeMessage[] = []): Promise<void> {
  kind = which;
  const options = { now, mail, idle: false, onChanged: () => onServerChange() };
  fake = await bench.fake(which === 'gmail' ? startGmailFake(options) : startZohoFake(options));
  bench.start(which, fake);
  await bench.upToDate(which);
}

const fieldsOf = (changes: Partial<DraftFields> = {}): DraftFields => {
  const { files: _, ...fields } = outgoingMail(kind, changes);
  return fields;
};

/** Makes a draft with a window and saves it once. */
function write(changes: Partial<DraftFields> = {}): number {
  const { id } = drafts().make(kind);
  drafts().save(id, fieldsOf(changes));
  return id;
}

const inFolder = (role: 'drafts' | 'trash' | 'sent') =>
  fake.control.listMessages(folders[kind][role], { raw: true });
const subjectsIn = (path: string) =>
  fake.control
    .listMessages(path, { raw: true })
    .map(({ raw }) => /^Subject: (.*)\r$/m.exec(String(raw))?.[1]);
const copies = () => subjectsIn(folders[kind].drafts);
const trashed = () => subjectsIn(folders[kind].trash);
const listed = (id: number) =>
  drafts()
    .list()
    .find((draft) => draft.id === id);
const isCopied = (id: number) => listed(id)?.isCopied === true;

/** Lets time pass in small steps, with a moment after each for what goes over a socket. */
async function pass(isTrue: () => boolean, most = 20 * minute): Promise<void> {
  const end = now() + most;
  while (!isTrue()) {
    if (now() > end) throw new Error(`Still not so after ${most} ms on the clock: ${isTrue}`);
    bench.clock.advance(5 * second);
    const pause = () => new Promise((resolve) => setTimeout(resolve, 10));
    await pause();
    // On a busy computer the server's greeting takes longer than its limit on this clock.
    for (let count = 0; count < 50 && bench.state(kind) === 'connecting'; count++) await pause();
  }
}

/** A draft whose window is closed and whose copy is on the server. */
async function writeAndClose(subject = 'Plans'): Promise<number> {
  const id = write({ subject });
  drafts().close(id);
  await until(() => isCopied(id));
  await bench.nextCheck(kind);
  return id;
}

/** Gives all drafts new numbers. The server ends the connections that have the folder open. */
async function renumber(): Promise<void> {
  fake.control.resetUidValidity(folders[kind].drafts);
  await settle();
  bench.engine.networkReturned();
  await bench.nextCheck(kind);
  await settle();
}

/** Nothing of a draft is anywhere but where the test says. */
function expectOnServer(expected: { drafts?: string[]; trash?: string[]; sent?: string[] }): void {
  const { drafts: inDrafts = [], trash = [], sent = [] } = expected;
  expect(copies()).toEqual(inDrafts);
  expect(trashed()).toEqual(trash);
  expect(subjectsIn(folders[kind].sent)).toEqual(sent);
  if (kind === 'gmail') expect(subjectsIn(allMail).sort()).toEqual([...inDrafts, ...sent].sort());
}

/** What takes the server some time is there in the end, and nothing comes after it. */
async function staysOnServer(expected: Parameters<typeof expectOnServer>[0]): Promise<void> {
  await vi.waitFor(() => expectOnServer(expected), { timeout: 5 * second });
  await settle();
  expectOnServer(expected);
}

const big = { name: 'big.bin', type: '', content: new Uint8Array(5_000_001), contentId: null };
const small = { name: 'a.txt', type: 'text/plain', content: Buffer.from('A'), contentId: null };

describe.each(kinds)('on the %s fake', (which) => {
  test('a copy is made 30 seconds after the last change, and one every 2 minutes', async () => {
    await begin(which);
    const counts: number[] = [];
    onServerChange = () => counts.push(copies().length);
    const id = write({ subject: 'One' });
    bench.clock.advance(20 * second);
    drafts().save(id, fieldsOf({ subject: 'Two' }));
    bench.clock.advance(29 * second);
    await settle();
    expect(copies()).toEqual([]);
    expect(isCopied(id)).toBe(false);
    bench.clock.advance(second);
    await until(() => isCopied(id));
    expectOnServer({ drafts: ['Two'] });
    const first = now();

    // While somebody goes on writing.
    const times: number[] = [];
    const rounds = vi.spyOn(AccountSync.prototype, 'inFolder');
    for (let step = 1; now() < first + 7 * minute; step++) {
      drafts().save(id, fieldsOf({ subject: `Step ${step}` }));
      bench.clock.advance(10 * second);
      // A copy that is due has been begun by now, and nothing else has.
      await Promise.all(rounds.mock.results.map(({ value }) => value));
      if (copies()[0] === `Step ${step}`) times.push(now() - first);
    }
    rounds.mockRestore();
    expect(times).toEqual([2 * minute, 4 * minute, 6 * minute]);
    await pass(() => isCopied(id));
    await staysOnServer({ drafts: [listed(id)?.subject ?? ''] });
    // From the first copy on there has always been one, and never more than two.
    expect(counts[0]).toBe(1);
    expect(new Set(counts)).toEqual(new Set([1, 2]));
  });

  test('closing makes the copy at once, and it is complete', async () => {
    await begin(which);
    const { id } = drafts().make(kind);
    const half = { name: '', address: 'sam@' };
    const fields = fieldsOf({
      to: [{ name: 'Kim Example', address: 'kim@example.com' }, half],
      cc: [{ name: '', address: 'not yet, "an address' }],
      bcc: [{ name: 'Nobody Knows', address: 'secret@example.com' }],
      subject: 'Grüße\r\nund mehr',
      html: '<p>Grüße <img src="cid:one"></p>',
      text: 'Grüße',
      inReplyTo: '<b@example.com>',
      references: ['<a@example.com>', '<b@example.com>'],
    });
    drafts().save(id, fields);
    drafts().addFile(id, small);
    drafts().addFile(id, { ...small, name: 'one.png', type: 'image/png', contentId: 'one' });
    drafts().close(id);
    await until(() => isCopied(id));
    const [copy] = inFolder('drafts');
    expect(new Set(copy?.flags)).toEqual(new Set(['\\Draft', '\\Seen']));
    expect(String(copy?.raw)).toMatch(/^X-MacMail-Draft: [\w-]{36} 3\r$/im);
    const email = await PostalMime.parse(copy?.raw ?? '');
    expect(email).toMatchObject({
      to: [{ name: 'Kim Example', address: 'kim@example.com' }],
      bcc: [{ name: 'Nobody Knows', address: 'secret@example.com' }],
      subject: 'Grüße und mehr',
      inReplyTo: '<b@example.com>',
      references: '<a@example.com> <b@example.com>',
    });
    expect(email.html).toContain('Grüße <img src="cid:one">');
    expect(email.attachments.map(({ filename }) => filename)).toEqual(['one.png', 'a.txt']);
    // What was half typed is still here, exactly as it was.
    expect(drafts().open(id).fields).toEqual(fields);
  });

  test('one with more than 5 MB of files is copied only when it is closed', async () => {
    await begin(which);
    const id = write();
    drafts().addFile(id, big);
    bench.clock.advance(10 * minute);
    await settle();
    expect(copies()).toEqual([]);
    drafts().close(id);
    await until(() => isCopied(id));
    expectOnServer({ drafts: ['Plans'] });
  });

  test('without a connection a draft waits, and is copied when there is one', async () => {
    await begin(which);
    const rule = fake.script.add({ on: 'command', match: /./, close: 'reset' });
    bench.engine.networkReturned();
    await until(() => bench.state(kind) === 'offline');
    const id = write({ subject: 'One' });
    drafts().save(id, fieldsOf({ subject: 'Two' }));
    drafts().close(id);
    bench.clock.advance(minute);
    await settle();
    expect(listed(id)).toMatchObject({ subject: 'Two', isCopied: false });
    rule.remove();
    bench.engine.networkReturned();
    await until(() => isCopied(id));
    expectOnServer({ drafts: ['Two'] });
  });

  test('a connection lost at any point of a copy still leads to exactly one', async () => {
    await begin(which);
    const id = write({ subject: 'Version 0' });
    drafts().close(id);
    await until(() => isCopied(id));
    const lost = { close: 'reset', drop: true, times: 1 } as const;
    const commands = ['APPEND', 'UID MOVE', 'UID STORE', 'UID EXPUNGE'];
    let version = 0;
    for (const on of ['command', 'response'] as const) {
      for (const command of commands) {
        version += 1;
        const rule = fake.script.add({
          ...{ on, command, ...lost },
          ...(on === 'response' ? { untagged: false } : {}),
        });
        drafts().open(id);
        drafts().save(id, fieldsOf({ subject: `Version ${version}` }));
        drafts().close(id);
        await pass(() => isCopied(id) && copies().length === 1, 3 * minute);
        await pass(() => trashed().length === 0, 3 * minute);
        rule.remove();
        expectOnServer({ drafts: [`Version ${version}`] });
      }
    }
  });

  test('a folder with new numbers is looked through, and there is still one copy', async () => {
    await begin(which);
    const id = await writeAndClose();
    await renumber();
    expect(isCopied(id)).toBe(true);
    expectOnServer({ drafts: ['Plans'] });
    // And right before the older copy goes.
    drafts().open(id);
    drafts().save(id, fieldsOf({ subject: 'Later' }));
    fake.control.resetUidValidity(folders[kind].drafts);
    drafts().close(id);
    await pass(() => isCopied(id) && copies().length === 1);
    expectOnServer({ drafts: ['Later'] });
  });

  test('of a discarded draft one copy ends in Trash', async () => {
    await begin(which);
    const id = await writeAndClose('Current');
    drafts().discard(id);
    expect(drafts().list()).toEqual([]);
    expect(() => drafts().open(id)).toThrow(expect.objectContaining({ code: 'message-gone' }));
    await until(() => copies().length === 0);
    await staysOnServer({ trash: ['Current'] });

    // One that has changed since the copy, while nothing can be reached.
    const other = await writeAndClose('Older');
    drafts().open(other);
    const rule = fake.script.add({ on: 'command', match: /./, close: 'reset' });
    drafts().save(other, fieldsOf({ subject: 'Newer' }));
    drafts().discard(other);
    await until(() => bench.state(kind) === 'offline');
    rule.remove();
    bench.engine.networkReturned();
    await until(() => copies().length === 0);
    await staysOnServer({ trash: ['Current', 'Newer'] });

    // One that never had a copy.
    drafts().discard(write({ subject: 'Quick' }));
    await until(() => trashed().length === 3);
    await staysOnServer({ trash: ['Current', 'Newer', 'Quick'] });
  });

  test('what is sent has nothing of the draft, and the copy goes when it was accepted', async () => {
    await begin(which);
    fake.smtp.failAlways({ at: 'end', does: '451 Later' });
    const id = write({ bcc: [{ name: '', address: 'secret@example.com' }] });
    drafts().addFile(id, small);
    drafts().close(id);
    await until(() => isCopied(id));
    const message = await outbox().sendDraft(id);
    expect(drafts().list()).toEqual([]);
    await until(() => outbox().history(message)?.message.state === 'retrying');
    await pass(() => (outbox().history(message)?.attempts.length ?? 0) > 2);
    await settle();
    expect(copies()).toEqual(['Plans']);
    fake.smtp.failAlways();
    await pass(() => outbox().history(message)?.message.state === 'confirmed');
    await until(() => copies().length === 0);
    await staysOnServer({ sent: ['Plans'] });
    const [sent] = fake.smtp.taken;
    expect(sent?.to).toEqual(['kim@example.com', 'secret@example.com']);
    for (const source of [sent?.source, inFolder('sent')[0]?.raw]) {
      expect(String(source)).not.toMatch(/^(?:Bcc|X-MacMail-Draft):|secret@/im);
      expect(String(source)).toContain('filename=a.txt');
    }
    expect(inFolder('sent')[0]?.flags).toEqual(['\\Seen']);
  });

  test('after undo the copy belongs to the draft again', async () => {
    await begin(which);
    const id = await writeAndClose();
    const message = await outbox().sendDraft(id, now() + minute);
    expect(drafts().list()).toEqual([]);
    expect(outbox().takeBack(message)).toBe(id);
    expect(outbox().list()).toEqual([]);
    expect(listed(id)).toMatchObject({ subject: 'Plans', isOpen: true });
    drafts().save(id, fieldsOf({ subject: 'Better' }));
    drafts().close(id);
    await until(() => isCopied(id));
    await staysOnServer({ drafts: ['Better'] });
  });

  test('a draft that is sent before its first copy leaves none', async () => {
    await begin(which);
    const message = await outbox().sendDraft(write());
    await pass(() => outbox().history(message)?.message.state === 'confirmed');
    await pass(() => now() > startTime + 10 * minute);
    expectOnServer({ sent: ['Plans'] });
  });

  describe('changes from elsewhere', () => {
    const remove = () =>
      elsewhere(fake, folders[kind].drafts, (client) => client.messageDelete('1:*', { uid: true }));

    test('a draft that was deleted elsewhere goes', async () => {
      await begin(which);
      const id = await writeAndClose();
      const seen: DraftChange[] = [];
      drafts().on('changed', (change) => seen.push(change));
      await remove();
      await bench.nextCheck(kind);
      await until(() => drafts().list().length === 0);
      expect(seen.at(-1)).toEqual({ account: kind, id, draft: null });
      await pass(() => now() > startTime + 10 * minute);
      expect(copies()).toEqual([]);
    });

    test('also when that happened while the app was not there', async () => {
      await begin(which);
      await writeAndClose();
      await bench.engine.stopAccount(kind);
      await remove();
      await bench.restart();
      expect(drafts().list()).toHaveLength(1);
      bench.start(kind, fake);
      await until(() => drafts().list().length === 0);
    });

    test('and when the user deletes the copy in the app itself', async () => {
      await begin(which);
      await writeAndClose();
      const path = folders[kind].drafts;
      bench.engine.act(kind, path, bench.engine.messageIds(kind, path), { type: 'trash' });
      await until(() => copies().length === 0);
      await bench.nextCheck(kind);
      await until(() => drafts().list().length === 0);
      expectOnServer({ trash: ['Plans'] });
    });

    test('one that was edited elsewhere goes, and what was made of it stays', async () => {
      await begin(which);
      await writeAndClose();
      const raw = rawMail('Edited');
      await elsewhere(fake, folders[kind].drafts, async (client) => {
        await client.append(folders[kind].drafts, raw, ['\\Draft']);
        await client.messageDelete('1', { uid: true });
      });
      await bench.nextCheck(kind);
      await until(() => drafts().list().length === 0);
      await settle();
      expect(copies()).toEqual(['Edited']);
    });

    test('one with an open window stays and is copied again', async () => {
      await begin(which);
      const id = await writeAndClose();
      drafts().open(id);
      await remove();
      await bench.nextCheck(kind);
      await pass(() => copies().length === 1);
      expect(listed(id)).toMatchObject({ subject: 'Plans', isOpen: true });
    });

    test('one with a change since the copy stays and is copied again', async () => {
      await begin(which);
      const id = await writeAndClose();
      drafts().open(id);
      const refusal = fake.script.add({
        ...{ on: 'command', command: 'APPEND', send: '$TAG NO Not now\r\n' },
      });
      drafts().save(id, fieldsOf({ subject: 'Changed' }));
      drafts().close(id);
      await until(() => refusal.hits > 0);
      await remove();
      refusal.remove();
      await bench.nextCheck(kind);
      await settle();
      expect(listed(id)).toMatchObject({ subject: 'Changed' });
      // What the server has refused once is tried again with the next version.
      drafts().open(id);
      drafts().save(id, fieldsOf({ subject: 'Changed again' }));
      drafts().close(id);
      await until(() => isCopied(id));
      await settle();
      expect(copies()).toEqual(['Changed again']);
    });

    test('a check that did not work or did not show everything says nothing', async () => {
      await begin(which);
      const id = await writeAndClose();
      fake.control.addMessage(folders[kind].drafts, { raw: rawMail('Other') });
      const mailbox = folders[kind].drafts;
      const rule = fake.script.add({
        ...{ on: 'command', command: 'UID FETCH', mailbox, send: '$TAG NO Cannot read that\r\n' },
      });
      await bench.restart();
      bench.start(kind, fake);
      await until(() => rule.hits > 0);
      await settle();
      expect(isCopied(id)).toBe(true);
      expect(copies()).toEqual(['Plans', 'Other']);
    });

    test('a copy behind many old messages is not taken for gone', async () => {
      await begin(which);
      const id = await writeAndClose();
      // Somebody has moved a lot of old drafts there.
      const internaldate = new Date(startTime - 30 * day);
      for (let index = 0; index < 120; index++) {
        fake.control.addMessage(folders[kind].drafts, {
          raw: rawMail(`Old ${index}`),
          internaldate,
        });
      }
      await bench.nextCheck(kind);
      await settle();
      expect(isCopied(id)).toBe(true);
      expect(copies()).toHaveLength(121);
    });

    test('with new numbers it goes only when its header is not found', async () => {
      await begin(which);
      const id = await writeAndClose();
      await renumber();
      expect(isCopied(id)).toBe(true);
      await remove();
      await renumber();
      await until(() => drafts().list().length === 0);
    });
  });

  describe('a draft of another program', () => {
    const raw = () =>
      [
        'From: "Alex Marlow" <alex@example.com>',
        'To: Team: "Kim Example" <kim@example.com>, sam@example.com;',
        'Cc: pat@example.com',
        'Bcc: secret@example.com',
        'Subject: Written elsewhere',
        'Message-ID: <elsewhere@example.com>',
        'In-Reply-To: <b@example.com>',
        'References: <a@example.com> <b@example.com>',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary=x',
        '',
        '--x',
        'Content-Type: multipart/alternative; boundary=y',
        '',
        '--y\r\nContent-Type: text/plain\r\n\r\nHello.',
        '--y\r\nContent-Type: text/html\r\n\r\n<p>Hello. <img src="cid:one"></p>',
        '--y--',
        '--x',
        'Content-Type: image/png; name=one.png\r\nContent-ID: <one>\r\n\r\nPNG',
        '--x',
        'Content-Type: text/plain\r\nContent-Disposition: attachment; filename=a.txt\r\n\r\nA',
        '--x--',
        '',
      ].join('\r\n');
    const foreign = (): FakeMessage => ({
      folders: [folders[which].drafts],
      raw: raw(),
      date: startTime - minute,
      flags: ['\\Draft', '\\Seen'],
    });
    const idInDrafts = () => bench.engine.messageIds(kind, folders[kind].drafts)[0] ?? 0;

    test('is opened with all that is in it, and twice as the same draft', async () => {
      await begin(which, [foreign()]);
      const [draft, same] = await Promise.all([
        bench.engine.openDraft(idInDrafts()),
        bench.engine.openDraft(idInDrafts()),
      ]);
      expect(same).toEqual(draft);
      expect(draft.fields).toEqual({
        account: kind,
        from: { name: 'Alex Marlow', address: 'alex@example.com' },
        to: [
          { name: 'Kim Example', address: 'kim@example.com' },
          { name: '', address: 'sam@example.com' },
        ],
        cc: [{ name: '', address: 'pat@example.com' }],
        bcc: [{ name: '', address: 'secret@example.com' }],
        subject: 'Written elsewhere',
        html: expect.stringContaining('<p>Hello. <img src="cid:one"></p>'),
        text: expect.stringContaining('Hello.'),
        inReplyTo: '<b@example.com>',
        references: ['<a@example.com>', '<b@example.com>'],
      });
      expect(draft.files).toMatchObject([
        { name: 'one.png', type: 'image/png', contentId: 'one' },
        { name: 'a.txt', type: 'text/plain', contentId: null },
      ]);
      expect(String(Buffer.from(draft.files[1]?.content ?? []))).toMatch(/^A\s*$/);
      // Looking at it, and saving the same, changes nothing on the server.
      drafts().save(draft.id, draft.fields);
      drafts().close(draft.id);
      await pass(() => now() > startTime + 5 * minute);
      expect(drafts().list()).toEqual([]);
      expect(inFolder('drafts').map((copy) => String(copy.raw))).toEqual([raw()]);
    });

    test('is replaced by ours at the first change, and goes to Trash', async () => {
      await begin(which, [foreign()]);
      const { id, fields } = await bench.engine.openDraft(idInDrafts());
      const seen: string[][] = [];
      onServerChange = () => seen.push(copies() as string[]);
      drafts().save(id, { ...fields, subject: 'Mine' });
      drafts().close(id);
      await until(() => isCopied(id));
      await pass(() => copies().length === 1);
      expectOnServer({ drafts: ['Mine'], trash: ['Written elsewhere'] });
      expect(inFolder('trash').map((copy) => String(copy.raw))).toEqual([raw()]);
      // Ours was there first.
      expect(seen[0]?.toSorted()).toEqual(['Mine', 'Written elsewhere']);
      // It is still the same draft, by its new copy.
      await bench.nextCheck(kind);
      expect((await bench.engine.openDraft(idInDrafts())).id).toBe(id);
    });

    test.each(['discard', 'send'] as const)('goes to Trash after %s', async (what) => {
      await begin(which, [foreign()]);
      const { id } = await bench.engine.openDraft(idInDrafts());
      if (what === 'discard') drafts().discard(id);
      else await outbox().sendDraft(id);
      await pass(() => copies().length === 0);
      await until(() => trashed().length > 0);
      await settle();
      expect(inFolder('trash').map((copy) => String(copy.raw))).toEqual([raw()]);
      expect(fake.smtp.taken).toHaveLength(what === 'send' ? 1 : 0);
    });

    test('is not taken for ours, even with our header in it', async () => {
      await begin(which);
      const id = await writeAndClose();
      // Another program has saved it anew and left the header as it was.
      const [ours] = inFolder('drafts');
      const kept = String(ours?.raw)
        .replace('Subject: Plans', 'Subject: Kept')
        .replace(/^Message-ID: .*$/m, 'Message-ID: <another@example.com>');
      await elsewhere(fake, folders[kind].drafts, async (client) => {
        await client.append(folders[kind].drafts, kept, ['\\Draft']);
        await client.messageDelete(String(ours?.uid), { uid: true });
      });
      drafts().open(id);
      drafts().save(id, fieldsOf({ subject: 'Ours' }));
      drafts().close(id);
      await until(() => isCopied(id));
      await settle();
      expect(copies().sort()).toEqual(['Kept', 'Ours']);
    });

    test('is never deleted for good, whatever happens to ours next to it', async () => {
      await begin(which, [foreign()]);
      const id = await writeAndClose();
      drafts().open(id);
      drafts().save(id, fieldsOf({ subject: 'Again' }));
      drafts().close(id);
      await until(() => isCopied(id));
      drafts().discard(id);
      await until(() => copies().length === 1);
      const message = await outbox().sendDraft(write({ subject: 'Sent' }));
      await pass(() => outbox().history(message)?.message.state === 'confirmed');
      await staysOnServer({ drafts: ['Written elsewhere'], trash: ['Again'], sent: ['Sent'] });
    });
  });
});

test('in the Trash of Gmail only a copy of that very draft is deleted for good', async () => {
  await begin('gmail');
  const id = await writeAndClose('Discarded');
  const mark = /^X-MacMail-Draft: (\S+) /im.exec(String(inFolder('drafts')[0]?.raw))?.[1] ?? '';
  drafts().discard(id);
  await until(() => trashed().length === 1);
  fake.control.addMessage(folders.gmail.trash, { raw: rawMail('Other') });
  const client = await otherClient(fake);
  await client.mailboxOpen(folders.gmail.trash);
  const messages = await client.fetchAll('1:*', { uid: true });
  const ids = messages.map(({ emailId }) => emailId ?? '');
  await deleteFromTrash(client, folders.gmail.trash, 'another-mark', ids);
  expect(trashed()).toEqual(['Discarded', 'Other']);
  await deleteFromTrash(client, folders.gmail.trash, mark, ids);
  expect(trashed()).toEqual(['Other']);
  await client.logout();
});

test('without a folder for drafts everything stays on this computer', async () => {
  await begin('zoho');
  fake.control.deleteMailbox('Drafts');
  await bench.nextCheck('zoho');
  const id = write();
  drafts().close(id);
  await pass(() => now() > startTime + 10 * minute);
  expect(listed(id)).toMatchObject({ subject: 'Plans', isCopied: false });
  drafts().discard(id);
  await until(() => trashed().length === 1);
  const message = await outbox().sendDraft(write({ subject: 'Sent' }));
  await pass(() => outbox().history(message)?.message.state === 'confirmed');
  expect(drafts().list()).toEqual([]);
  // As soon as there is one, it is used.
  const next = write({ subject: 'Next' });
  drafts().close(next);
  fake.control.createMailbox('Drafts');
  await pass(() => isCopied(next));
  expect(copies()).toEqual(['Next']);
});

test('an account that does not run has drafts, and the copy comes later', async () => {
  await begin('zoho');
  await bench.engine.stopAccount('zoho');
  const id = write();
  const file = drafts().addFile(id, small);
  drafts().addFile(id, { ...small, name: 'b.txt' });
  drafts().removeFile(id, file);
  await expect(outbox().sendDraft(id)).rejects.toMatchObject({ code: 'account-not-running' });
  drafts().close(id);
  await bench.restart();
  expect(listed(id)).toMatchObject({ subject: 'Plans', isOpen: false, isCopied: false });
  expect(drafts().open(id).files).toMatchObject([{ name: 'b.txt', type: 'text/plain' }]);
  drafts().close(id);
  bench.start('zoho', fake);
  await until(() => isCopied(id));
  expect(copies()).toEqual(['Plans']);
});

test('a file is in a draft once, and out of it for good, however often it is asked for', async () => {
  kind = 'zoho';
  const id = write();
  const other = write();
  const names = () =>
    drafts()
      .open(id)
      .files.map((file) => file.name);
  const key = randomUUID();
  const first = drafts().addFile(id, small, key);
  // The engine stopped before the window had the answer.
  await bench.restart();
  expect(drafts().addFile(id, small, key)).toBe(first);
  expect(names()).toEqual(['a.txt']);
  // The same file can be attached twice, and the key counts for one draft only.
  drafts().addFile(id, small, 'b24c5b6e-7c1c-4a53-9d9b-0d3f4b2f6f0e');
  expect(drafts().addFile(other, small, key)).not.toBe(first);
  expect(names()).toEqual(['a.txt', 'a.txt']);

  drafts().removeFile(id, first);
  drafts().removeFile(id, first);
  expect(names()).toEqual(['a.txt']);
  expect(drafts().open(other).files).toHaveLength(1);
  drafts().discard(id);
  const gone = expect.objectContaining({ code: 'message-gone' });
  expect(() => drafts().addFile(id, small, key)).toThrow(gone);
  expect(() => drafts().removeFile(id, first)).toThrow(gone);
});

test('one that nobody saved is thrown away, and the others say whether they had a window', () => {
  kind = 'zoho';
  const empty = drafts().make('zoho');
  expect(empty.fields).toMatchObject({ account: 'zoho', to: [], subject: '', html: null });
  drafts().close(empty.id);
  expect(drafts().list()).toEqual([]);
  const unchanged = drafts().make('zoho');
  const closed = write({ subject: 'Closed' });
  drafts().close(closed);
  bench.clock.advance(1);
  const open = write({ subject: 'Open' });
  bench.engine.outbox.removeAllListeners();
  return bench.restart().then(() => {
    // Only the engine is another one. The window of this draft can still be there.
    drafts().forgetUnchanged([unchanged.id]);
    expect(listed(unchanged.id)).toMatchObject({ isOpen: true });
    drafts().forgetUnchanged([]);
    expect(drafts().list()).toMatchObject([
      { id: open, subject: 'Open', isOpen: true, isCopied: false },
      { id: closed, subject: 'Closed', isOpen: false, isCopied: false },
    ]);
    expect(() => drafts().save(empty.id, fieldsOf())).toThrow(
      expect.objectContaining({ code: 'message-gone' }),
    );
  });
});

test('what cannot be sent stays a draft, and what is saved meanwhile is sent too', async () => {
  await begin('zoho');
  const id = write({ to: [] });
  await expect(outbox().sendDraft(id)).rejects.toMatchObject({ code: 'unfit-message' });
  drafts().save(id, fieldsOf({ to: [{ name: '', address: 'sam@' }] }));
  await expect(outbox().sendDraft(id)).rejects.toMatchObject({ code: 'unfit-message' });
  drafts().save(id, fieldsOf());
  const file = drafts().addFile(id, { ...big, content: new Uint8Array(20_000_000) });
  await expect(outbox().sendDraft(id)).rejects.toMatchObject({ code: 'unfit-message' });
  expect(outbox().list()).toEqual([]);
  expect(drafts().open(id).files).toHaveLength(1);
  drafts().removeFile(id, file);

  const sending = outbox().sendDraft(id);
  drafts().save(id, fieldsOf({ subject: 'The last word' }));
  await sending;
  await expect(outbox().sendDraft(id)).rejects.toMatchObject({ code: 'message-gone' });
  await until(() => fake.smtp.taken.length === 1);
  expect(String(fake.smtp.taken[0]?.source)).toContain('Subject: The last word');
});

test('an unchanged draft that cannot be thrown away is no failure', () => {
  kind = 'zoho';
  const unchanged = drafts().make('zoho');
  const database = new DatabaseSync(join(bench.directory, 'outbox.db'));
  database.exec(`CREATE TRIGGER no_room BEFORE DELETE ON drafts
    BEGIN SELECT RAISE(ABORT, 'full'); END`);
  drafts().forgetUnchanged([]);
  expect(listed(unchanged.id)).toBeDefined();
  database.exec('DROP TRIGGER no_room');
  database.close();
  drafts().forgetUnchanged([]);
  expect(listed(unchanged.id)).toBeUndefined();
});

test('when a write fails, there is still either the draft or the message', async () => {
  await begin('zoho');
  const id = write();
  drafts().addFile(id, small);
  const database = new DatabaseSync(join(bench.directory, 'outbox.db'));
  const fail = (when: string) =>
    database.exec(`CREATE TRIGGER no_room BEFORE ${when}
      BEGIN SELECT RAISE(ABORT, 'full'); END`);
  const failing = expect.objectContaining({ code: 'not-saved' });
  for (const when of [
    "UPDATE OF state ON drafts WHEN NEW.state = 'sent'",
    'DELETE ON draft_files',
  ]) {
    fail(when);
    await expect(outbox().sendDraft(id)).rejects.toEqual(failing);
    database.exec('DROP TRIGGER no_room');
    expect(outbox().list()).toEqual([]);
    expect(drafts().open(id).files).toHaveLength(1);
  }
  const message = await outbox().sendDraft(id, now() + minute);
  for (const when of [
    "UPDATE OF state ON drafts WHEN NEW.state = 'open'",
    'INSERT ON draft_files',
  ]) {
    fail(when);
    expect(() => outbox().takeBack(message)).toThrow(failing);
    database.exec('DROP TRIGGER no_room');
    expect(outbox().list()).toMatchObject([{ id: message, state: 'waiting' }]);
    expect(drafts().list()).toEqual([]);
  }
  database.close();
  expect(outbox().takeBack(message)).toBe(id);
  expect(drafts().open(id).files).toHaveLength(1);
});

test('a draft that goes to another account leaves its copy in the old one until then', async () => {
  await begin('zoho');
  const id = await writeAndClose();
  const other = await bench.fake(startGmailFake({ now, mail: [], idle: false }));
  drafts().open(id);
  drafts().save(id, { ...fieldsOf(), account: 'gmail' });
  drafts().close(id);
  await pass(() => now() > startTime + 10 * minute);
  expect(copies()).toEqual(['Plans']);
  bench.start('gmail', other);
  await until(() => copies().length === 0);
  expect(other.control.listMessages('[Gmail]/Drafts')).toHaveLength(1);
  expect(listed(id)).toMatchObject({ account: 'gmail', isCopied: true });
});
