import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { startGmailFake } from '../fakes/gmail.ts';
import type { FakeMessage, FakeOptions, FakeServer } from '../fakes/server.ts';
import { startZohoFake } from '../fakes/zoho.ts';
import type { FoundMessage, MailAction, SearchQuery } from '../shared/mail.ts';
import { Bench, commands, elsewhere, manyMails, rawMail, startTime, until } from './testing.ts';

let bench: Bench;
beforeEach(() => {
  bench = new Bench();
});
afterEach(() => bench.close());

const now = () => bench.clock.now();

const gmail = {
  kind: 'gmail',
  starting: startGmailFake,
  archive: '[Gmail]/All Mail',
  trash: '[Gmail]/Trash',
  junk: '[Gmail]/Spam',
} as const;
const zoho = {
  kind: 'zoho',
  starting: (options: FakeOptions) => startZohoFake({ ...options, archive: true }),
  archive: 'Archive',
  trash: 'Trash',
  junk: 'Spam',
} as const;
const other = 'Templates';

const inFolder = (raw: string, folders = ['INBOX'], flags = ['\\Seen']): FakeMessage => ({
  folders,
  raw,
  date: startTime - 60_000,
  flags,
});

async function begin(provider: typeof gmail | typeof zoho, mail: FakeMessage[]) {
  const fake = await bench.fake(provider.starting({ now, mail, idle: false }));
  bench.start(provider.kind, fake);
  await bench.upToDate(provider.kind);
  await indexed();
  return fake;
}

/** Reads the cache from outside the engine. */
function count(sql: string): number {
  const database = new DatabaseSync(bench.cachePath, { readOnly: true });
  try {
    return Number(database.prepare(sql).get()?.number);
  } finally {
    database.close();
  }
}

const unindexed = () => count('SELECT COUNT(*) AS number FROM unindexed_bodies');
const indexed = () => until(() => unindexed() === 0);
const leftovers = () =>
  count(`
    SELECT COUNT(*) AS number FROM search WHERE rowid NOT IN (SELECT id FROM messages)`);

const find = (text: string, changes: Partial<SearchQuery> = {}) =>
  bench.engine.search({ text, offset: 0, limit: 1000, ...changes });
const subjects = (text: string, changes: Partial<SearchQuery> = {}) =>
  find(text, changes).messages.map(({ subject }) => subject);

/** Every message here is from the same sender, so each folder's search and page have to agree. */
function expectSameAsPages(kind: string, when: string): void {
  const everywhere = new Map<number, FoundMessage>();
  for (const { path, selectable, role } of bench.engine.folders(kind)) {
    if (!selectable) continue;
    const page = bench.engine.page(kind, path, 0, 1000);
    const { total, messages } = find('robin', { account: kind, folder: path });
    expect(total, `${when}, ${path}`).toBe(page.total);
    expect(
      messages.map(({ account: _, folders: __, ...summary }) => summary),
      `${when}, ${path}`,
    ).toEqual(page.messages);
    for (const message of messages) {
      expect(message.account).toBe(kind);
      expect(message.folders).toEqual(bench.engine.message(message.id)?.folders);
      if (role !== 'trash' && role !== 'junk') everywhere.set(message.id, message);
    }
  }
  const all = find('robin');
  const byId = (a: FoundMessage, b: FoundMessage) => a.id - b.id;
  expect(all.total, when).toBe(everywhere.size);
  expect(all.messages.sort(byId), when).toEqual([...everywhere.values()].sort(byId));
}

const base64 = (text: string | Buffer) =>
  Buffer.from(text)
    .toString('base64')
    .replace(/.{76}(?=.)/g, '$&\r\n');

