import PostalMime from 'postal-mime';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { startGmailFake } from '../../fakes/gmail.ts';
import type { FakeServer } from '../../fakes/server.ts';
import type { SmtpFault } from '../../fakes/smtp.ts';
import { startZohoFake } from '../../fakes/zoho.ts';
import type { OutboxChange, OutboxMessage } from '../../shared/outbox.ts';
import {
  Bench,
  elsewhere,
  manyMails,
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

let bench: Bench;
let changes: OutboxChange[];
/** The events for the user, as `late 1`. */
let told: string[];

const now = () => bench.clock.now();
const outbox = () => bench.engine.outbox;

function listen(): void {
  changes = [];
  told = [];
  outbox().on('changed', (change) => changes.push(change));
  outbox().on('late', ({ id }) => told.push(`late ${id}`));
  outbox().on('needs-attention', ({ id }) => told.push(`needs-attention ${id}`));
  outbox().on('needs-answer', ({ id }) => told.push(`needs-answer ${id}`));
}

beforeEach(() => {
  bench = new Bench();
  listen();
});
afterEach(() => bench.close());

const zoho = (options: Partial<Parameters<typeof startZohoFake>[0]> = {}) =>
  bench.fake(startZohoFake({ now, mail: [], idle: false, ...options }));
const gmail = (options: Partial<Parameters<typeof startGmailFake>[0]> = {}) =>
  bench.fake(startGmailFake({ now, mail: [], idle: false, ...options }));

const history = (id: number) => {
  const found = outbox().history(id);
  if (!found) throw new Error('There is no such message');
  return found;
};
const state = (id: number) => outbox().history(id)?.message.state;
const attempts = (id: number) => history(id).attempts;

/** Waits in real time, while the clock of the engine stands still. */
const reaches = (id: number, wanted: OutboxMessage['state']) =>
  until(() => state(id) === wanted, 20_000);

/** The copy in Sent can be found so soon that nobody sees the state before it. */
const arrives = (id: number) =>
  until(() => ['accepted', 'confirmed'].includes(state(id) ?? ''), 20_000);

/** Lets time pass in small steps, with a moment after each for what goes over a socket. */
async function pass(isTrue: () => boolean, most = 20 * minute): Promise<void> {
  const end = now() + most;
  while (!isTrue()) {
    if (now() > end) throw new Error(`Still not so after ${most} ms on the clock: ${isTrue}`);
    bench.clock.advance(15 * second);
    const pause = () => new Promise((resolve) => setTimeout(resolve, 10));
    await pause();
    // On a busy computer the server's answer takes longer than its limit on this clock.
    for (let count = 0; count < 50 && isSending(); count++) await pause();
  }
}

const isSending = () =>
  outbox()
    .list()
    .some((message) => message.state === 'sending');

const sentCopies = (fake: FakeServer, path = 'Sent') =>
  fake.control.listMessages(path, { raw: true }).map(({ raw }) => String(raw));

/** Sends one message without trouble, so that the account is known for filing copies. */
async function teach(account: string): Promise<void> {
  const id = await outbox().send(outgoingMail(account, { subject: 'First' }));
  await pass(() => state(id) === 'confirmed');
}

const big = { name: 'big.bin', type: '', content: new Uint8Array(6_000_000), contentId: null };

test('sends a message and finds its copy', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  const id = await outbox().send(outgoingMail('zoho'));
  await reaches(id, 'confirmed');
  expect(fake.smtp.taken).toMatchObject([{ from: 'alex@example.com', to: ['kim@example.com'] }]);
  expect(changes.map(({ message }) => message?.state)).toEqual([
    'waiting',
    'sending',
    'accepted',
    'confirmed',
  ]);
  expect(told).toEqual([]);
  expect(outbox().list()).toEqual([]);
  const { message } = history(id);
  expect(message).toMatchObject({ savedAt: startTime, acceptedAt: startTime, nextAt: null });
  expect(outbox().historyOf(message.messageId)).toEqual(history(id));
  // The bytes are gone, and so is what could be edited.
  expect(() => outbox().takeBack(id)).toThrow(expect.objectContaining({ code: 'too-late' }));
});

