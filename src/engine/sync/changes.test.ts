import { afterEach, beforeEach, expect, test } from 'vitest';
import { startGmailFake } from '../../fakes/gmail.ts';
import type { FakeServer } from '../../fakes/server.ts';
import { startZohoFake } from '../../fakes/zoho.ts';
import { Bench, commands, elsewhere, manyMails, rawMail, settle, until } from '../testing.ts';

let bench: Bench;
beforeEach(() => {
  bench = new Bench();
});
afterEach(() => bench.close());

const now = () => bench.clock.now();

const providers = [
  {
    kind: 'gmail',
    starting: startGmailFake,
    trash: '[Gmail]/Trash',
    other: 'Travel',
    everywhere: ['INBOX', 'Travel', '[Gmail]/All Mail', '[Gmail]/Starred', '[Gmail]/Trash'],
  },
  {
    kind: 'zoho',
    starting: startZohoFake,
    trash: 'Trash',
    other: 'Sent',
    everywhere: ['INBOX', 'Sent', 'Trash'],
  },
] as const;

/** Compares subjects and flags, folder by folder. */
function expectSame(kind: string, fake: FakeServer, paths: readonly string[]): void {
  for (const path of paths) {
    const server = fake.control.listMessages(path, { raw: true }).map(({ raw, flags }) => ({
      subject: /^Subject: (.*)$/m.exec(String(raw))?.[1]?.trim(),
      unread: !flags.includes('\\Seen'),
      flagged: flags.includes('\\Flagged'),
      answered: flags.includes('\\Answered'),
    }));
    const { messages } = bench.engine.page(kind, path, 0, 1000);
    const cached = messages.map(({ subject, unread, flagged, answered }) => ({
      subject,
      unread,
      flagged,
      answered,
    }));
    const bySubject = (a: { subject?: unknown }, b: { subject?: unknown }) =>
      String(a.subject).localeCompare(String(b.subject));
    expect(cached.sort(bySubject), path).toEqual(server.sort(bySubject));
    const folder = bench.engine.folders(kind).find((one) => one.path === path);
    expect(folder, path).toMatchObject({
      total: server.length,
      unread: server.filter(({ unread }) => unread).length,
    });
  }
}

