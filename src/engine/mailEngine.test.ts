import { afterEach, beforeEach, expect, test } from 'vitest';
import { startGmailFake } from '../fakes/gmail.ts';
import { startServer } from '../fakes/server.ts';
import { startZohoFake } from '../fakes/zoho.ts';
import { folderForRole } from '../shared/mail.ts';
import { MailEngine } from './mailEngine.ts';
import { Bench, commands, day, manyMails, rawMail, startTime } from './testing.ts';

let bench: Bench;
beforeEach(() => {
  bench = new Bench();
});
afterEach(() => bench.close());

const now = () => bench.clock.now();

/** Commands that cannot change anything on a server. */
const harmless = new Set([
  'AUTHENTICATE PLAIN',
  'CAPABILITY',
  'ENABLE',
  'EXAMINE',
  'ID',
  'IDLE',
  'LIST',
  'LOGIN',
  'LOGOUT',
  'LSUB',
  'NAMESPACE',
  'NOOP',
  'STATUS',
  'UID FETCH',
  'UID SEARCH',
  'XLIST',
]);

for (const [kind, starting] of [
  ['gmail', startGmailFake],
  ['zoho', startZohoFake],
] as const) {
  test(`downloads the ${kind} demo account without changing it`, async () => {
    const fake = await bench.fake(starting({ now }));
    const before = fake.snapshot();
    bench.start(kind, fake);
    await bench.upToDate(kind);

    const folders = bench.engine.folders(kind);
    const server = fake.control.listMailboxes();
    expect(folders.map(({ path }) => path).sort()).toEqual(server.map(({ path }) => path).sort());
    for (const { path, selectable, messages, unseen } of server) {
      if (!selectable) continue;
      const folder = folders.find((one) => one.path === path);
      expect(folder).toMatchObject({ path, total: messages, unread: unseen, selectable: true });
      expect(bench.engine.page(kind, path, 0, 100).total).toBe(messages);
    }

    expect(fake.snapshot()).toEqual(before);
    expect(commands(fake).filter((name) => !harmless.has(name))).toEqual([]);
  });
}

test('finds the folder for each role, and All Mail for Gmail’s archive', async () => {
  bench.start('gmail', await bench.fake(startGmailFake({ now })));
  bench.start('zoho', await bench.fake(startZohoFake({ now })));
  await bench.upToDate('gmail');
  await bench.upToDate('zoho');
  const gmail = bench.engine.folders('gmail');
  expect(Object.fromEntries(gmail.map(({ path, role }) => [path, role]))).toEqual({
    INBOX: 'inbox',
    Receipts: null,
    Travel: null,
    '[Gmail]': null,
    '[Gmail]/All Mail': 'all',
    '[Gmail]/Drafts': 'drafts',
    '[Gmail]/Important': null,
    '[Gmail]/Sent Mail': 'sent',
    '[Gmail]/Spam': 'junk',
    '[Gmail]/Starred': 'flagged',
    '[Gmail]/Trash': 'trash',
  });
  expect(folderForRole(gmail, 'archive')?.path).toBe('[Gmail]/All Mail');
  const zoho = bench.engine.folders('zoho');
  expect(zoho.filter(({ role }) => role).map(({ path, role }) => `${path} ${role}`)).toEqual([
    'Drafts drafts',
    'INBOX inbox',
    'Sent sent',
    'Spam junk',
    'Trash trash',
  ]);
  expect(folderForRole(zoho, 'archive')).toBeUndefined();
});

test('gives the details and the exact source of a message', async () => {
  const raw = rawMail('A question', 'Shall we?')
    .replace('MIME-Version', 'References: <a@example.com>\r\n <b@example.com>\r\nMIME-Version')
    .replace('MIME-Version', 'In-Reply-To: <b@example.com>\r\nCc: ann@example.com\r\nMIME-Version');
  const mail = [{ folders: ['INBOX'], raw, date: startTime - 1000, flags: ['\\Flagged'] }];
  bench.start('zoho', await bench.fake(startZohoFake({ now, mail })));
  await bench.upToDate('zoho');
  const [summary] = bench.engine.page('zoho', 'INBOX', 0, 10).messages;
  const id = summary?.id ?? 0;
  expect(bench.engine.message(id)).toEqual({
    id,
    subject: 'A question',
    from: [{ name: 'Robin Example', address: 'robin@example.com' }],
    to: [{ name: 'Kim Example', address: 'kim@example.com' }],
    cc: [{ name: '', address: 'ann@example.com' }],
    bcc: [],
    replyTo: [{ name: 'Robin Example', address: 'robin@example.com' }],
    date: startTime - 1000,
    sentAt: startTime,
    unread: true,
    flagged: true,
    answered: false,
    draft: false,
    hasAttachments: false,
    size: Buffer.byteLength(raw),
    messageId: '<A-question@example.com>',
    inReplyTo: '<b@example.com>',
    references: ['<a@example.com>', '<b@example.com>'],
    folders: ['INBOX'],
    downloaded: true,
  });
  expect(Buffer.from(await bench.engine.body(id)).toString()).toBe(raw);
});

