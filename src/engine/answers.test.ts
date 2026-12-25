import { rmSync } from 'node:fs';
import PostalMime from 'postal-mime';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { startGmailFake } from '../fakes/gmail.ts';
import { allMail } from '../fakes/gmailRules.ts';
import type { FakeMessage, FakeServer } from '../fakes/server.ts';
import { startZohoFake } from '../fakes/zoho.ts';
import type { AnswerKind } from '../shared/drafts.ts';
import type { Address } from '../shared/mail.ts';
import { Bench, elsewhere, outgoingMail, settle, startTime, until } from './testing.ts';

vi.setConfig({ testTimeout: 40_000 });

let bench: Bench;
beforeEach(() => {
  bench = new Bench();
});
afterEach(() => bench.close());

const now = () => bench.clock.now();
const outbox = () => bench.engine.outbox;
const own = [
  { name: 'Alex Marlow', address: 'alex@example.com' },
  { name: 'Alex at Work', address: 'work@example.com' },
];

const inbox = (raw: string): FakeMessage => ({
  folders: ['INBOX'],
  raw,
  date: startTime - 60_000,
  flags: ['\\Seen'],
});

function original(
  headers: string[],
  body = 'Content-Type: text/plain\r\n\r\nThe original.',
): string {
  const date = 'Date: Thu, 15 Jan 2026 10:00:00 +0000';
  return `${[date, ...headers, 'MIME-Version: 1.0', body].join('\r\n')}\r\n`;
}

const standard = [
  'From: "Robin Example" <robin@example.com>',
  'To: alex@example.com',
  'Subject: Plans',
  'Message-ID: <original@example.com>',
];
/** The same without some headers, and with others. */
const besides = (...headers: string[]) => {
  const names = headers.map((header) => header.split(':')[0]);
  return [
    ...standard.filter((header) => !names.includes(header.split(':')[0] ?? '')),
    ...headers.filter((header) => !header.endsWith(': ')),
  ];
};

async function begin(raw: string, fake = startZohoFake({ now, mail: [inbox(raw)] })) {
  const started = await bench.fake(fake);
  bench.start('zoho', started, { addresses: own });
  await bench.upToDate('zoho');
  return started;
}

const idIn = (path = 'INBOX', account = 'zoho') => bench.engine.messageIds(account, path)[0] ?? 0;

/** Sends the draft as it is, or to somebody if it has no recipient, and reads what arrived. */
async function answer(fake: FakeServer, kind: AnswerKind) {
  const { draft, quote } = await bench.engine.answer(kind, idIn());
  const { to } = draft.fields;
  const kim = [{ name: '', address: 'kim@example.com' }];
  outbox().drafts.save(draft.id, { ...draft.fields, to: to.length > 0 ? to : kim });
  await outbox().sendDraft(draft.id);
  await until(() => fake.smtp.taken.length === 1);
  const [taken] = fake.smtp.taken;
  if (!taken) throw new Error('Nothing arrived');
  const email = await PostalMime.parse(taken.source);
  const list = (addresses: typeof email.to) => (addresses ?? []).map(({ address }) => address);
  return {
    draft,
    quote,
    source: String(taken.source),
    email,
    sent: {
      from: email.from?.address,
      to: list(email.to),
      cc: list(email.cc),
      subject: email.subject,
      inReplyTo: email.inReplyTo,
      references: email.references,
    },
  };
}

const plainReply = {
  from: 'alex@example.com',
  to: ['robin@example.com'],
  cc: [] as string[],
  subject: 'Re: Plans',
  inReplyTo: '<original@example.com>' as string | undefined,
  references: '<original@example.com>' as string | undefined,
};