for (const { kind, starting, trash, other, everywhere } of providers) {
  test(`${kind}: new mail arrives by push within 5 seconds`, async () => {
    const fake = await bench.fake(starting({ now }));
    bench.start(kind, fake);
    await bench.upToDate(kind);
    await until(() => commands(fake).includes('IDLE'));
    await settle();
    bench.changed = [];
    // The test clock stands still, so no regular check can find it.
    fake.control.addMessage('INBOX', { raw: rawMail('Pushed') });
    await until(() => bench.subjects(kind, 'INBOX').includes('Pushed'), 5000);
    expect(bench.changed).toContain('INBOX');
  });

  test(`${kind}: without push, new mail arrives with the next check`, async () => {
    const fake = await bench.fake(starting({ now, idle: false }));
    bench.start(kind, fake);
    await bench.upToDate(kind);
    fake.control.addMessage('INBOX', { raw: rawMail('Not pushed') });
    bench.clock.advance(29_999);
    await settle();
    expect(bench.subjects(kind, 'INBOX')).not.toContain('Not pushed');
    bench.changed = [];
    bench.clock.advance(1);
    await until(() => bench.subjects(kind, 'INBOX').includes('Not pushed'));
    await until(() => bench.changed.includes('INBOX'));
    expect(commands(fake)).not.toContain('IDLE');
  });

  test(`${kind}: one check finds what another mail program did`, async () => {
    const mail = [...manyMails(6), ...manyMails(5, other)].map((message, index) => ({
      ...message,
      raw: rawMail(`Mail ${index + 1}`),
    }));
    const fake = await bench.fake(starting({ now, mail, idle: false }));
    bench.start(kind, fake);
    await bench.upToDate(kind);
    expectSame(kind, fake, everywhere);

    await elsewhere(fake, 'INBOX', async (client) => {
      await client.messageFlagsAdd('1', ['\\Flagged'], { uid: true });
      await client.messageFlagsRemove('2', ['\\Seen'], { uid: true });
      await client.messageMove('3', trash, { uid: true });
      await client.messageMove('4', other, { uid: true });
      await client.messageDelete('5', { uid: true });
    });
    await elsewhere(fake, other, async (client) => {
      await client.messageFlagsAdd('1', ['\\Answered'], { uid: true });
      await client.messageMove('2', 'INBOX', { uid: true });
      await client.messageDelete('3', { uid: true });
    });
    await bench.nextCheck(kind);
    expectSame(kind, fake, everywhere);
    expect(bench.subjects(kind, trash)).toEqual(['Mail 3']);
    expect(bench.subjects(kind, other)).toContain('Mail 4');
    expect(bench.subjects(kind, 'INBOX')).toContain('Mail 8');
  });

  test(`${kind}: when a folder is numbered anew, nobody sees it doubled or half empty`, async () => {
    const fake = await bench.fake(starting({ now, mail: manyMails(450), idle: false }));
    bench.start(kind, fake);
    await bench.upToDate(kind);
    const expected = bench.subjects(kind, 'INBOX');
    expect(expected).toHaveLength(450);

    // One message more, so that the end of the change can be seen.
    fake.control.addMessage('INBOX', { raw: rawMail('Extra') });
    fake.control.resetUidValidity('INBOX', { uids: 'shuffle', seed: 7 });
    fake.control.clearJournal();
    const seen = new Set<string>();
    let isWatching = true;
    const watching = (async () => {
      while (isWatching) {
        seen.add(bench.subjects(kind, 'INBOX').sort().join());
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();
    // The server closes connections that have the folder open, and then a wait comes first.
    bench.clock.advance(30_000);
    await until(() => {
      if (bench.state(kind) === 'offline') bench.clock.advance(10_000);
      return bench.subjects(kind, 'INBOX').includes('Extra');
    });
    await bench.upToDate(kind);
    isWatching = false;
    await watching;
    expect([...seen]).toEqual([expected.toSorted().join(), [...expected, 'Extra'].sort().join()]);

    // The new numbers are the ones in use: a flag set by number shows on the right message.
    const [target] = fake.control.listMessages('INBOX', { raw: true });
    const subject = /^Subject: (.*)$/m.exec(String(target?.raw))?.[1]?.trim();
    fake.control.setFlags('INBOX', [target?.uid ?? 0], ['\\Flagged'], 'add');
    await bench.nextCheck(kind);
    const flagged = bench.engine.page(kind, 'INBOX', 0, 1000).messages.filter((one) => one.flagged);
    expect(flagged.map((one) => one.subject)).toEqual([subject]);
  });
}

test('push goes on after its connection was lost', async () => {
  const fake = await bench.fake(startZohoFake({ now }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  const idling = () => commands(fake).filter((name) => name === 'IDLE').length;
  await until(() => idling() === 1);
  const watcher = fake.control.sessions().find(({ mailbox }) => mailbox === 'INBOX');
  fake.control.disconnect(watcher?.session ?? 0);
  await settle();
  expect(bench.state('zoho')).toBe('up-to-date');
  bench.clock.advance(10_000);
  await until(() => idling() === 2);
  await settle();
  fake.control.addMessage('INBOX', { raw: rawMail('Pushed again') });
  await until(() => bench.subjects('zoho', 'INBOX').includes('Pushed again'));
});

const idles = (fake: FakeServer) => commands(fake).filter((name) => name === 'IDLE').length;

test('push is back 10 seconds after every loss of its connection, not only the first', async () => {
  const fake = await bench.fake(startZohoFake({ now }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  for (let times = 1; times <= 4; times++) {
    await until(() => idles(fake) === times);
    await settle();
    const listening = fake.control
      .journal()
      .flatMap((entry) => (entry.type === 'imap' && entry.command === 'IDLE' ? entry.session : []));
    fake.control.disconnect(listening.at(-1) ?? 0);
    await settle();
    bench.clock.advance(9_999);
    await settle();
    expect(idles(fake)).toBe(times);
    bench.clock.advance(1);
  }
  await until(() => idles(fake) === 5);
});

for (const [what, answer] of [
  ['refuses', { send: '$TAG NO Busy, try again later\r\n' }],
  ['closes the connection at', { close: 'reset' }],
] as const) {
  test(`when the server ${what} IDLE, it is tried again after the usual waits`, async () => {
    const fake = await bench.fake(startZohoFake({ now }));
    const rule = fake.script.add({ on: 'command', command: 'IDLE', times: 3, ...answer });
    bench.start('zoho', fake);
    await until(() => rule.hits === 1);
    await settle();
    bench.clock.advance(10_000);
    await until(() => rule.hits === 2);
    await settle();
    bench.clock.advance(29_999);
    await settle();
    expect(rule.hits).toBe(2);
    bench.clock.advance(1);
    await until(() => rule.hits === 3);
    await settle();
    bench.engine.networkReturned();
    await until(() => idles(fake) === 1);
    await settle();
    expect(bench.statuses.some(({ state }) => state === 'offline')).toBe(false);
    fake.control.addMessage('INBOX', { raw: rawMail('Pushed after all') });
    await until(() => bench.subjects('zoho', 'INBOX').includes('Pushed after all'));
  });
}

test('a Gmail message that moves keeps its identity and its body', async () => {
  const fake = await bench.fake(startGmailFake({ now, mail: manyMails(1), idle: false }));
  bench.start('gmail', fake);
  await bench.upToDate('gmail');
  const [before] = bench.engine.page('gmail', 'INBOX', 0, 1).messages;
  fake.control.moveMessages('INBOX', [1], '[Gmail]/Trash');
  await bench.nextCheck('gmail');
  expect(bench.engine.message(before?.id ?? 0)).toMatchObject({
    folders: ['[Gmail]/Trash'],
    downloaded: true,
  });
});

test('folders that appear and disappear on the server do so here', async () => {
  const fake = await bench.fake(startZohoFake({ now, mail: manyMails(3), idle: false }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  fake.control.createMailbox('Clients/Harbour');
  fake.control.copyMessages('INBOX', [1, 2], 'Clients/Harbour');
  await bench.nextCheck('zoho');
  expect(bench.subjects('zoho', 'Clients/Harbour')).toEqual(['Mail 2', 'Mail 1']);
  expect(bench.engine.folders('zoho').find(({ name }) => name === 'Harbour')).toMatchObject({
    path: 'Clients/Harbour',
    delimiter: '/',
    total: 2,
  });
  // The server closes the connection that has the folder open, so the retry is what finds it.
  fake.control.deleteMailbox('Clients/Harbour');
  await until(() => bench.state('zoho') === 'offline');
  bench.clock.advance(10_000);
  await bench.upToDate('zoho');
  expect(bench.engine.folders('zoho').some(({ name }) => name === 'Harbour')).toBe(false);
  expect(bench.subjects('zoho', 'Clients/Harbour')).toEqual([]);
});

test('a check asks for all folders in one command and opens only those that changed', async () => {
  const fake = await bench.fake(startZohoFake({ now, idle: false }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  fake.control.clearJournal();
  await bench.nextCheck('zoho');
  expect(commands(fake)).toEqual(['LIST']);

  fake.control.clearJournal();
  fake.control.setFlags('Sent', [1], ['\\Seen', '\\Flagged']);
  await bench.nextCheck('zoho');
  expect(commands(fake)).toEqual(['LIST', 'EXAMINE', 'UID FETCH']);
  // Only what changed since last time, not every flag in the folder.
  expect(JSON.stringify(fake.control.journal().at(-1))).toContain('CHANGEDSINCE');
});

test('a folder that holds no messages is known as one in any letter case', async () => {
  const fake = await bench.fake(startGmailFake({ now, idle: false }));
  const rule = fake.script.add({
    on: 'response',
    match: /\\NonExistent/,
    send: ({ data }) => data.replace('\\NonExistent', '\\NoSelect'),
  });
  bench.start('gmail', fake);
  await bench.upToDate('gmail');
  const folder = bench.engine.folders('gmail').find(({ path }) => path === '[Gmail]');
  expect(folder?.selectable).toBe(false);
  expect(rule.hits).toBeGreaterThan(0);
});

test('checkNow does not wait for the next check', async () => {
  const fake = await bench.fake(startZohoFake({ now, idle: false }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  fake.control.addMessage('Sent', { raw: rawMail('Sent elsewhere') });
  await bench.engine.checkNow('zoho');
  expect(bench.subjects('zoho', 'Sent')).toContain('Sent elsewhere');
});

test('checkNow during a check finds what came after that check had passed its folder', async () => {
  const fake = await bench.fake(startZohoFake({ now, idle: false }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  // The check looks at the Inbox before Sent, and is held up there.
  fake.control.addMessage('INBOX', { raw: rawMail('First') });
  fake.control.addMessage('Sent', { raw: rawMail('Second') });
  const opening = { on: 'command', command: 'EXAMINE', mailbox: 'Sent' } as const;
  const slow = fake.script.add({ ...opening, delay: 300, times: 1 });
  const order: string[] = [];
  const first = bench.engine.checkNow('zoho').then(() => {
    order.push(`first ${bench.subjects('zoho', 'INBOX').includes('Late')}`);
  });
  await until(() => slow.hits === 1);
  expect(bench.subjects('zoho', 'INBOX')).toContain('First');
  fake.control.addMessage('INBOX', { raw: rawMail('Late') });
  const second = bench.engine.checkNow('zoho').then(() => {
    order.push(`second ${bench.subjects('zoho', 'INBOX').includes('Late')}`);
  });
  await Promise.all([first, second]);
  expect(order).toEqual(['first false', 'second true']);
});

test('checkNow comes before the next part of the first download', async () => {
  const fake = await bench.fake(startZohoFake({ now, mail: manyMails(3_000), idle: false }));
  bench.start('zoho', fake);
  await until(() => bench.subjects('zoho', 'INBOX').length >= 200);
  fake.control.addMessage('Sent', { raw: rawMail('Sent elsewhere') });
  const before = bench.subjects('zoho', 'INBOX').length;
  await bench.engine.checkNow('zoho');
  expect(bench.subjects('zoho', 'Sent')).toContain('Sent elsewhere');
  // The part that was on its way, and one that can have come before this test looked.
  expect(bench.subjects('zoho', 'INBOX').length).toBeLessThanOrEqual(before + 400);
  expect(bench.state('zoho')).toBe('downloading');
});