test('the server gets what was handed in, and learns of Bcc only in the envelope', async () => {
  const fake = await gmail();
  bench.start('gmail', fake);
  const content = Uint8Array.from({ length: 100_000 }, (_, index) => (index * 31) % 256);
  const mail = outgoingMail('gmail', {
    bcc: [{ name: 'Nobody Knows', address: 'secret@example.com' }],
    html: '<p>Grüße</p>',
    text: 'Grüße',
    files: [{ name: 'Übersicht "neu".pdf', type: 'application/pdf', content, contentId: null }],
  });
  const id = await outbox().send(mail);
  await reaches(id, 'confirmed');
  const [taken] = fake.smtp.taken;
  expect(taken?.to).toEqual(['kim@example.com', 'secret@example.com']);
  // The names that a message is given are random, so letters inside a line can be any.
  expect(String(taken?.source)).not.toMatch(/secret|Nobody|^bcc/im);
  expect(history(id).message.recipients.map(({ kind }) => kind)).toEqual(['to', 'bcc']);
  const read = await PostalMime.parse(taken?.source ?? '');
  expect([read.text?.trim(), read.html?.trim()]).toEqual([mail.text, mail.html]);
  const [file] = read.attachments;
  expect(file?.filename).toBe('Übersicht "neu".pdf');
  expect(Buffer.from(file?.content as ArrayBuffer).equals(content)).toBe(true);
});

test('looking for the copy does not wait for the download of the mail', async () => {
  const fake = await zoho({ mail: manyMails(3_000) });
  bench.start('zoho', fake);
  await until(() => bench.state('zoho') === 'downloading', 20_000);
  const id = await outbox().send(outgoingMail('zoho'));
  await reaches(id, 'confirmed');
  expect(bench.state('zoho')).toBe('downloading');
});

test('mail between two accounts arrives', async () => {
  const fake = await gmail();
  bench.start('gmail', fake);
  await outbox().send(outgoingMail('gmail', { to: [{ name: '', address: fake.user }] }));
  await until(() => fake.control.listMessages('INBOX').length === 1);
});

test('finds the copy when the server has replaced the Message-ID', async () => {
  const fake = await gmail({ replacesId: true });
  bench.start('gmail', fake);
  const id = await outbox().send(outgoingMail('gmail'));
  await reaches(id, 'confirmed');
  const [copy = ''] = sentCopies(fake, '[Gmail]/Sent Mail');
  const newId = /^Message-ID: (.*)$/m.exec(copy)?.[1]?.trim() ?? '';
  expect(newId).toContain('@mail.example>');
  // The user opens the history from the message in Sent, which has the new one.
  expect(outbox().historyOf(newId)?.message.id).toBe(id);
});

// For each way in which the answer can be lost after the body.
test.each<[string, SmtpFault]>([
  ['the connection is cut and the message was taken', { at: 'end', does: 'drop', accepts: true }],
  ['the connection is cut and it was not', { at: 'end', does: 'drop' }],
  ['the server is silent and has taken it', { at: 'end', does: 'silence', accepts: true }],
  ['the server is silent and has not', { at: 'end', does: 'silence' }],
])('delivers once when %s', async (_, fault) => {
  const fake = await gmail();
  bench.start('gmail', fake);
  await teach('gmail');
  fake.smtp.failNext(fault);
  const id = await outbox().send(outgoingMail('gmail'));
  await until(() => attempts(id)[0]?.reached === 'handed-over');
  await settle();
  if (fault.does === 'silence') {
    bench.clock.advance(10 * minute - second);
    await settle();
    expect(state(id)).toBe('sending');
    bench.clock.advance(second);
  }
  await until(() => attempts(id)[0]?.endedAt != null);
  if (fault.accepts) {
    await pass(() => state(id) === 'confirmed');
    expect(attempts(id)).toHaveLength(1);
  } else {
    expect(state(id)).toBe('unclear');
    const unclearAt = now();
    await pass(() => state(id) === 'confirmed');
    expect(attempts(id).map(({ result }) => result)).toEqual(['unclear', 'accepted']);
    expect(attempts(id)[1]?.startedAt).toBeGreaterThanOrEqual(unclearAt + 5 * minute);
  }
  expect(fake.smtp.taken).toHaveLength(2);
  expect(sentCopies(fake, '[Gmail]/Sent Mail')).toHaveLength(2);
  expect(told).toEqual([]);
});