test.each<[string, AnswerKind, string[], Partial<typeof plainReply>]>([
  ['a reply goes to the sender', 'reply', standard, {}],
  [
    'to the Reply-To where there is one',
    'reply',
    besides('Reply-To: list@example.com, "Sam" <sam@example.com>'),
    { to: ['list@example.com', 'sam@example.com'] },
  ],
  [
    "and for the user's own message to those it was written to",
    'reply',
    besides(
      'From: ALEX@example.com',
      'To: kim@example.com, sam@example.com',
      'Cc: pat@example.com',
    ),
    { to: ['kim@example.com', 'sam@example.com'] },
  ],
  [
    'a reply to all has everybody once, and nobody of the account',
    'reply-all',
    besides(
      'To: Alex@Example.com, kim@example.com, "Robin" <ROBIN@example.com>',
      'Cc: Team: sam@example.com, KIM@example.com;, work@example.com, pat@example.com',
    ),
    { cc: ['kim@example.com', 'sam@example.com', 'pat@example.com'] },
  ],
  [
    "and for the user's own message everybody again",
    'reply-all',
    besides(
      'From: alex@example.com',
      'To: kim@example.com',
      'Cc: kim@example.com, sam@example.com, alex@example.com',
    ),
    { to: ['kim@example.com'], cc: ['sam@example.com'] },
  ],
  [
    'it is written from the address that the original came to',
    'reply',
    besides('To: Work@example.com'),
    { from: 'work@example.com' },
  ],
  ['a prefix is not added twice', 'reply', besides('Subject: RE: Plans'), { subject: 'RE: Plans' }],
  [
    'nor to a forwarded message',
    'forward',
    besides('Subject: fwd: Plans'),
    { to: ['kim@example.com'], subject: 'fwd: Plans', inReplyTo: undefined },
  ],
  [
    'but another prefix does not count',
    'forward',
    besides('Subject: Re: Plans'),
    { to: ['kim@example.com'], subject: 'Fwd: Re: Plans', inReplyTo: undefined },
  ],
  [
    'References go on from those of the original',
    'reply',
    besides('In-Reply-To: <b@example.com>', 'References: <a@example.com>\r\n <b@example.com>'),
    { references: '<a@example.com> <b@example.com> <original@example.com>' },
  ],
  [
    'or from its In-Reply-To where there are none',
    'reply',
    besides('In-Reply-To: <b@example.com>'),
    { references: '<b@example.com> <original@example.com>' },
  ],
  [
    'but not when that names several',
    'reply',
    besides('In-Reply-To: <a@example.com> <b@example.com>'),
    {},
  ],
  [
    'an original without an ID can only give its References',
    'reply',
    besides('Message-ID: ', 'References: <a@example.com> <b@example.com>'),
    { inReplyTo: undefined, references: '<a@example.com> <b@example.com>' },
  ],
  [
    'and one without anything gives nothing',
    'reply',
    besides('Message-ID: '),
    { inReplyTo: undefined, references: undefined },
  ],
  [
    'a forwarded message has References only',
    'forward',
    besides('References: <a@example.com>'),
    {
      to: ['kim@example.com'],
      subject: 'Fwd: Plans',
      inReplyTo: undefined,
      references: '<a@example.com> <original@example.com>',
    },
  ],
  [
    'what is sent again has neither',
    'again',
    besides(
      'From: work@example.com',
      'To: kim@example.com',
      'Cc: sam@example.com',
      'In-Reply-To: <a@example.com>',
      'References: <a@example.com>',
    ),
    {
      from: 'work@example.com',
      to: ['kim@example.com'],
      cc: ['sam@example.com'],
      subject: 'Plans',
      inReplyTo: undefined,
      references: undefined,
    },
  ],
])('%s', async (_, kind, headers, expected) => {
  const fake = await begin(original(headers));
  const { sent } = await answer(fake, kind);
  expect(sent).toEqual({ ...plainReply, ...expected });
});