function encodedMail(): FakeMessage[] {
  const people = [
    'From: =?ISO-8859-1?Q?J=F6rg_Beispiel?= <joerg@sender.example>',
    'To: "Kim Example" <kim@example.com>',
    'Cc: Lee <lee@copy.example>',
    'MIME-Version: 1.0',
  ];
  const plain = [
    ...people,
    'Subject: =?UTF-8?B?w4RwZmVsIHVuZCBCaXJuZW4=?=',
    'Message-ID: <plain@example.com>',
    'Content-Type: text/plain; charset=iso-8859-1',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    'Das Caf=E9 ist ge=',
    '=F6ffnet.',
    '',
  ];
  // "Privet" in Cyrillic letters, one byte for each.
  const cyrillic = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
  const page = Buffer.concat([
    Buffer.from(
      '<html><head><title>Tabname</title><style>.styled{color:red}</style></head><body>' +
        '<!-- commented --><script>var scripted</script><div class="classy">Garden</div>' +
        '<div>party <a href="https://linked.example/">n&auml;chste</a> ',
    ),
    cyrillic,
    Buffer.from('</div></body></html>'),
  ]);
  const content = Buffer.from('Content of the attachment, which is not searched.'.repeat(5));
  const html = [
    ...people,
    'Subject: Second',
    'Message-ID: <html@example.com>',
    'Content-Type: multipart/mixed; boundary=cut',
    '',
    '--cut',
    'Content-Type: text/html; charset=windows-1251',
    'Content-Transfer-Encoding: base64',
    '',
    base64(page),
    '--cut',
    'Content-Type: application/pdf',
    "Content-Disposition: attachment; filename*=UTF-8''Rechnung%20M%C3%A4rz.pdf",
    'Content-Transfer-Encoding: base64',
    '',
    base64(content),
    '--cut--',
    '',
  ];
  return [plain, html].map((lines) => inFolder(lines.join('\r\n')));
}

for (const provider of [gmail, zoho]) {
  const { kind, archive, trash, junk } = provider;

  test(`${kind}: a message is found by each of its parts, however they are encoded`, async () => {
    await begin(provider, encodedMail());
    const [first, second] = ['Äpfel und Birnen', 'Second'];
    for (const text of ['apfel', 'birnen', 'café', 'geöffnet', '"cafe ist"', 'subject:äpfel']) {
      expect(subjects(text), text).toEqual([first]);
    }
    for (const text of ['garden', 'party', 'nächste', 'Привет', 'rechnung', 'märz.pdf']) {
      expect(subjects(text), text).toEqual([second]);
    }
    for (const text of ['Jörg', 'joerg@sender.example', 'kim@example.com', 'copy.example']) {
      expect(find(text).total, text).toBe(2);
    }
    for (const text of ['from:kim', 'subject:garden', 'gardenparty', 'searched']) {
      expect(find(text).total, text).toBe(0);
    }
    for (const text of ['tabname', 'styled', 'commented', 'scripted', 'classy', 'linked', 'div']) {
      expect(find(text).total, text).toBe(0);
    }
    expect(find(base64('Content of the at').slice(0, 20)).total).toBe(0);
  });

  test(`${kind}: a search agrees with the pages through every action and its undo`, async () => {
    const names = ['Read', 'Flag', 'Move', 'Archive', 'Trash', 'Junk'];
    const fake = await begin(provider, [
      ...names.map((name) => inFolder(rawMail(name), ['INBOX'], [])),
      ...['Forever', 'Binned'].map((name) => inFolder(rawMail(name), [trash])),
      inFolder(rawMail('Spam'), [junk]),
      ...manyMails(5, other),
    ]);
    expectSameAsPages(kind, 'at first');
    const actions: [string, string, MailAction][] = [
      ['Read', 'INBOX', { type: 'read' }],
      ['Flag', 'INBOX', { type: 'flag' }],
      ['Move', 'INBOX', { type: 'move', to: other }],
      ['Archive', 'INBOX', { type: 'archive' }],
      ['Trash', 'INBOX', { type: 'trash' }],
      ['Junk', 'INBOX', { type: 'junk' }],
      ['Spam', junk, { type: 'not-junk' }],
      ['Forever', trash, { type: 'delete-forever' }],
    ];
    for (const [subject, path, action] of actions) {
      const [message] = find(`subject:${subject}`, { account: kind, folder: path }).messages;
      expect(message?.subject).toBe(subject);
      const inTurn = async (when: string, writes: () => void) => {
        const { length } = commands(fake);
        writes();
        expect(commands(fake)).toHaveLength(length);
        expectSameAsPages(kind, `${action.type} ${when}, before the server hears of it`);
        const isMade = () => /STORE|MOVE|COPY|EXPUNGE/.test(commands(fake).slice(length).join());
        await until(isMade);
        expectSameAsPages(kind, `${action.type} ${when}, while the server makes it`);
        await bench.nextCheck(kind);
        expectSameAsPages(kind, `${action.type} ${when}, after a check`);
      };
      let undo = '';
      await inTurn('done', () => {
        undo = bench.engine.act(kind, path, [message?.id ?? 0], action);
      });
      if (action.type === 'delete-forever') continue;
      await inTurn('undone', () => bench.engine.undo(undo));
    }
    expect(find('subject:forever', { folder: trash }).total).toBe(0);
    expect(leftovers()).toBe(0);

    const [last] = find('subject:trash').messages;
    bench.engine.act(kind, 'INBOX', [last?.id ?? 0], { type: 'trash' });
    expect(subjects('subject:trash')).toEqual([]);
    expect(subjects('subject:trash', { folder: trash })).toEqual(['Trash']);
    expect(find('subject:flag').messages[0]?.folders.includes(archive)).toBe(kind === 'gmail');
  });

  test(`${kind}: what another program deletes is not found after the next check`, async () => {
    const fake = await begin(provider, manyMails(20));
    await elsewhere(fake, kind === 'gmail' ? archive : 'INBOX', async (client) => {
      await client.messageDelete('1:5', { uid: true });
    });
    await bench.nextCheck(kind);
    expect(find('mail').total).toBe(15);
    expect(leftovers()).toBe(0);
    expect(count('SELECT COUNT(*) AS number FROM search')).toBe(15);
  });

  test(`${kind}: a folder that is numbered anew is found once, bodies too`, async () => {
    const fake = await begin(
      provider,
      Array.from({ length: 20 }, (_, index) => inFolder(rawMail(`Mail ${index}`, 'Zeppelin'))),
    );
    const inboxNumber = () =>
      count("SELECT uid_validity AS number FROM folders WHERE path = 'INBOX'");
    const before = inboxNumber();
    fake.control.resetUidValidity('INBOX', { uids: 'shuffle', seed: 3 });
    bench.clock.advance(30_000);
    // The server closes the connection, and the next attempt has to wait.
    await until(() => {
      if (bench.state(kind) === 'offline') bench.clock.advance(300_000);
      return inboxNumber() !== before;
    });
    await bench.upToDate(kind);
    await indexed();
    expect(find('zeppelin').total).toBe(20);
    expect(leftovers()).toBe(0);
    expect(count('SELECT COUNT(*) AS number FROM search')).toBe(20);
    expectSameAsPages(kind, 'numbered anew');
  });

  test(`${kind}: bodies that were not indexed before the app closed are found later`, async () => {
    const mail = Array.from({ length: 300 }, (_, index) =>
      inFolder(rawMail(`Mail ${index}`, `Zeppelin ${'word '.repeat(2000)}`)),
    );
    const fake: FakeServer = await bench.fake(provider.starting({ now, mail, idle: false }));
    bench.start(kind, fake);
    await until(() => unindexed() > 3, 20_000);
    await bench.engine.stop();
    const left = unindexed();
    expect(left).toBeGreaterThan(0);
    bench.engine = bench.open();
    // Without the account, so that it can only come from the cache.
    await until(() => unindexed() === 0, 20_000);
    expect(find('zeppelin').total).toBe(count('SELECT COUNT(*) AS number FROM bodies'));
  }, 60_000);
}

