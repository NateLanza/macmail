import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { dirname, join } from 'node:path';
import tls, { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { startGmailFake } from '../fakes/gmail.ts';
import type { FakeOptions, FakeServer } from '../fakes/server.ts';
import { startZohoFake } from '../fakes/zoho.ts';
import {
  type AccountCheckLine,
  type AccountCheckReport,
  accountCheckStepIds,
  formatAccountReport,
} from '../shared/accountCheck.ts';
import { AccountCheck } from './accountCheck.ts';
import type { Clock } from './clock.ts';
import type { AccountSettings } from './mailEngine.ts';
import { Bench, outgoingMail, rawMail, startTime, until } from './testing.ts';
import { testTexts } from './testMessage.ts';

/** Real time, but faster, because the check asks servers again and again while it waits. */
function fastClock(speed: number): Clock {
  const start = performance.now();
  return {
    now: () => Math.round(startTime + (performance.now() - start) * speed),
    after(milliseconds, run) {
      const timer = setTimeout(run, milliseconds / speed);
      return { cancel: () => clearTimeout(timer) };
    },
  };
}

const files = join(dirname(createRequire(import.meta.url).resolve('imapkit/package.json')), 'cert');
const cert = readFileSync(join(files, 'server.crt'), 'utf8');
const key = readFileSync(join(files, 'server.key'), 'utf8');

let bench: Bench;
let clock: Clock;
const proxies: tls.Server[] = [];
const standard = getCACertificates('default');
beforeEach(async () => {
  setDefaultCACertificates([...standard, cert]);
  bench = new Bench();
  clock = fastClock(30);
  await bench.restart({ clock });
});
afterEach(async () => {
  setDefaultCACertificates(standard);
  await bench.close();
  for (const proxy of proxies.splice(0)) proxy.close();
});

/** The fakes for reading cannot encrypt, so this stands in front of one. */
async function encrypted({ host, port }: FakeServer): Promise<number> {
  const proxy = tls.createServer({ key, cert }, (outside) => {
    const inside = net.connect(port, host);
    for (const socket of [outside, inside]) socket.on('error', () => {});
    outside.pipe(inside).pipe(outside);
    outside.on('close', () => inside.destroy());
    inside.on('close', () => outside.destroy());
  });
  proxies.push(proxy);
  await new Promise<void>((resolve) => proxy.listen(0, host, resolve));
  return (proxy.address() as net.AddressInfo).port;
}

/** Every message by folder, with its flags. */
function contents(fake: FakeServer): Record<string, string[]> {
  const { storage } = fake.snapshot();
  const found: Record<string, string[]> = {};
  type Box = {
    messages?: { raw: string | Buffer; flags?: string[] }[];
    folders?: Record<string, Box>;
  };
  const read = (name: string, { messages = [], folders = {} }: Box) => {
    found[name] = messages.map(({ raw, flags = [] }) => {
      const [, subject] = /^Subject: (.*)$/im.exec(raw.toString()) ?? [];
      return `${subject} ${[...flags].sort()}`;
    });
    for (const [path, box] of Object.entries(folders)) read(`${name}/${path}`, box);
  };
  for (const [name, box] of Object.entries(storage)) read(name, box as Box);
  return found;
}

const encryption = { type: 'immediate', key, cert } as const;

async function start(kind: 'gmail' | 'zoho', fake: FakeServer, isEncrypted = true) {
  bench.start(
    kind,
    fake,
    isEncrypted
      ? {
          port: await encrypted(fake),
          encryption: 'immediate',
          outgoing: { host: fake.host, port: fake.smtp.port, encryption: 'immediate' },
        }
      : {},
  );
  await bench.upToDate(kind);
}

function checkOf(kind: string, onLine: (line: AccountCheckLine) => void = () => {}) {
  const account = bench.engine.account(kind) as AccountSettings;
  return new AccountCheck({ engine: bench.engine, account, clock, version: 'MacMail 1', onLine });
}

const failing = ({ lines }: AccountCheckReport) =>
  Object.fromEntries(
    lines
      .filter(({ result }) => result !== 'passed')
      .map((line) => [line.step, `${line.result}: ${line.detail}`]),
  );

const gone = 'Nothing of the test is left on the server.';
const options = (): FakeOptions => ({ now: () => clock.now(), smtpEncryption: encryption });

test.each(['gmail', 'zoho'] as const)(
  'every line passes, and nothing else changes: %s',
  async (kind) => {
    const fake = await bench.fake(
      kind === 'gmail' ? startGmailFake(options()) : startZohoFake({ ...options(), archive: true }),
    );
    await start(kind, fake);
    const before = contents(fake);
    expect(Object.values(before).flat().length).toBeGreaterThan(20);
    // As it is for the user's own accounts.
    bench.engine.allowsDeletingForever = false;
    const heard: AccountCheckLine[] = [];
    const report = await checkOf(kind, (line) => heard.push(line)).run();

    expect(failing(report)).toEqual({});
    expect(report.lines.map(({ step }) => step)).toEqual(accountCheckStepIds);
    expect(heard).toEqual(report.lines);
    expect(report.left).toBe(gone);
    expect(contents(fake)).toEqual(before);
    expect(fake.smtp.taken).toHaveLength(1);

    const text = formatAccountReport(report);
    expect(text).toContain(`Type of account: ${kind === 'gmail' ? 'Gmail' : 'Zoho'}`);
    // The words of the app that are names of folders too, such as Trash, are no secret.
    const [sent] = fake.smtp.taken;
    const source = sent?.source.toString() ?? '';
    const [, subject = '-'] = /^Subject: (.*)\r$/m.exec(source) ?? [];
    const [, id = '-'] = /^Message-ID: <(.*)>\r$/m.exec(source) ?? [];
    const folders = bench.engine.folders(kind).map(({ path }) => path);
    const subjects = Object.values(before)
      .flat()
      .map((line) => line.split(' ').slice(0, -1).join(' '));
    const known = ['Inbox', 'Drafts', 'Sent', 'Trash', 'Archive'];
    const secrets = [
      ...[fake.user, fake.host, 'demo', subject, id, String(fake.port), String(fake.smtp.port)],
      ...folders.filter((path) => !known.includes(path) && path !== 'INBOX'),
      ...subjects,
    ];
    expect(secrets.length).toBeGreaterThan(20);
    for (const secret of secrets.filter((one) => one !== '')) expect(text).not.toContain(secret);
  },
  60_000,
);

test('an account without an Archive folder, whose server files no copies in Sent', async () => {
  const fake = await bench.fake(startZohoFake({ ...options(), filesCopies: false }));
  await start('zoho', fake);
  const before = contents(fake);
  const report = await checkOf('zoho').run();
  expect(failing(report)).toEqual({
    roles: 'failed: Found: Inbox, Drafts, Sent, Junk, Trash. Not found: Archive.',
    archive: 'not-run: There is no folder for Archive.',
    'move-back': 'not-run: The message was not archived.',
  });
  expect(report.lines.find(({ step }) => step === 'sent-copy')?.detail).toBe(
    'Filed by MacMail, because the server files none.',
  );
  expect(report.left).toBe(gone);
  expect(contents(fake)).toEqual(before);
}, 60_000);

test('a server that replaces the Message-ID, and one that does not encrypt', async () => {
  const { smtpEncryption: _, ...plain } = options();
  const fake = await bench.fake(startGmailFake({ ...plain, replacesId: true }));
  await start('gmail', fake, false);
  const before = contents(fake);
  const report = await checkOf('gmail').run();
  expect(failing(report)).toEqual({
    encryption: 'failed: Reading: not encrypted. Sending: not encrypted.',
    'message-id': 'failed: The server replaced it and kept the old one beside it.',
  });
  expect(report.left).toBe(gone);
  expect(contents(fake)).toEqual(before);
}, 60_000);

test('a server that refuses every move: the message stays, and the report says where', async () => {
  const fake = await bench.fake(startZohoFake({ ...options(), archive: true }));
  await start('zoho', fake);
  fake.script.add({ on: 'command', command: 'UID MOVE', send: '$TAG NO Not today, Kim\r\n' });
  const before = contents(fake);
  const report = await checkOf('zoho').run();
  const refused = 'failed: The server refused it.';
  expect(failing(report)).toEqual({
    archive: refused,
    'move-back': 'not-run: The message was not archived.',
    junk: refused,
    trash: refused,
    restore: 'not-run: The message was not moved to Trash.',
    delete: 'failed: A copy could not be moved to Trash. The server refused it.',
  });
  expect(report.left).toContain('still on the server, in: Inbox, Sent.');
  const after = contents(fake);
  const isTest = (line: string) => line.startsWith('MacMail test message ');
  expect(Object.values(after).flat().filter(isTest)).toHaveLength(2);
  const others = Object.entries(after).map(([path, lines]) => [
    path,
    lines.filter((line) => !isTest(line)),
  ]);
  expect(Object.fromEntries(others)).toEqual(before);
}, 60_000);

const draftId = /^Message-ID: <\S+@/im;
const draftHeader = /^X-MacMail-Draft: .*\r\n/im;

test.each([
  ['gmail', 'replaced the Message-ID or the header', draftId, 'Message-ID: <new@'],
  ['zoho', 'replaced the Message-ID or the header', draftId, 'Message-ID: <new@'],
  ['gmail', 'dropped the header', draftHeader, ''],
  ['zoho', 'dropped the header', draftHeader, ''],
] as const)(
  'a server where copies of drafts would multiply, and nothing is left there: %s %s',
  async (kind, words, what, by) => {
    const changesFiled = (raw: string) => (draftHeader.test(raw) ? raw.replace(what, by) : raw);
    const changed = { ...options(), changesFiled };
    const fake = await bench.fake(
      kind === 'gmail' ? startGmailFake(changed) : startZohoFake({ ...changed, archive: true }),
    );
    await start(kind, fake);
    bench.engine.allowsDeletingForever = false;
    const before = contents(fake);
    const report = await checkOf(kind).run();
    expect(failing(report)).toEqual({
      draft: expect.stringContaining(`failed: The server ${words}`),
    });
    expect(report.left).toBe(gone);
    expect(contents(fake)).toEqual(before);
    expect(bench.engine.outbox.drafts.list()).toEqual([]);
  },
  60_000,
);

test('the draft of a check that was stopped is deleted, and its words give nothing away', async () => {
  const fake = await bench.fake(startGmailFake(options()));
  await start('gmail', fake);
  const before = contents(fake);
  const check = checkOf('gmail', ({ step }) => {
    // From here on the only drafts are those of the check.
    if (step === 'sent-copy') bench.engine.outbox.drafts.on('changed', stop);
  });
  const stop = () => check.stop();
  const report = await check.run();
  expect(report.lines.find(({ step }) => step === 'draft')).toMatchObject({
    result: 'not-run',
    detail: 'The check was stopped.',
  });
  expect(report.left).toContain('The test message is still on the server');
  expect(report.left).not.toContain('draft');
  expect(before['/[Gmail]/Drafts']?.length).toBeGreaterThan(0);
  expect(contents(fake)['/[Gmail]/Drafts']).toEqual(before['/[Gmail]/Drafts']);
  expect(contents(fake)['/[Gmail]/Trash']).toEqual(before['/[Gmail]/Trash']);
}, 60_000);

test('only a draft that the check has made can be deleted as one', async () => {
  const fake = await bench.fake(startZohoFake({ now: () => clock.now() }));
  await start('zoho', fake, false);
  const { engine } = bench;
  const { drafts } = engine.outbox;
  const subject = `MacMail test message ${'0a'.repeat(16)}`;
  const { files: _, ...fields } = outgoingMail('zoho', { subject, text: 'My own words.' });
  const notAllowed = { code: 'not-allowed' };
  // The same subject, but not the words of the check. Neither goes at the next start.
  const [own, plain] = [fields, { ...fields, subject: 'Lunch', text: testTexts.draft }].map(
    (one) => drafts.add({ fields: one }).id,
  );
  for (const id of [own ?? 0, plain ?? 0]) {
    drafts.addFile(id, { name: 'a.txt', type: '', content: Buffer.from('A'), contentId: null });
    drafts.close(id);
    expect(() => engine.deleteTestDraft(id)).toThrow(expect.objectContaining(notAllowed));
  }
  // One that was left over when the app stopped goes at the next start.
  const left = drafts.add({ fields: { ...fields, text: '' } }).id;
  drafts.save(left, { ...fields, text: testTexts.draft });
  drafts.close(left);
  await until(() => drafts.list().every(({ isCopied }) => isCopied));
  await engine.stopAccount('zoho');
  await start('zoho', fake, false);
  expect(
    drafts
      .list()
      .map(({ id }) => id)
      .sort(),
  ).toEqual([own, plain]);
  const inDrafts = () => fake.control.listMessages('Drafts', { raw: true });
  const ofCheck = () => inDrafts().filter(({ raw }) => String(raw).includes(testTexts.draft));
  await until(() => ofCheck().length === 1);

  // On the server the same holds: not even the subject is enough.
  await engine.checkNow('zoho');
  const copies = engine.page('zoho', 'Drafts', 0, 100).messages;
  for (const one of copies.filter((copy) => [subject, 'Lunch'].includes(copy.subject))) {
    await expect(engine.removeTestDraftCopy('Drafts', one.id, one.subject)).rejects.toMatchObject(
      notAllowed,
    );
  }
  expect(engine.page('zoho', 'Drafts', 0, 100).messages).toEqual(copies);
}, 60_000);

test('a message with the same subject from somebody else is left alone', async () => {
  const fake = await bench.fake(startZohoFake({ ...options(), archive: true }));
  await start('zoho', fake);
  let subject = '';
  // Just before the server takes the test message, so that it is the first of the two.
  fake.smtp.onPoint = (point) => {
    if (point !== 'end' || subject) return;
    subject = bench.engine.outbox.list()[0]?.subject ?? '';
    fake.control.addMessage('INBOX', {
      raw: rawMail(subject),
      internaldate: new Date(clock.now()),
    });
  };
  const report = await checkOf('zoho').run();
  expect(subject).toContain('MacMail test message ');
  const theirs = Object.entries(contents(fake)).flatMap(([path, lines]) =>
    lines.filter((line) => line.startsWith(subject)).map((line) => [path, line]),
  );
  // Where it was, without a flag, and alone: the test message itself is gone.
  expect(theirs).toEqual([['INBOX', `${subject} `]]);
  expect(Object.keys(failing(report))).toEqual(['delete']);
}, 60_000);

test('a sign-in that is refused leaves nothing to do, and nothing is sent', async () => {
  const fake = await bench.fake(startZohoFake(options()));
  const { password: _, ...rest } = fake;
  bench.start(
    'zoho',
    { ...rest, password: 'wrong' },
    { outgoing: { host: fake.host, port: fake.smtp.port, encryption: 'immediate' } },
  );
  await until(() => bench.state('zoho') === 'sign-in-refused');
  const report = await checkOf('zoho').run();
  const refused = 'The server refused the address or the password.';
  expect(report.lines.slice(0, 2)).toMatchObject([
    { result: 'failed', detail: refused },
    { result: 'failed', detail: refused },
  ]);
  expect(report.lines.slice(3).every(({ result }) => result === 'not-run')).toBe(true);
  expect(report.left).toBe('Nothing was sent, so nothing is left on the server.');
  expect(fake.smtp.taken).toEqual([]);
}, 60_000);

test('a message that the server does not take is not sent later either', async () => {
  const fake = await bench.fake(startZohoFake({ ...options(), archive: true }));
  await start('zoho', fake);
  fake.smtp.failAlways({ at: 'recipient', does: '550 No such user kim@example.com' });
  const report = await checkOf('zoho').run();
  const find = (step: string) => report.lines.find((line) => line.step === step);
  expect(find('sending')).toMatchObject({
    result: 'failed',
    detail: 'The server did not take the message.',
  });
  expect(find('delete')).toMatchObject({ result: 'not-run', detail: 'The message was not sent.' });
  expect(formatAccountReport(report)).not.toContain('kim@');
  expect(report.left).toBe(gone);
  expect(bench.engine.outbox.list()).toEqual([]);
}, 60_000);

test('it can be stopped, and says what is still there', async () => {
  const fake = await bench.fake(startGmailFake(options()));
  await start('gmail', fake);
  const check = checkOf('gmail', ({ step }) => {
    if (step === 'archive') check.stop();
  });
  const report = await check.run();
  const index = accountCheckStepIds.indexOf('archive');
  expect(report.lines.slice(0, index + 1).every(({ result }) => result === 'passed')).toBe(true);
  expect(report.lines.slice(index + 1)).toEqual(
    accountCheckStepIds.slice(index + 1).map((step) => ({
      step,
      result: 'not-run',
      detail: 'The check was stopped.',
      milliseconds: null,
    })),
  );
  expect(report.left).toContain('still on the server, in: All Mail, Sent.');
}, 60_000);

test('only a test message that was sent can be deleted while deleting forever is off', async () => {
  const fake = await bench.fake(startZohoFake({ now: () => clock.now() }));
  await start('zoho', fake, false);
  const { engine } = bench;
  engine.allowsDeletingForever = false;
  const [ordinary] = engine.page('zoho', 'Trash', 0, 1).messages;
  const id = ordinary?.id ?? 0;
  const refusal = { code: 'deleting-forever-off' };
  expect(() => engine.act('zoho', 'Trash', [id], { type: 'delete-forever' })).toThrow(
    expect.objectContaining(refusal),
  );

  const send = async (subject: string) => {
    const own = { name: '', address: fake.user };
    const sent = await engine.outbox.send(outgoingMail('zoho', { from: own, to: [own], subject }));
    await until(() => engine.outbox.history(sent)?.message.state === 'confirmed');
    return sent;
  };
  const test = await send(`MacMail test message ${'0a'.repeat(16)}`);
  const other = await send('Lunch');
  const notAllowed = { code: 'not-allowed' };
  // The number in the outbox is right, but the message in Trash is another one.
  await expect(engine.deleteTestCopy('Trash', id, test)).rejects.toMatchObject(notAllowed);
  // One that was sent, but not as a test.
  await expect(engine.deleteTestCopy('Trash', id, other)).rejects.toMatchObject(notAllowed);
  // Not even its own copy in Trash.
  const { source } = fake.smtp.taken.find(({ source }) => source.includes('Subject: Lunch')) ?? {};
  fake.control.addMessage('Trash', { raw: source ?? '', internaldate: new Date(clock.now()) });
  await engine.checkNow('zoho');
  const lunch = engine.page('zoho', 'Trash', 0, 1).messages[0];
  expect(lunch?.subject).toBe('Lunch');
  await expect(engine.deleteTestCopy('Trash', lunch?.id ?? 0, other)).rejects.toMatchObject(
    notAllowed,
  );
  await expect(engine.deleteTestCopy('Trash', id, 999)).rejects.toMatchObject(notAllowed);
  // Somebody else can write the same subject.
  const text = rawMail(`MacMail test message ${'0a'.repeat(16)}`);
  fake.control.addMessage('Trash', { raw: text, internaldate: new Date(clock.now()) });
  await engine.checkNow('zoho');
  const [copy] = engine.page('zoho', 'Trash', 0, 1).messages;
  expect(copy?.subject).toContain('MacMail test message');
  await expect(engine.deleteTestCopy('Trash', copy?.id ?? 0, test)).rejects.toMatchObject(
    notAllowed,
  );
  const trash = contents(fake)['/Trash'] ?? [];
  await engine.checkNow('zoho');
  expect(contents(fake)['/Trash']).toEqual(trash);
}, 60_000);