test('time without a connection does not count as looking', async () => {
  const fake = await gmail();
  bench.start('gmail', fake);
  await teach('gmail');
  fake.smtp.failNext({ at: 'end', does: 'drop' });
  // From now on nobody can look.
  const command = ['AUTHENTICATE PLAIN', 'AUTHENTICATE', 'LOGIN', 'EXAMINE'];
  const noNetwork = fake.script.add({ on: 'command', command, close: 'reset' });
  const id = await outbox().send(outgoingMail('gmail'));
  await reaches(id, 'unclear');
  // One breaks the open connection, and the others the new ones.
  await pass(() => noNetwork.hits > 3);
  bench.clock.advance(60 * minute);
  await settle();
  expect(state(id)).toBe('unclear');
  expect(told).toEqual([]);
  noNetwork.remove();
  await pass(() => state(id) === 'confirmed');
  expect(fake.smtp.taken).toHaveLength(2);
});

test('asks the user when a missing copy says nothing, and does what they answer', async () => {
  const fake = await zoho({ filesCopies: false });
  bench.start('zoho', fake);
  fake.smtp.failNext({ at: 'end', does: 'drop' });
  const lost = await outbox().send(outgoingMail('zoho'));
  await reaches(lost, 'unclear');
  await pass(() => history(lost).message.needsAnswer);
  expect(told).toEqual([`needs-answer ${lost}`]);
  expect(
    outbox()
      .list()
      .map(({ id }) => id),
  ).toEqual([lost]);
  await pass(() => now() > startTime + 30 * minute, 40 * minute);
  expect(told).toEqual([`needs-answer ${lost}`]);
  expect(attempts(lost)).toHaveLength(1);

  outbox().sendAgain(lost);
  await arrives(lost);
  expect(fake.smtp.taken).toHaveLength(1);
  expect(() => outbox().sendAgain(lost)).toThrow(expect.objectContaining({ code: 'too-late' }));

  fake.smtp.failNext({ at: 'end', does: 'drop', accepts: true });
  const arrived = await outbox().send(outgoingMail('zoho'));
  await reaches(arrived, 'unclear');
  await pass(() => history(arrived).message.needsAnswer);
  outbox().markAsSent(arrived);
  expect(state(arrived)).toBe('accepted');
  expect(() => outbox().markAsSent(arrived)).toThrow(expect.objectContaining({ code: 'too-late' }));
  await pass(() => state(arrived) === 'confirmed');
  expect(fake.smtp.taken).toHaveLength(2);
});