test('a message in several Gmail folders is one result', async () => {
  const folders = ['INBOX', 'Travel', 'Receipts'];
  await begin(gmail, [inFolder(rawMail('Labelled'), folders)]);
  expect(find('labelled')).toMatchObject({
    total: 1,
    messages: [{ account: 'gmail', folders: ['INBOX', 'Receipts', 'Travel', gmail.archive] }],
  });
});

test('headers are found before the body is there', async () => {
  const old = { ...inFolder(rawMail('Old one', 'Zeppelin')), date: startTime - 1e10 };
  await begin(zoho, [old]);
  expect(subjects('old robin')).toEqual(['Old one']);
  expect(subjects('zeppelin')).toEqual([]);
  await bench.engine.body(find('old').messages[0]?.id ?? 0);
  await until(() => find('zeppelin').total === 1);
});

test('a message that cannot be parsed stops nothing and shows in no status', async () => {
  const broken = rawMail('Private').replace(
    /Content-Type[\s\S]*/,
    `Content-Type: multipart/mixed; boundary=cut\r\n\r\n${'--cut\r\n\r\n'.repeat(10_001)}`,
  );
  await begin(zoho, [inFolder(broken), ...manyMails(3)]);
  expect(subjects('private')).toEqual(['Private']);
  expect(find('hello').total).toBe(3);
  expect(JSON.stringify(bench.statuses)).not.toMatch(/Private|example\.com|parse/);
});