const withFiles = [
  'Content-Type: multipart/mixed; boundary=x',
  '',
  '--x\r\nContent-Type: text/html\r\n\r\n<p>See <img src="cid:shown"></p>',
  '--x\r\nContent-Type: image/png; name=shown.png\r\nContent-ID: <shown>\r\n\r\nPNG',
  '--x\r\nContent-Type: image/png; name=loose.png\r\nContent-ID: <loose>\r\n\r\nPNG',
  '--x\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=a.txt\r\n\r\nA',
  '--x--',
].join('\r\n');
const shown = { name: 'shown.png', type: 'image/png', contentId: 'shown' };
const files = [
  shown,
  { name: 'loose.png', type: 'image/png', contentId: null },
  { name: 'a.txt', type: 'text/plain', contentId: null },
];

test.each<[AnswerKind, object[]]>([
  ['reply', [shown]],
  ['reply-all', [shown]],
  ['forward', files],
  ['again', files],
])('the files that %s takes along, and what the window needs', async (kind, expected) => {
  await begin(original(besides('Cc: "Sam" <sam@example.com>'), withFiles));
  const { draft, quote } = await bench.engine.answer(kind, idIn());
  expect(draft.files).toHaveLength(expected.length);
  expect(draft.files).toMatchObject(expected);
  const html = expect.stringContaining('<p>See <img src="cid:shown"></p>');
  if (kind === 'again') {
    expect(quote).toBeNull();
    expect(draft.fields.html).toEqual(html);
  } else {
    expect(quote).toEqual({
      html,
      text: '',
      from: { name: 'Robin Example', address: 'robin@example.com' },
      date: Date.UTC(2026, 0, 15, 10),
      subject: 'Plans',
      to: [{ name: '', address: 'alex@example.com' }],
      cc: [{ name: 'Sam', address: 'sam@example.com' }],
    });
    expect(draft.fields).toMatchObject({ html: null, text: '' });
  }
  // Nobody has written anything yet.
  outbox().drafts.close(draft.id);
  expect(outbox().drafts.list()).toEqual([]);
});

test('what is sent again goes to those in Bcc as far as the outbox knows them', async () => {
  const fake = await begin(original(standard));
  const secret: Address = { name: 'Nobody Knows', address: 'secret@example.com' };
  const id = await outbox().send(outgoingMail('zoho', { bcc: [secret] }));
  await until(() => outbox().history(id)?.message.state === 'confirmed');
  await bench.nextCheck('zoho');
  const { draft } = await bench.engine.answer('again', idIn('Sent'));
  expect(draft.fields).toMatchObject({ subject: 'Plans', bcc: [secret] });
  await outbox().sendDraft(draft.id);
  await until(() => fake.smtp.taken.length === 2);
  expect(fake.smtp.taken[1]?.to).toEqual(['kim@example.com', 'secret@example.com']);
  expect(String(fake.smtp.taken[1]?.source)).not.toContain('secret');
});

test('a message that is not a draft is not opened as one', async () => {
  await begin(original(standard));
  await expect(bench.engine.openDraft(idIn())).rejects.toMatchObject({ code: 'wrong-arguments' });
  await expect(bench.engine.openDraft(99)).rejects.toMatchObject({ code: 'message-gone' });
  await expect(bench.engine.answer('reply', 99)).rejects.toMatchObject({ code: 'message-gone' });
});

