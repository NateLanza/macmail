import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { startGmailFake } from '../../fakes/gmail.ts';
import type { FakeServer } from '../../fakes/server.ts';
import { startZohoFake } from '../../fakes/zoho.ts';
import type { OutboxMessage } from '../../shared/outbox.ts';
import { Bench, outgoingMail, rawMail, settle, until } from '../testing.ts';
import { readBounceReport } from './bounceReport.ts';

vi.setConfig({ testTimeout: 40_000 });

let bench: Bench;
let fake: FakeServer;
/** The ids of the messages that the user was told about. */
let told: number[];

const now = () => bench.clock.now();
const outbox = () => bench.engine.outbox;
const listen = () => outbox().on('bounced', ({ id }) => told.push(id));

beforeEach(() => {
  bench = new Bench();
  told = [];
  listen();
});
afterEach(() => bench.close());

const starts = {
  gmail: startGmailFake,
  'gmail with IDs of its own': (options: Parameters<typeof startGmailFake>[0]) =>
    startGmailFake({ ...options, replacesId: true }),
  zoho: startZohoFake,
};

async function begin(which: keyof typeof starts, options = {}): Promise<void> {
  fake = await bench.fake(starts[which]({ now, mail: [], idle: false, ...options }));
  bench.start('zoho', fake, { kind: which === 'zoho' ? 'zoho' : 'gmail' });
  await bench.upToDate('zoho');
}

const people = (...addresses: string[]) => addresses.map((address) => ({ name: '', address }));
const read = (id: number): OutboxMessage => {
  const message = outbox().history(id)?.message;
  if (!message) throw new Error('There is no such message');
  return message;
};
const failed = (id: number) =>
  read(id).recipients.flatMap(({ address, bounce }) => (bounce ? [address] : []));

async function send(...to: string[]): Promise<number> {
  const id = await outbox().send(outgoingMail('zoho', { to: people(...to) }));
  await until(() => read(id).acceptedAt !== null);
  return id;
}

/** Until the app has read everything that has arrived. */
async function readAll(): Promise<void> {
  await bench.nextCheck('zoho');
  await settle();
}

const put = (raw: string) =>
  fake.control.addMessage('INBOX', { raw, internaldate: new Date(now()) });

interface Report {
  /** The last part: what the report has of the original. */
  about: string;
  /** The fields for each recipient. Undefined without a part for them. */
  status?: string[];
  headers?: string[];
}

/** A report that has only what the test is about. */
const report = ({ about, status, headers = [] }: Report) =>
  [
    'From: MAILER-DAEMON@mail.example',
    'To: alex@example.com',
    'Subject: It did not arrive',
    ...headers,
    'MIME-Version: 1.0',
    'Content-Type: multipart/report; report-type=delivery-status; boundary=x',
    '',
    '--x\r\nContent-Type: text/plain\r\n\r\nSomebody did not get it.',
    ...(status
      ? [
          '--x\r\nContent-Type: message/delivery-status\r\n\r\nReporting-MTA: dns; mail.example\r\n',
          `${status.join('\r\n\r\n')}\r\n`,
        ]
      : []),
    `--x\r\nContent-Type: text/rfc822-headers\r\n\r\n${about}\r\n`,
    '--x--',
    '',
  ].join('\r\n');
const about = (id: number) => `Subject: Plans\r\nMessage-ID: ${read(id).messageId}`;
const fieldsFor = (address: string, action = 'failed') =>
  `Final-Recipient: rfc822; ${address}\r\nAction: ${action}\r\nStatus: 5.1.1`;

test.each(Object.keys(starts) as (keyof typeof starts)[])(
  'on %s a report marks the one who did not get it and nobody else',
  async (which) => {
    await begin(which);
    const other = await send('Gone@bounce.example');
    const id = await send('kim@example.com', 'gone@bounce.example', 'sam@example.com');
    const fine = await send('kim@example.com');
    await until(() => [other, id, fine].every((one) => read(one).state === 'confirmed'));
    await readAll();
    const bounces = read(id).recipients.map(({ bounce }) => bounce);
    expect(bounces).toEqual([
      null,
      {
        at: expect.any(Number),
        words: expect.stringMatching(/^550.*account that you tried to reach does not exist/),
        status: '5.1.1',
      },
      null,
    ]);
    expect(failed(other)).toEqual(['Gone@bounce.example']);
    expect(failed(fine)).toEqual([]);
    // The word of delay comes first, and is not the one that was believed.
    const subjects = bench.engine.page('zoho', 'INBOX', 0, 10).messages.map((one) => one.subject);
    expect(subjects.reverse()).toEqual(
      which === 'zoho'
        ? ['Undelivered Mail Returned to Sender', 'Undelivered Mail Returned to Sender']
        : ['Delay', 'Failure', 'Delay', 'Failure'].map(
            (what) => `Delivery Status Notification (${what})`,
          ),
    );
    expect(read(id)).toMatchObject({ state: 'confirmed', bouncedAt: null });
    // Also not again after a restart.
    await bench.restart();
    listen();
    bench.start('zoho', fake, { kind: which === 'zoho' ? 'zoho' : 'gmail' });
    await readAll();
    expect(told.sort()).toEqual([other, id]);
  },
);

test('a word of delay changes nothing, and neither does one of passing on', async () => {
  await begin('zoho');
  const id = await send('kim@example.com');
  for (const action of ['delayed', 'relayed', 'delivered', 'expanded']) {
    put(report({ about: about(id), status: [fieldsFor('kim@example.com', action)] }));
  }
  await readAll();
  expect(failed(id)).toEqual([]);
  expect(read(id).bouncedAt).toBeNull();
  expect(told).toEqual([]);
});