test.each<[string, SmtpFault, OutboxMessage['state'], string, string]>([
  [
    'the greeting',
    { at: 'greeting', does: '421 Closing' },
    'retrying',
    'connecting',
    '421 Closing',
  ],
  ['a sign-in for now', { at: 'sign-in', does: '454 Busy' }, 'retrying', 'signing-in', '454 Busy'],
  [
    'a sign-in for good',
    { at: 'sign-in', does: '535 5.7.8 Wrong password' },
    'needs-attention',
    'signing-in',
    '535 5.7.8 Wrong password',
  ],
  [
    'the sender for now',
    { at: 'sender', does: '451 Later' },
    'retrying',
    'addressing',
    '451 Later',
  ],
  [
    'the sender for good',
    { at: 'sender', does: '553 Not yours' },
    'needs-attention',
    'addressing',
    '553 Not yours',
  ],
  [
    'all recipients for now',
    { at: 'recipient', does: '450 Greylisted' },
    'retrying',
    'addressing',
    '450 Greylisted',
  ],
  [
    'all recipients for good',
    { at: 'recipient', does: '550 No such user' },
    'needs-attention',
    'addressing',
    '550 No such user',
  ],
  ['DATA for now', { at: 'data', does: '451 Not now' }, 'retrying', 'addressing', '451 Not now'],
  ['DATA for good', { at: 'data', does: '554 No' }, 'needs-attention', 'addressing', '554 No'],
  ['the message for now', { at: 'end', does: '452 Full' }, 'retrying', 'answered', '452 Full'],
  [
    'the message for good',
    { at: 'end', does: '554 5.7.1 Looks like spam' },
    'needs-attention',
    'answered',
    '554 5.7.1 Looks like spam',
  ],
])('a refusal of %s', async (_, fault, wanted, reached, words) => {
  // One provider lets a mail program send its commands together, and the other does not.
  for (const [kind, starting] of [
    ['gmail', gmail()],
    ['zoho', zoho()],
  ] as const) {
    const fake = await starting;
    bench.start(kind, fake);
    fake.smtp.failNext(fault);
    const id = await outbox().send(outgoingMail(kind));
    await reaches(id, wanted);
    const { message } = history(id);
    expect(message.reason).toContain(words);
    expect(message.nextAt).toBe(wanted === 'retrying' ? now() + 10 * second : null);
    expect(attempts(id)).toMatchObject([
      { reached, words: expect.stringContaining(words), startedAt: now(), endedAt: now() },
    ]);
    expect(fake.smtp.taken).toEqual([]);
    const isNeeded = wanted === 'needs-attention';
    expect(told.filter((event) => event === `needs-attention ${id}`)).toHaveLength(+isNeeded);

    if (fault.at === 'sign-in') bench.engine.signInAgain(kind);
    if (isNeeded && fault.at !== 'sign-in') outbox().sendNow(id);
    await pass(() => state(id) === 'confirmed');
    expect(fake.smtp.taken).toHaveLength(1);
  }
});

test('each recipient gets it once when the server treats them differently', async () => {
  for (const [kind, starting] of [
    ['gmail', gmail()],
    ['zoho', zoho()],
  ] as const) {
    const fake = await starting;
    bench.start(kind, fake);
    const people = ['yes@example.com', 'never@example.com', 'later@example.com'];
    fake.smtp.failNext(
      { at: 'recipient', of: 'never@example.com', does: '550 Never' },
      { at: 'recipient', of: 'later@example.com', does: '451 Later' },
    );
    const to = people.map((address) => ({ name: '', address }));
    const id = await outbox().send(outgoingMail(kind, { to }));
    await reaches(id, 'retrying');
    const states = () => history(id).message.recipients.map((one) => [one.state, one.words]);
    expect(states()).toEqual([
      ['accepted', null],
      ['refused', expect.stringContaining('550 Never')],
      ['open', expect.stringContaining('451 Later')],
    ]);
    expect(told).toEqual([]);

    await pass(() => state(id) === 'needs-attention');
    expect(states()).toEqual([
      ['accepted', null],
      ['refused', expect.stringContaining('550 Never')],
      ['accepted', null],
    ]);
    expect(told).toEqual([`needs-attention ${id}`]);
    expect(attempts(id).map(({ recipients }) => recipients.map((one) => one.answer))).toEqual([
      ['taken', 'refused', 'later'],
      ['taken'],
    ]);

    outbox().sendNow(id);
    await pass(() => state(id) === 'confirmed');
    expect(fake.smtp.taken.map((mail) => mail.to)).toEqual([[people[0]], [people[2]], [people[1]]]);
    // The very same message each time, also its date.
    expect(new Set(fake.smtp.taken.map(({ source }) => String(source))).size).toBe(1);
    told = [];
  }
});

test('undo gives back a message for those who do not have it yet', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  fake.smtp.failNext({ at: 'recipient', of: 'typo@example.com', does: '550 No such user' });
  const wrong = { name: 'Typo', address: 'typo@example.com' };
  const mail = outgoingMail('zoho', { bcc: [wrong], html: '<b>Hello.</b>' });
  const id = await outbox().send(mail);
  await reaches(id, 'needs-attention');
  const draft = outbox().takeBack(id);
  const { files: _, ...fields } = mail;
  expect(outbox().drafts.open(draft)).toEqual({
    id: draft,
    fields: { ...fields, to: [] },
    files: [],
  });
  expect(state(id)).toBe('given-up');
  expect(attempts(id)).toHaveLength(1);
  expect(outbox().list()).toEqual([]);
});