describe.each(['gmail', 'zoho'] as const)('the flag of the original on the %s fake', (kind) => {
  const start = kind === 'gmail' ? startGmailFake : startZohoFake;
  let fake: FakeServer;
  const flagsIn = (path: string) =>
    fake.control.listMessages(path, { raw: true }).find(({ raw }) => String(raw).includes('Plans'))
      ?.flags ?? [];
  const elsewhereTo = kind === 'gmail' ? allMail : 'Snoozed';

  beforeEach(async () => {
    fake = await bench.fake(start({ now, mail: [inbox(original(standard))], idle: false }));
    bench.start(kind, fake);
    await bench.upToDate(kind);
  });

  async function reply(what: AnswerKind = 'reply'): Promise<number> {
    const { draft } = await bench.engine.answer(what, idIn('INBOX', kind));
    const to = [{ name: '', address: 'kim@example.com' }];
    outbox().drafts.save(draft.id, { ...draft.fields, to, subject: 'Something else' });
    return outbox().sendDraft(draft.id);
  }
  const isAccepted = (id: number) => outbox().history(id)?.message.acceptedAt !== null;

  test('comes once the server has taken the answer, and not before', async () => {
    fake.smtp.failNext({ at: 'end', does: '451 Later' });
    const id = await reply();
    await until(() => outbox().history(id)?.message.state === 'retrying');
    await settle();
    expect(flagsIn('INBOX')).toEqual(['\\Seen']);
    bench.clock.advance(10_000);
    await until(() => flagsIn('INBOX').includes('\\Answered'));
    await bench.nextCheck(kind);
    expect(bench.engine.page(kind, 'INBOX', 0, 1).messages[0]?.answered).toBe(true);
    await until(() => outbox().errands().length === 0);
  });

  test('says of a forwarded message that it was forwarded', async () => {
    await reply('forward');
    await until(() => flagsIn('INBOX').includes('$Forwarded'));
    expect(flagsIn('INBOX')).not.toContain('\\Answered');
  });

  test('arrives after a restart, also with a new cache, and when it was moved', async () => {
    const rule = fake.script.add({ on: 'command', command: 'UID STORE', close: 'reset' });
    const id = await reply();
    await until(() => isAccepted(id) && rule.hits > 0);
    await bench.engine.stop();
    const [message] = fake.control.listMessages('INBOX');
    fake.control.moveMessages('INBOX', [message?.uid ?? 0], elsewhereTo);
    if (kind === 'gmail') {
      const found = fake.control.listMessages('INBOX').map(({ uid }) => uid);
      fake.control.expungeMessages('INBOX', found);
    }
    for (const end of ['', '-wal', '-shm']) rmSync(`${bench.cachePath}${end}`, { force: true });
    rule.remove();
    bench.engine = bench.open();
    bench.start(kind, fake);
    await until(() => flagsIn(elsewhereTo).includes('\\Answered'), 10_000);
    expect(fake.control.listMessages('INBOX')).toEqual([]);
  });

  test('is not missed when the original is gone, and nobody is told', async () => {
    const failed: unknown[] = [];
    bench.engine.on('change-failed', (event) => failed.push(event));
    const { draft } = await bench.engine.answer('reply', idIn('INBOX', kind));
    await elsewhere(fake, kind === 'gmail' ? allMail : 'INBOX', (client) =>
      client.messageDelete('1:*', { uid: true }),
    );
    await outbox().sendDraft(draft.id);
    await until(() => fake.smtp.taken.length === 1);
    await until(() => outbox().errands().length === 1);
    for (let count = 0; count < 3; count++) await bench.nextCheck(kind);
    await until(() => outbox().errands().length === 0);
    expect(failed).toEqual([]);
  });
});

test('a server that does not allow the keyword is not asked forever', async () => {
  const first = await startZohoFake({ now, mail: [inbox(original(standard))] });
  const state = first.snapshot();
  await first.stop();
  Object.assign(state.storage.INBOX ?? {}, { allowPermanentFlags: false });
  const fake = await begin('', startZohoFake({ now, state, idle: false }));
  const failed: unknown[] = [];
  bench.engine.on('change-failed', (event) => failed.push(event));
  await answer(fake, 'forward');
  await until(() => outbox().errands().length === 1);
  for (let count = 0; count < 8; count++) await bench.nextCheck('zoho');
  await until(() => outbox().errands().length === 0);
  expect(fake.control.listMessages('INBOX')[0]?.flags).toEqual(['\\Seen']);
  expect(failed).toEqual([]);
});