test('downloads the bodies of the last 30 days, and an older one when it is asked for', async () => {
  const [recent, old] = [manyMails(1), manyMails(1, 'Sent', startTime - 31 * day)];
  const fake = await bench.fake(startZohoFake({ now, mail: [...recent, ...old] }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  const [newOne] = bench.engine.page('zoho', 'INBOX', 0, 1).messages;
  const [oldOne] = bench.engine.page('zoho', 'Sent', 0, 1).messages;
  expect(bench.engine.message(newOne?.id ?? 0)?.downloaded).toBe(true);
  expect(bench.engine.message(oldOne?.id ?? 0)?.downloaded).toBe(false);

  const body = await bench.engine.body(oldOne?.id ?? 0);
  expect(Buffer.from(body).toString()).toBe(old[0]?.raw);
  expect(bench.engine.message(oldOne?.id ?? 0)?.downloaded).toBe(true);
  expect(fake.control.listMessages('Sent')[0]?.flags).toEqual(['\\Seen']);
  await expect(bench.engine.body(12345)).rejects.toThrow('not there any more');
});

test('a message with two Gmail labels is one message, and its body is downloaded once', async () => {
  const raw = rawMail('Two labels', 'x'.repeat(50_000));
  const folders = ['INBOX', 'Travel', 'Receipts'];
  const mail = [{ folders, raw, date: startTime, flags: [] }];
  const fake = await bench.fake(startGmailFake({ now, mail }));
  bench.start('gmail', fake);
  await bench.upToDate('gmail');
  const ids = [...folders, '[Gmail]/All Mail'].map(
    (path) => bench.engine.page('gmail', path, 0, 10).messages[0]?.id,
  );
  expect(new Set(ids).size).toBe(1);
  expect(bench.engine.message(ids[0] ?? 0)?.folders).toEqual([
    'INBOX',
    'Receipts',
    'Travel',
    '[Gmail]/All Mail',
  ]);
  const requests = fake.control
    .journal()
    .map((entry) => (entry.type === 'imap' ? JSON.stringify(entry.args) : ''));
  expect(
    requests.filter((args) => args.includes('"BODY.PEEK"') && args.includes('[]')),
  ).toHaveLength(1);
  expect(requests.filter((args) => args.includes('ENVELOPE'))).toHaveLength(1);
});

test('shows the newest messages of a large folder before the older ones', async () => {
  const mail = [...manyMails(2300), ...manyMails(3, 'Sent')];
  bench.start('zoho', await bench.fake(startZohoFake({ now, mail })));
  let firstPage: string[] = [];
  let beforeSent = 0;
  bench.engine.on('changed', ({ folders }) => {
    if (firstPage.length === 0) firstPage = bench.subjects('zoho', 'INBOX');
    if (beforeSent === 0 && folders.includes('Sent') && bench.subjects('zoho', 'Sent').length > 0) {
      beforeSent = bench.subjects('zoho', 'INBOX').length;
    }
  });
  await bench.upToDate('zoho');
  expect(firstPage).toEqual(Array.from({ length: 200 }, (_, index) => `Mail ${2300 - index}`));
  expect(beforeSent).toBe(2000);
  expect(bench.subjects('zoho', 'INBOX')).toHaveLength(2300);
  expect(bench.statuses).toContainEqual(
    expect.objectContaining({ state: 'downloading', paused: false }),
  );
});

test('after a restart it downloads nothing twice and finds what changed meanwhile', async () => {
  const fake = await bench.fake(startGmailFake({ now }));
  bench.start('gmail', fake);
  await bench.upToDate('gmail');
  const before = bench.engine.page('gmail', 'INBOX', 0, 100).messages;
  await bench.restart();
  expect(bench.engine.page('gmail', 'INBOX', 0, 100).messages).toEqual(before);

  fake.control.clearJournal();
  bench.start('gmail', fake);
  await bench.upToDate('gmail');
  expect(commands(fake).filter((name) => name.startsWith('UID'))).toEqual([]);

  await bench.restart();
  const [first, second] = fake.control.listMessages('INBOX');
  fake.control.expungeMessages('INBOX', [first?.uid ?? 0]);
  fake.control.setFlags('INBOX', [second?.uid ?? 0], ['\\Answered'], 'add');
  fake.control.addMessage('INBOX', { raw: rawMail('While away') });
  fake.control.clearJournal();
  bench.start('gmail', fake);
  await bench.upToDate('gmail');
  const after = bench.engine.page('gmail', 'INBOX', 0, 100);
  expect(after.total).toBe(before.length);
  expect(after.messages.map(({ subject }) => subject)).toContain('While away');
  expect(after.messages.map(({ id }) => id)).not.toContain(before.at(-1)?.id);
  expect(after.messages.find(({ id }) => id === before.at(-2)?.id)?.answered).toBe(true);
  // One request for the new message's headers and one for its body.
  const full = fake.control
    .journal()
    .map((entry) => (entry.type === 'imap' ? JSON.stringify(entry.args) : ''))
    .filter((args) => args.includes('BODY.PEEK'));
  expect(full).toHaveLength(2);
});

test('an interrupted first download goes on after a restart', async () => {
  const fake = await bench.fake(startZohoFake({ now, mail: manyMails(900) }));
  bench.start('zoho', fake);
  await new Promise<void>((resolve) => {
    bench.engine.on('changed', () => {
      if (bench.subjects('zoho', 'INBOX').length >= 400) resolve();
    });
  });
  await bench.restart();
  const kept = bench.subjects('zoho', 'INBOX').length;
  expect(kept).toBeGreaterThanOrEqual(400);
  expect(kept).toBeLessThan(900);
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  expect(bench.subjects('zoho', 'INBOX')).toEqual(
    Array.from({ length: 900 }, (_, index) => `Mail ${900 - index}`),
  );
});

test('an old server without any of the extensions works too', async () => {
  const holding = (subjects: string[]) => ({
    messages: subjects.map((subject) => ({
      raw: rawMail(subject),
      internaldate: new Date(startTime - 1000),
    })),
  });
  const storage = {
    INBOX: holding(['One', 'Two']),
    '': { separator: '/', folders: { Archive: holding(['Three']), 'Deleted Items': {} } },
  };
  const starting = startServer('kim@example.com', [], { storage }, { now, idle: false });
  const fake = await bench.fake(starting.then((started) => started.fake));
  bench.start('other', fake);
  await bench.upToDate('other');
  expect(bench.engine.folders('other').map(({ path, role }) => [path, role])).toEqual([
    ['Archive', 'archive'],
    ['Deleted Items', 'trash'],
    ['INBOX', 'inbox'],
  ]);
  expect(bench.subjects('other', 'Archive')).toEqual(['Three']);

  // No count changes with this flag, so only comparing shows it.
  fake.control.setFlags('INBOX', [1], ['\\Flagged']);
  fake.control.setFlags('Archive', [1], ['\\Seen']);
  await bench.nextCheck('other');
  const [, one] = bench.engine.page('other', 'INBOX', 0, 10).messages;
  expect(one).toMatchObject({ subject: 'One', flagged: true });
  expect(bench.engine.folders('other')[0]).toMatchObject({ path: 'Archive', unread: 0 });

  fake.control.expungeMessages('INBOX', [1]);
  fake.control.addMessage('INBOX', { raw: rawMail('Four') });
  await bench.nextCheck('other');
  expect(bench.subjects('other', 'INBOX').sort()).toEqual(['Four', 'Two']);
});

test('the time between checks has limits', () => {
  for (const checkEvery of [14_999, 600_001, Number.NaN]) {
    expect(() => new MailEngine({ cachePath: ':memory:', checkEvery })).toThrow(RangeError);
  }
});