test('undo while it waits gives everything back and leaves nothing', async () => {
  bench.start('zoho', await zoho());
  const file = { name: 'a.txt', type: 'text/plain', content: Buffer.from('A'), contentId: null };
  const mail = outgoingMail('zoho', { files: [file], cc: [{ name: 'C', address: 'c@a.example' }] });
  const id = await outbox().send(mail, now() + 10 * second);
  expect(history(id).message).toMatchObject({ state: 'waiting', nextAt: now() + 10 * second });
  const draft = outbox().takeBack(id);
  const { files: _, ...fields } = mail;
  expect(outbox().drafts.open(draft)).toEqual({
    id: draft,
    fields,
    files: [{ ...file, id: expect.any(Number), content: new Uint8Array(file.content) }],
  });
  expect(outbox().history(id)).toBeUndefined();
  expect(changes.at(-1)).toEqual({ account: 'zoho', id, message: null });
  expect(() => outbox().takeBack(id)).toThrow(expect.objectContaining({ code: 'too-late' }));
});

test('a message goes when its time has come, and at once when the user says so', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  const later = await outbox().send(outgoingMail('zoho', { subject: 'A' }), now() + 90 * minute);
  const other = await outbox().send(outgoingMail('zoho', { subject: 'B' }), now() + 90 * minute);
  outbox().sendNow(other);
  await reaches(other, 'confirmed');
  bench.clock.advance(90 * minute - 1);
  await settle();
  expect(state(later)).toBe('waiting');
  bench.clock.advance(1);
  await arrives(later);
  // The date is that of the first attempt, not that of the click.
  const date = /^Date: (.*)$/m.exec(String(fake.smtp.taken[1]?.source))?.[1];
  expect(Date.parse(date ?? '')).toBe(startTime + 90 * minute);
});

test('tries again after 10, 30, 60, 120 and then every 300 seconds, with one word', async () => {
  const fake = await zoho();
  fake.smtp.failAlways({ at: 'greeting', does: 'drop' });
  bench.start('zoho', fake);
  const id = await outbox().send(outgoingMail('zoho'));
  await reaches(id, 'retrying');
  for (const [index, wait] of [10, 30, 60, 120, 300, 300, 300, 300].entries()) {
    expect(history(id).message.nextAt).toBe(now() + wait * second);
    bench.clock.advance(wait * second - 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(attempts(id)).toHaveLength(index + 1);
    const isLate = now() + 1 - startTime > 15 * minute;
    expect(told).toEqual(isLate ? [`late ${id}`] : []);
    bench.clock.advance(1);
    await until(() => attempts(id).length === index + 2 && state(id) === 'retrying');
  }
  expect(told).toEqual([`late ${id}`]);
  const starts = attempts(id).map(({ startedAt }) => (startedAt - startTime) / second);
  expect(starts).toEqual([0, 10, 40, 100, 220, 520, 820, 1120, 1420]);
  expect(attempts(id)[8]).toMatchObject({
    result: 'failed',
    reached: 'connecting',
    words: 'The connection to the server was lost.',
  });

  fake.smtp.failAlways();
  bench.engine.networkReturned();
  await arrives(id);
  expect(attempts(id)).toHaveLength(10);
});

test('a message without a network goes when there is one', async () => {
  const fake = await zoho();
  const { port, smtpPort } = { port: fake.port, smtpPort: fake.smtp.port };
  await fake.stop();
  bench.start('zoho', fake);
  const id = await outbox().send(outgoingMail('zoho'));
  await reaches(id, 'retrying');
  expect(history(id).message.reason).toBe('The server refused the connection.');
  const back = await zoho({ port, smtpPort });
  bench.engine.networkReturned();
  await reaches(id, 'confirmed');
  expect(back.smtp.taken).toHaveLength(1);
});

test('the return of the network breaks off an attempt that hangs, but not a finished one', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  fake.smtp.failNext({ at: 'sign-in', does: 'silence' });
  const hanging = await outbox().send(outgoingMail('zoho'));
  await until(() => attempts(hanging)[0]?.reached === 'signing-in');
  bench.engine.networkReturned();
  await reaches(hanging, 'confirmed');
  expect(attempts(hanging)).toMatchObject([
    { result: 'failed', words: 'The network changed.' },
    { result: 'accepted' },
  ]);

  fake.smtp.failNext({ at: 'end', does: 'silence', accepts: true });
  const finished = await outbox().send(outgoingMail('zoho'));
  await until(() => attempts(finished)[0]?.reached === 'handed-over');
  bench.engine.networkReturned();
  await settle();
  expect(state(finished)).toBe('sending');
});

