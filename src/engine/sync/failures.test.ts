import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { startGmailFake } from '../../fakes/gmail.ts';
import { startZohoFake } from '../../fakes/zoho.ts';
import { Cache } from '../cache/cache.ts';
import { openCache } from '../cache/schema.ts';
import { Bench, commands, day, manyMails, rawMail, settle, startTime, until } from '../testing.ts';
import { DownloadBudget } from './budget.ts';

let bench: Bench;
beforeEach(() => {
  bench = new Bench();
});
afterEach(() => bench.close());

const now = () => bench.clock.now();
const offline = () => bench.statuses.filter(({ state }) => state === 'offline').length;

test('a host that is not this computer is refused and nothing is contacted', async () => {
  const contacts = [
    vi.spyOn(net, 'connect'),
    vi.spyOn(net, 'createConnection'),
    vi.spyOn(tls, 'connect'),
    vi.spyOn(net.Socket.prototype, 'connect'),
    vi.spyOn(dns, 'lookup'),
  ];
  const fake = { host: 'imap.gmail.com', port: 993, user: 'kim@example.com', password: 'secret' };
  bench.engine.startAccount({ id: 'gmail', kind: 'gmail', encryption: 'immediate', ...fake });
  await until(() => bench.state('gmail') === 'offline');
  await settle();
  expect(bench.engine.status('gmail')).toEqual({
    state: 'offline',
    reason: expect.stringContaining('does not connect to real mail servers yet'),
  });
  for (const contact of contacts) expect(contact).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

test('another time between two checks counts at once, for accounts that run already', async () => {
  const fake = await bench.fake(startZohoFake({ now, mail: manyMails(1), idle: false }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  bench.engine.checkEvery = 10 * 60_000;
  fake.control.clearJournal();
  bench.clock.advance(60_000);
  await settle();
  expect(commands(fake)).not.toContain('LIST');
  bench.engine.checkEvery = 15_000;
  bench.clock.advance(14_999);
  await settle();
  expect(commands(fake)).not.toContain('LIST');
  bench.clock.advance(1);
  await until(() => commands(fake).includes('LIST'));
  expect(() => {
    bench.engine.checkEvery = 14_999;
  }).toThrow(RangeError);
});

test('a connection lost in the first download is picked up without loss or doubles', async () => {
  const fake = await bench.fake(startZohoFake({ now, mail: manyMails(700), idle: false }));
  // In the middle of the third batch of headers.
  const batch = { on: 'response', command: 'UID FETCH', nth: 450, times: 1 } as const;
  fake.script.add({ ...batch, close: 'reset' });
  bench.start('zoho', fake);
  await until(() => bench.state('zoho') === 'offline');
  const kept = bench.subjects('zoho', 'INBOX');
  expect(kept).toEqual(Array.from({ length: 400 }, (_, index) => `Mail ${700 - index}`));

  fake.control.clearJournal();
  bench.clock.advance(9_999);
  await settle();
  expect(commands(fake)).toEqual([]);
  bench.clock.advance(1);
  await bench.upToDate('zoho');
  expect(bench.subjects('zoho', 'INBOX')).toEqual(
    Array.from({ length: 700 }, (_, index) => `Mail ${700 - index}`),
  );
  // 300 headers in two batches, then the bodies.
  const headers = fake.control
    .journal()
    .filter((entry) => entry.type === 'imap' && JSON.stringify(entry.args).includes('ENVELOPE'));
  expect(headers).toHaveLength(2);
});

test('waits longer after each failure, and not at all when the network returns', async () => {
  const fake = await startZohoFake({ now });
  await fake.stop();
  bench.start('zoho', fake);
  await until(() => offline() === 1);
  expect(bench.engine.status('zoho')).toEqual({
    state: 'offline',
    reason: 'The server refused the connection.',
  });
  let failures = 1;
  for (const wait of [10, 30, 60, 120, 300, 300]) {
    bench.clock.advance(wait * 1000 - 1);
    await settle();
    expect(offline(), `before ${wait} s`).toBe(failures);
    bench.clock.advance(1);
    failures += 1;
    await until(() => offline() === failures);
  }

  await bench.fake(startZohoFake({ now, port: fake.port }));
  bench.engine.networkReturned();
  await bench.upToDate('zoho');
});

test('checkNow connects at once when the account is offline, and ends when that fails', async () => {
  const fake = await startZohoFake({ now });
  await fake.stop();
  bench.start('zoho', fake);
  await until(() => offline() === 1);
  await bench.engine.checkNow('zoho');
  expect(offline()).toBe(2);

  const back = await bench.fake(startZohoFake({ now, port: fake.port }));
  back.control.addMessage('Sent', { raw: rawMail('Sent meanwhile') });
  // The clock stands still, so no planned try can have come.
  await bench.engine.checkNow('zoho');
  expect(offline()).toBe(2);
  await bench.upToDate('zoho');
  expect(bench.subjects('zoho', 'Sent')).toContain('Sent meanwhile');
});

test('new mail is pushed again as soon as the account has connected', async () => {
  const fake = await startZohoFake({ now });
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  await settle();
  await fake.stop();
  await until(() => bench.state('zoho') === 'offline');
  await settle();

  const back = await bench.fake(startZohoFake({ now, port: fake.port }));
  await bench.engine.checkNow('zoho');
  await bench.upToDate('zoho');
  await settle();
  back.control.addMessage('INBOX', { raw: rawMail('Pushed') });
  // The clock stands still, so it is neither a planned check nor a planned try to connect.
  await until(() => bench.subjects('zoho', 'INBOX').includes('Pushed'));
});

test('checkNow ends also when the engine stops or the connection is lost', async () => {
  const fake = await bench.fake(startZohoFake({ now }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  const lost = fake.script.add({ on: 'command', command: 'LIST', close: 'reset', times: 1 });
  await bench.engine.checkNow('zoho');
  expect(lost.hits).toBe(1);
  expect(bench.state('zoho')).toBe('offline');

  const slow = fake.script.add({ on: 'command', command: 'LIST', delay: 60_000 });
  const waiting = bench.engine.checkNow('zoho');
  await until(() => slow.hits === 1);
  await bench.engine.stopAccount('zoho');
  await waiting;
  await bench.engine.checkNow('zoho');
});

test('after sleep the connections are made anew at once', async () => {
  const fake = await bench.fake(startZohoFake({ now }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  await until(() => commands(fake).includes('IDLE'));
  const before = fake.control.sessions().map(({ session }) => session);
  bench.engine.networkReturned();
  await until(() => {
    const sessions = fake.control.sessions();
    const isNew = sessions.every(({ session }) => !before.includes(session));
    return isNew && sessions.length === 2;
  });
  await bench.upToDate('zoho');
  expect(offline()).toBe(0);
});

test('a refused sign-in is tried again only when someone says so', async () => {
  const fake = await bench.fake(startZohoFake({ now }));
  fake.control.updateUser(fake.user, { password: 'changed' });
  bench.start('zoho', fake);
  await until(() => bench.state('zoho') === 'sign-in-refused');
  fake.control.clearJournal();
  bench.clock.advance(day);
  await bench.engine.checkNow('zoho');
  bench.engine.networkReturned();
  await settle();
  expect(commands(fake)).toEqual([]);

  fake.control.updateUser(fake.user, { password: fake.password });
  bench.engine.signInAgain('zoho');
  await bench.upToDate('zoho');
});

test('no password, address or subject is in an error or a status', async () => {
  const mail = [
    { folders: ['Sent'], raw: rawMail('Private'), date: startTime - 40 * day, flags: [] },
  ];
  const fake = await bench.fake(startZohoFake({ now, mail, idle: false }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  const [message] = bench.engine.page('zoho', 'Sent', 0, 1).messages;
  fake.script.add({ on: 'command', command: 'UID FETCH', times: 1, close: 'reset', send: '' });
  const error = await bench.engine.body(message?.id ?? 0).catch((reason) => reason);
  expect(error.message).toBe(
    'The message could not be downloaded. The connection to the server was lost.',
  );
  expect(error.cause).toBeUndefined();
  const said = JSON.stringify(bench.statuses);
  for (const secret of [fake.user, fake.password, 'Private']) expect(said).not.toContain(secret);
});

test('one folder that the server refuses to open does not stop the others', async () => {
  const mail = [...manyMails(2), ...manyMails(2, 'Spam'), ...manyMails(2, 'Trash')];
  const fake = await bench.fake(startZohoFake({ now, mail, idle: false }));
  fake.script.add({
    on: 'command',
    command: 'EXAMINE',
    match: /Spam/,
    send: '$TAG NO It is broken\r\n',
  });
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  expect(bench.subjects('zoho', 'Trash')).toHaveLength(2);
  expect(bench.subjects('zoho', 'Spam')).toHaveLength(0);
  expect(offline()).toBe(0);
});

test('one message that the server cannot read does not hide the others', async () => {
  const fake = await bench.fake(startGmailFake({ now, mail: manyMails(20), idle: false }));
  fake.script.add({
    on: 'command',
    command: 'UID FETCH',
    when: ({ data }) => includesUid(String(data), 7),
    send: '$TAG NO Some messages could not be FETCHed (Failure)\r\n',
  });
  bench.start('gmail', fake);
  await bench.upToDate('gmail');
  const expected = Array.from({ length: 20 }, (_, index) => `Mail ${20 - index}`);
  expect(bench.subjects('gmail', 'INBOX')).toEqual(expected.filter((name) => name !== 'Mail 7'));
});

function includesUid(command: string, wanted: number): boolean {
  const range = /UID FETCH (\S+)/i.exec(command)?.[1] ?? '';
  return range.split(',').some((part) => {
    const [first = 0, last = first] = part.split(':').map(Number);
    return first <= wanted && wanted <= last;
  });
}

test('the download limit stops the background, not new mail or a requested body', async () => {
  // As if an earlier run had used it up.
  const database = openCache(bench.cachePath);
  new DownloadBudget(new Cache(database), bench.clock, 'zoho', 'zoho').count(100_000_000);
  database.close();

  const fake = await bench.fake(startZohoFake({ now, mail: manyMails(30), idle: false }));
  bench.start('zoho', fake);
  const isPaused = () => {
    const status = bench.engine.status('zoho');
    return status?.state === 'downloading' && status.paused;
  };
  await until(isPaused);
  await settle();
  expect(bench.subjects('zoho', 'INBOX')).toEqual([]);

  fake.control.addMessage('INBOX', { raw: rawMail('New') });
  bench.clock.advance(30_000);
  await until(() => bench.subjects('zoho', 'INBOX').length > 0);
  await until(isPaused);
  await settle();
  const [message] = bench.engine.page('zoho', 'INBOX', 0, 10).messages;
  expect(message?.subject).toBe('New');
  expect(bench.engine.message(message?.id ?? 0)?.downloaded).toBe(false);
  expect(Buffer.from(await bench.engine.body(message?.id ?? 0)).toString()).toBe(rawMail('New'));

  await bench.restart();
  bench.start('zoho', fake);
  await until(isPaused);
  await settle();
  expect(bench.subjects('zoho', 'INBOX')).toEqual(['New']);

  bench.clock.advance(16 * 60_000);
  await bench.upToDate('zoho');
  expect(bench.subjects('zoho', 'INBOX')).toHaveLength(31);
});

test('what is downloaded counts towards the limit', async () => {
  const mail = manyMails(5).map((one) => ({ ...one, raw: rawMail('Large', 'x'.repeat(200_000)) }));
  bench.start('gmail', await bench.fake(startGmailFake({ now, mail })));
  await bench.upToDate('gmail');
  await bench.engine.stopAccount('gmail');
  const database = openCache(bench.cachePath);
  const [counted] = new Cache(database).downloads('gmail', 0);
  database.close();
  // Base64 makes the text a third longer.
  expect(counted?.bytes).toBeGreaterThan(5 * 266_000);
  expect(counted?.bytes).toBeLessThan(5 * 300_000);
});

test('stopping works at any moment', async () => {
  const fake = await bench.fake(startGmailFake({ now }));
  for (const milliseconds of [0, 5, 20, 40, 80]) {
    bench.start('gmail', fake);
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
    await bench.engine.stopAccount('gmail');
    await until(() => fake.control.sessions().length === 0);
  }
  expect(offline()).toBe(0);
});

test('one body that the server cannot read does not cost the others theirs', async () => {
  const fake = await bench.fake(startGmailFake({ now, mail: manyMails(20), idle: false }));
  const rule = fake.script.add({
    on: 'command',
    command: 'UID FETCH',
    when: ({ data }) => data.includes('BODY.PEEK[]') && includesUid(data, 7),
    send: '$TAG NO Some messages could not be FETCHed (Failure)\r\n',
  });
  bench.start('gmail', fake);
  await bench.upToDate('gmail');
  const { messages } = bench.engine.page('gmail', 'INBOX', 0, 20);
  const without = messages.filter(({ id }) => !bench.engine.message(id)?.downloaded);
  expect(without.map(({ subject }) => subject)).toEqual(['Mail 7']);

  // It is not asked for in a circle.
  const { hits } = rule;
  await bench.nextCheck('gmail');
  expect(rule.hits).toBe(hits);
  await expect(bench.engine.body(without[0]?.id ?? 0)).rejects.toThrow('no longer where it was');
  expect(offline()).toBe(0);
});

test('bodies that came before a refusal are not downloaded again', async () => {
  const fake = await bench.fake(startZohoFake({ now, mail: manyMails(8), idle: false }));
  const requests: string[] = [];
  fake.script.add({
    on: 'response',
    command: 'UID FETCH',
    untagged: false,
    when: ({ tag }) => {
      const entry = fake.control.journal().find((one) => one.type === 'imap' && one.tag === tag);
      const args = JSON.stringify(entry?.type === 'imap' ? entry.args : '');
      const isBody = args.includes('BODY.PEEK') && args.includes('[]');
      if (isBody) requests.push(args);
      return isBody;
    },
    send: '$TAG NO Some messages could not be FETCHed (Failure)\r\n',
  });
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  const { messages } = bench.engine.page('zoho', 'INBOX', 0, 20);
  expect(messages.every(({ id }) => bench.engine.message(id)?.downloaded)).toBe(true);
  expect(requests).toHaveLength(1);
});

for (const [what, rule] of [
  ['greet', { on: 'greeting', drop: true }],
  ['answer the sign-in', { on: 'command', match: /AUTHENTICATE/, drop: true }],
  ['answer a check', { on: 'command', command: 'LIST', drop: true }],
] as const) {
  test(`a server that does not ${what} is noticed`, async () => {
    const fake = await bench.fake(startZohoFake({ now, idle: false }));
    fake.script.add(rule);
    await bench.restart({ silenceLimit: 300 });
    bench.start('zoho', fake);
    await until(() => bench.state('zoho') === 'offline', 2000);
    expect(bench.engine.status('zoho')).toEqual({
      state: 'offline',
      reason: 'The server did not answer in time.',
    });
  });
}

test('quiet connections stay open between two checks that are far apart', async () => {
  const fake = await bench.fake(startZohoFake({ now }));
  await bench.restart({ silenceLimit: 400, checkEvery: 10 * 60_000 });
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  await until(() => commands(fake).includes('IDLE'));
  await settle();
  const sessions = () => fake.control.sessions().map(({ session }) => session);
  const before = sessions();
  bench.statuses = [];
  fake.control.clearJournal();
  for (let minutes = 1; minutes <= 9; minutes++) {
    bench.clock.advance(60_000);
    await settle();
  }
  expect(sessions()).toEqual(before);
  expect(bench.statuses).toEqual([]);
  // The watcher stopped and began to listen again, and no check came of it.
  expect(commands(fake)).toContain('IDLE');
  expect(commands(fake)).not.toContain('LIST');
});

test('new mail is pushed also while the watcher keeps its connection alive', async () => {
  const fake = await bench.fake(startZohoFake({ now }));
  await bench.restart({ silenceLimit: 400 });
  // The worker sends no NOOP here, because the clock stands still.
  fake.script.add({
    on: 'command',
    command: 'NOOP',
    times: 1,
    when: () => {
      fake.control.addMessage('INBOX', { raw: rawMail('In between') });
      return true;
    },
    run: true,
  });
  bench.start('zoho', fake);
  await until(() => bench.subjects('zoho', 'INBOX').includes('In between'), 2000);
});

const passingRefusals = [
  'Too many simultaneous connections. (Failure)',
  'Account exceeded command or bandwidth limits. (Failure)',
];

for (const text of passingRefusals) {
  test(`"${text}" is not a wrong password`, async () => {
    const fake = await bench.fake(startGmailFake({ now, idle: false }));
    const refusal = { times: 1, send: `$TAG NO [ALERT] ${text}\r\n` };
    fake.script.add({ on: 'command', match: /AUTHENTICATE/, ...refusal });
    fake.script.add({ on: 'command', command: 'LIST', ...refusal });
    bench.start('gmail', fake);
    const busy = { state: 'offline', reason: 'The server is busy.' };
    await until(() => offline() === 1);
    expect(bench.engine.status('gmail')).toEqual(busy);
    // The next attempt signs in and is refused at its first real command.
    bench.clock.advance(10_000);
    await until(() => offline() === 2);
    expect(bench.engine.status('gmail')).toEqual(busy);
    bench.clock.advance(30_000);
    await bench.upToDate('gmail');
    expect(bench.statuses.some(({ state }) => state === 'sign-in-refused')).toBe(false);
  });
}

test('the code for a full mailbox is not a wrong password either', async () => {
  const fake = await bench.fake(startGmailFake({ now, idle: false }));
  const send = '$TAG NO [OVERQUOTA] Later\r\n';
  fake.script.add({ on: 'command', match: /AUTHENTICATE/, times: 1, send });
  bench.start('gmail', fake);
  await until(() => offline() === 1);
  const busy = { state: 'offline', reason: 'The server is busy.' };
  expect(bench.engine.status('gmail')).toEqual(busy);
  bench.clock.advance(10_000);
  await bench.upToDate('gmail');
});

test('a refused password stays a refused sign-in, whatever code comes with it', async () => {
  const fake = await bench.fake(startGmailFake({ now, idle: false }));
  for (const text of [
    '[AUTHENTICATIONFAILED] Invalid credentials (Failure)',
    '[ALERT] Application-specific password required: https://help.example.com/ (Failure)',
  ]) {
    const refusal = { times: 1, send: `$TAG NO ${text}\r\n` };
    fake.script.add({ on: 'command', match: /AUTHENTICATE/, ...refusal });
    bench.start('gmail', fake);
    await until(() => bench.state('gmail') === 'sign-in-refused');
    await bench.engine.stopAccount('gmail');
  }
  expect(offline()).toBe(0);
});