test('a report that comes twice is told once, and one about somebody else later again', async () => {
  await begin('zoho');
  const id = await send('kim@example.com', 'sam@example.com');
  const kim = report({ about: about(id), status: [fieldsFor('kim@example.com')] });
  put(kim);
  put(kim);
  await readAll();
  expect(told).toEqual([id]);
  const { bounce } = read(id).recipients[0] ?? {};
  put(
    report({
      about: about(id),
      status: [fieldsFor('kim@example.com'), fieldsFor('SAM@example.com')],
    }),
  );
  await readAll();
  expect(told).toEqual([id, id]);
  expect(failed(id)).toEqual(['kim@example.com', 'sam@example.com']);
  expect(read(id).recipients[0]?.bounce).toEqual(bounce);
});

test('without the part about recipients another header counts, and without both the message', async () => {
  await begin('zoho');
  const [one, two] = [
    await send('kim@example.com', 'sam@example.com'),
    await send('kim@example.com'),
  ];
  put(
    report({ about: about(one), headers: ['X-Failed-Recipients: sam@example.com, x@example.com'] }),
  );
  put(report({ about: about(two) }));
  await readAll();
  expect(failed(one)).toEqual(['sam@example.com']);
  expect(read(one).bouncedAt).toBeNull();
  expect(failed(two)).toEqual([]);
  expect(read(two).bouncedAt).toBe(now());
  expect(told.sort()).toEqual([one, two]);
});

test('nothing changes for a message of somebody else, or for somebody we did not write to', async () => {
  await begin('zoho');
  const id = await send('kim@example.com');
  const status = [fieldsFor('kim@example.com')];
  put(report({ about: 'Message-ID: <other@example.com>', status }));
  put(report({ about: 'Subject: Plans', status }));
  put(report({ about: about(id), status: [fieldsFor('pat@example.com')] }));
  // An ordinary message that has the same in it.
  put(
    report({ about: about(id), status })
      .replace('MAILER-DAEMON', 'robin')
      .replace('report;', 'mixed;'),
  );
  await readAll();
  expect(failed(id)).toEqual([]);
  expect(read(id).bouncedAt).toBeNull();
  expect(told).toEqual([]);
});

test('reports that are cut off or broken mark nobody wrongly and stop nothing', async () => {
  await begin('zoho');
  const id = await send('kim@example.com', 'sam@example.com');
  const whole = report({ about: about(id), status: [fieldsFor('kim@example.com')] });
  for (let end = 100; end < whole.length; end += 25) {
    const found = await readBounceReport(Buffer.from(whole.slice(0, end))).catch(() => undefined);
    for (const { addresses } of found?.failed ?? []) expect(addresses).toEqual(['kim@example.com']);
    put(whole.slice(0, end));
  }
  put(report({ about: about(id), status: [fieldsFor(`${'x'.repeat(100_000)}@example.com`)] }));
  put(report({ about: `Message-ID: ${'<'.repeat(200_000)}`, status: [' : \r\n'.repeat(20_000)] }));
  put(rawMail('After all of them', 'Marzipan'));
  await readAll();
  await until(() => bench.engine.search({ text: 'marzipan', offset: 0, limit: 1 }).total === 1);
  expect(failed(id).filter((address) => address !== 'kim@example.com')).toEqual([]);
});

test('a report with very many recipients is read as far as its limit', async () => {
  const status = Array.from({ length: 5000 }, (_, index) => fieldsFor(`a${index}@example.com`));
  const found = await readBounceReport(
    Buffer.from(report({ about: 'Message-ID: <a@b.example>', status })),
  );
  expect(found?.failed).toHaveLength(1000);
});

test('it can come while the message is in question, and before its copy is there', async () => {
  await begin('zoho', { filesCopies: false });
  const accepted = await send('gone@bounce.example');
  fake.smtp.failNext({ at: 'end', does: 'drop', accepts: true });
  const message = outgoingMail('zoho', { to: people('away@bounce.example') });
  const unclear = await outbox().send(message);
  await until(() => read(unclear).state === 'unclear');
  await readAll();
  expect(read(accepted).state).toBe('accepted');
  expect(read(unclear).state).toBe('unclear');
  expect(failed(accepted)).toEqual(['gone@bounce.example']);
  expect(failed(unclear)).toEqual(['away@bounce.example']);
  expect(told.sort()).toEqual([accepted, unclear]);
});

test('a report that could not be written down is read again at the next start', async () => {
  await begin('zoho');
  const id = await send('kim@example.com');
  const other = new DatabaseSync(bench.cachePath.replace('cache.db', 'outbox.db'));
  other.exec(`CREATE TRIGGER no_room BEFORE UPDATE OF bounced_at ON recipients
    BEGIN SELECT RAISE(ROLLBACK, 'full'); END`);
  put(report({ about: about(id), status: [fieldsFor('kim@example.com')] }));
  put(rawMail('After it', 'Marzipan'));
  await readAll();
  await until(() => bench.engine.search({ text: 'marzipan', offset: 0, limit: 1 }).total === 1);
  expect(failed(id)).toEqual([]);
  other.exec('DROP TRIGGER no_room');
  other.close();
  await bench.restart();
  listen();
  await until(() => failed(id).length === 1);
  // The user is told when the account is there.
  await settle();
  expect(told).toEqual([]);
  bench.start('zoho', fake);
  expect(told).toEqual([id]);
});