test('a server that is away holds everything back, and a refused message only itself', async () => {
  const fake = await zoho();
  const other = await gmail();
  bench.start('zoho', fake);
  bench.start('gmail', other);
  fake.smtp.failNext({ at: 'greeting', does: '421 Too busy' });
  const ids = await Promise.all(
    ['One', 'Two'].map((subject) => outbox().send(outgoingMail('zoho', { subject }))),
  );
  const elsewhereId = await outbox().send(outgoingMail('gmail'));
  await until(() => ids.every((id) => state(id) === 'retrying'));
  const nextAt = now() + 10 * second;
  for (const id of ids) {
    const reason = expect.stringContaining('421 Too busy');
    expect(history(id).message).toMatchObject({ nextAt, reason });
  }
  await reaches(elsewhereId, 'confirmed');
  // Only one was tried, and one is on its way at a time.
  expect(ids.flatMap((id) => attempts(id))).toHaveLength(1);
  bench.clock.advance(10 * second);
  await until(() => fake.smtp.taken.length === 2);
  expect(fake.smtp.taken.map(({ source }) => /Subject: (.*)\r/.exec(String(source))?.[1])).toEqual([
    'One',
    'Two',
  ]);

  fake.smtp.failNext({ at: 'data', does: '451 Not this one' });
  const bad = await outbox().send(outgoingMail('zoho'));
  const good = await outbox().send(outgoingMail('zoho'));
  await arrives(good);
  expect(state(bad)).toBe('retrying');
});

test('after a refused sign-in nothing is tried until it is repeated', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  fake.smtp.failNext({ at: 'sign-in', does: '535 Wrong password' });
  const first = await outbox().send(outgoingMail('zoho'));
  await reaches(first, 'needs-attention');
  expect(history(first).message.isSignInRefused).toBe(true);
  const second = await outbox().send(outgoingMail('zoho'));
  await settle();
  expect(state(second)).toBe('needs-attention');
  expect(attempts(second)).toEqual([]);
  expect(told).toEqual([`needs-attention ${first}`, `needs-attention ${second}`]);
  bench.clock.advance(60 * minute);
  bench.engine.networkReturned();
  await settle();
  expect(attempts(first)).toHaveLength(1);
  bench.engine.signInAgain('zoho');
  await until(() => fake.smtp.taken.length === 2);
});

test.each<SmtpFault>([
  { at: 'greeting', does: 'silence' },
  { at: 'sign-in', does: 'silence' },
  { at: 'sender', does: 'silence' },
  { at: 'recipient', does: 'silence' },
  { at: 'data', does: 'silence' },
])('waits a minute for a server that is silent at: $at', async (fault) => {
  const fake = await zoho();
  bench.start('zoho', fake);
  let isReached = false;
  fake.smtp.onPoint = (point) => {
    if (point === fault.at) isReached = true;
  };
  fake.smtp.failNext(fault);
  const id = await outbox().send(outgoingMail('zoho'));
  await until(() => isReached);
  await settle();
  bench.clock.advance(minute - 1);
  await settle();
  expect(state(id)).toBe('sending');
  bench.clock.advance(1);
  await reaches(id, 'retrying');
  expect(history(id).message.reason).toBe('The server did not answer in time.');
});

test('waits two minutes for a server that stops in the middle of the body', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  fake.smtp.failNext({ at: 'body', does: 'silence' });
  const id = await outbox().send(outgoingMail('zoho', { files: [big] }));
  await until(() => attempts(id)[0]?.reached === 'body');
  await settle();
  bench.clock.advance(2 * minute - 1);
  await settle();
  expect(state(id)).toBe('sending');
  bench.clock.advance(1);
  // The body had not ended, so the server cannot have the message.
  await reaches(id, 'retrying');
  await pass(() => state(id) === 'confirmed');
  expect(fake.smtp.taken).toHaveLength(1);
});

test('a connection that is lost before the end of the body is tried again', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  fake.smtp.failNext({ at: 'data', does: 'drop' });
  fake.smtp.failNext({ at: 'body', does: 'drop' });
  const id = await outbox().send(outgoingMail('zoho', { files: [big] }));
  await pass(() => state(id) === 'confirmed');
  expect(attempts(id).map(({ reached, result }) => [reached, result])).toEqual([
    ['addressing', 'failed'],
    ['body', 'failed'],
    ['answered', 'accepted'],
  ]);
  expect(fake.smtp.taken).toHaveLength(1);
});

test('files a copy itself when the server does not, and only one', async () => {
  const fake = await zoho({ filesCopies: false });
  bench.start('zoho', fake);
  // The connection is lost after the copy is in the folder, and before the server says so.
  const lost = { command: 'APPEND', drop: true, close: 'reset', times: 1 } as const;
  fake.script.add({ on: 'response', untagged: false, ...lost });
  const id = await outbox().send(outgoingMail('zoho'));
  await arrives(id);
  const acceptedAt = now();
  await pass(() => sentCopies(fake).length > 0);
  expect(now()).toBeGreaterThanOrEqual(acceptedAt + 2 * minute);
  await pass(() => state(id) === 'confirmed');
  await pass(() => now() > acceptedAt + 20 * minute, 30 * minute);
  expect(sentCopies(fake)).toEqual([String(fake.smtp.taken[0]?.source)]);
  const [copy] = fake.control.listMessages('Sent');
  expect(copy?.flags).toEqual(['\\Seen']);
  expect(new Date(copy?.internaldate ?? 0).getTime()).toBe(startTime);
});

test('files the copy again when the connection was lost before the server had it', async () => {
  const fake = await zoho({ filesCopies: false });
  bench.start('zoho', fake);
  const cut = { command: 'APPEND', drop: true, close: 'reset', times: 1 } as const;
  fake.script.add({ on: 'command', ...cut });
  const id = await outbox().send(outgoingMail('zoho'));
  await pass(() => state(id) === 'confirmed');
  expect(sentCopies(fake)).toHaveLength(1);

  // The app's own copies do not make it an account that files them.
  fake.smtp.failNext({ at: 'end', does: 'drop' });
  const lost = await outbox().send(outgoingMail('zoho'));
  await reaches(lost, 'unclear');
  await pass(() => history(lost).message.needsAnswer);
});

test('an account that no longer files copies is not trusted to do so', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  await teach('zoho');
  const { port, smtp } = fake;
  await fake.stop();
  const saved = fake.snapshot();
  const changed = await zoho({ port, smtpPort: smtp.port, state: saved, filesCopies: false });
  bench.engine.networkReturned();
  const own = await outbox().send(outgoingMail('zoho'));
  await pass(() => state(own) === 'confirmed');

  changed.smtp.failNext({ at: 'end', does: 'drop', accepts: true });
  const lost = await outbox().send(outgoingMail('zoho'));
  await reaches(lost, 'unclear');
  await pass(() => history(lost).message.needsAnswer);
  expect(changed.smtp.taken).toHaveLength(2);
});

test('files no copy when the one of the server comes in time', async () => {
  const fake = await zoho({ filesCopies: false });
  bench.start('zoho', fake);
  const id = await outbox().send(outgoingMail('zoho'));
  await arrives(id);
  await pass(() => now() >= startTime + 100 * second);
  fake.control.addMessage('Sent', { raw: fake.smtp.taken[0]?.source ?? '' });
  await pass(() => state(id) === 'confirmed');
  await pass(() => now() > startTime + 10 * minute);
  expect(sentCopies(fake)).toHaveLength(1);
});

test('without a Sent folder a message stays accepted', async () => {
  const fake = await zoho({ filesCopies: false });
  bench.start('zoho', fake);
  await elsewhere(fake, 'INBOX', (client) => client.mailboxDelete('Sent'));
  const id = await outbox().send(outgoingMail('zoho'));
  await arrives(id);
  await pass(() => now() > startTime + 10 * minute);
  expect(state(id)).toBe('accepted');
  expect(outbox().list()).toEqual([]);
  expect(told).toEqual([]);
});

test('finds the copy among many newer messages', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  await teach('zoho');
  fake.smtp.failNext({ at: 'end', does: 'drop', accepts: true });
  fake.smtp.onPoint = (point) => {
    if (point !== 'end') return;
    setImmediate(() => {
      for (let index = 0; index < 250; index++) {
        const internaldate = new Date(now());
        fake.control.addMessage('Sent', { raw: rawMail(`Other ${index}`), internaldate });
      }
    });
  };
  const id = await outbox().send(outgoingMail('zoho'));
  await reaches(id, 'confirmed');
  expect(fake.smtp.taken).toHaveLength(2);
});

test('asks when the server cannot show a message that may be the copy', async () => {
  const fake = await gmail();
  bench.start('gmail', fake);
  await teach('gmail');
  fake.smtp.failNext({ at: 'end', does: 'drop' });
  const id = await outbox().send(outgoingMail('gmail'));
  await reaches(id, 'unclear');
  fake.script.add({
    on: 'command',
    command: 'UID FETCH',
    mailbox: '[Gmail]/Sent Mail',
    send: '$TAG NO Cannot read that\r\n',
  });
  await pass(() => history(id).message.needsAnswer);
  expect(fake.smtp.taken).toHaveLength(1);
});

test('quitting finishes what is being sent and names what waits', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  let goOn = () => {};
  const first = await outbox().send(outgoingMail('zoho', { subject: 'One' }));
  const second = await outbox().send(outgoingMail('zoho', { subject: 'Two' }));
  expect(state(first)).toBe('sending');
  const left = outbox().finishSending(30 * 1000);
  left.then(() => goOn());
  await new Promise<void>((resolve) => {
    goOn = resolve;
  });
  expect(state(first)).not.toBe('sending');
  expect((await left).map(({ id, subject, state }) => [id, subject, state])).toEqual([
    [second, 'Two', 'waiting'],
  ]);
  await settle();
  expect(fake.smtp.taken).toHaveLength(1);

  await bench.restart();
  listen();
  bench.start('zoho', fake);
  await reaches(second, 'confirmed');
  await reaches(first, 'confirmed');
  expect(fake.smtp.taken).toHaveLength(2);
});

test('quitting waits only up to its limit, and can be called off', async () => {
  const fake = await zoho();
  bench.start('zoho', fake);
  fake.smtp.failNext({ at: 'sender', does: 'silence' });
  const id = await outbox().send(outgoingMail('zoho'));
  const other = await outbox().send(outgoingMail('zoho'));
  await until(() => attempts(id)[0]?.reached === 'addressing');
  const left = outbox().finishSending(5000);
  bench.clock.advance(5000);
  expect((await left).map((message) => message.state)).toEqual(['sending', 'waiting']);
  outbox().resumeSending();
  await pass(() => state(id) === 'confirmed' && state(other) === 'confirmed');
});

test('a password in the words of the server does not reach the history', async () => {
  const password = 'open sesame';
  const fake = await zoho();
  bench.start('zoho', fake, { password, outgoing: undefined as never });
  await bench.engine.stopAccount('zoho');
  const plain = Buffer.from(`\0${fake.user}\0${password}`).toString('base64');
  fake.smtp.failNext({ at: 'sign-in', does: `535 Not ${password}, not ${plain}` });
  const { host, port, user, smtp } = fake;
  const outgoing = { host, port: smtp.port, encryption: 'none' } as const;
  const account = {
    id: 'zoho',
    kind: 'zoho',
    host,
    port,
    user,
    password,
    encryption: 'none',
  } as const;
  bench.engine.startAccount({ ...account, outgoing });
  const id = await outbox().send(outgoingMail('zoho'));
  await reaches(id, 'needs-attention');
  const text = JSON.stringify(history(id));
  expect(text).toContain('535 Not');
  expect(text).not.toContain(password);
  expect(text).not.toContain(plain);
});

test('an account that cannot send says so', async () => {
  await expect(outbox().send(outgoingMail('nobody'))).rejects.toMatchObject({
    code: 'account-not-running',
  });
});
