import { afterEach, beforeEach, expect, test } from 'vitest';
import { startGmailFake } from '../fakes/gmail.ts';
import type { FakeServer } from '../fakes/server.ts';
import { startZohoFake } from '../fakes/zoho.ts';
import type { NewMail } from '../shared/mail.ts';
import type { MailEngine } from './mailEngine.ts';
import { Bench, elsewhere, manyMails, rawMail, settle, until } from './testing.ts';

let bench: Bench;
let told: { subjects: string[]; isAfterGap: boolean }[];
beforeEach(() => {
  bench = new Bench();
  listen(bench.engine);
});
afterEach(() => bench.close());

function listen(engine: MailEngine): void {
  told = [];
  engine.on('new-mail', ({ messages, isAfterGap }: NewMail) => {
    told.push({ subjects: messages.map(({ subject }) => subject).sort(), isAfterGap });
  });
}

const put = (fake: FakeServer, subjects: string[], flags: string[] = [], folder = 'INBOX') =>
  elsewhere(fake, folder, async (client) => {
    for (const subject of subjects)
      await client.append(folder, Buffer.from(rawMail(subject)), flags);
  });
const has = (kind: string, subject: string) =>
  until(() => bench.subjects(kind, 'INBOX').includes(subject));

const providers = [
  { kind: 'gmail', starting: startGmailFake, trash: '[Gmail]/Trash' },
  { kind: 'zoho', starting: startZohoFake, trash: 'Trash' },
] as const;

for (const { kind, starting, trash } of providers) {
  const start = async (mail = manyMails(30)) => {
    const fake = await bench.fake(starting({ mail, now: () => bench.clock.now() }));
    bench.start(kind, fake);
    await bench.upToDate(kind);
    return fake;
  };

  test(`${kind}: the first download is not new mail, and what comes after it is`, async () => {
    // Unread mail, or nothing would be told of it in any case.
    const fake = await start(manyMails(30).map((one) => ({ ...one, flags: [] })));
    await settle();
    await bench.nextCheck(kind);
    expect(told).toEqual([]);
    await put(fake, ['Hello']);
    await until(() => told.length > 0);
    await bench.nextCheck(kind);
    expect(told).toEqual([{ subjects: ['Hello'], isAfterGap: false }]);
  });

  test(`${kind}: mail that is read, filed or in another folder is not told`, async () => {
    const fake = await start();
    await put(fake, ['Read elsewhere'], ['\\Seen']);
    await has(kind, 'Read elsewhere');
    await put(fake, ['Thrown away'], [], trash);
    await bench.nextCheck(kind);
    expect(told).toEqual([]);
  });

  test(`${kind}: a message that is moved into the Inbox, or back into it, is not new`, async () => {
    const fake = await start();
    await put(fake, ['To and fro']);
    await until(() => told.length === 1);
    const { engine } = bench;
    const id = engine.messageIds(kind, 'INBOX')[0] ?? 0;
    const undo = engine.act(kind, 'INBOX', [id], { type: 'trash' });
    await until(() => fake.control.listMessages(trash).length === 1);
    await bench.nextCheck(kind);
    engine.undo(undo);
    await until(() => fake.control.listMessages(trash).length === 0);
    await bench.nextCheck(kind);
    expect(bench.subjects(kind, 'INBOX')).toContain('To and fro');

    // Another program moves it away and back.
    for (const [from, to] of [
      ['INBOX', trash],
      [trash, 'INBOX'],
    ] as const) {
      await elsewhere(fake, from, (client) =>
        client.messageMove({ header: { subject: 'To and fro' } }, to),
      );
      await bench.nextCheck(kind);
    }
    expect(bench.subjects(kind, 'INBOX')).toContain('To and fro');
    expect(told).toHaveLength(1);
  });

  test(`${kind}: what came while the app was closed is told at once`, async () => {
    const fake = await start();
    await bench.engine.stop();
    await put(fake, ['One', 'Two']);
    await put(fake, ['Read by then'], ['\\Seen']);
    bench.engine = bench.open();
    listen(bench.engine);
    bench.start(kind, fake);
    await until(() => told.length > 0);
    await bench.upToDate(kind);
    await put(fake, ['Three']);
    await until(() => told.length > 1);
    expect(told).toEqual([
      { subjects: ['One', 'Two'], isAfterGap: true },
      { subjects: ['Three'], isAfterGap: false },
    ]);
  });
}

test('what came to several accounts during a gap is told once', async () => {
  const options = { mail: manyMails(3), now: () => bench.clock.now() };
  const fakes = [
    await bench.fake(startGmailFake(options)),
    await bench.fake(startZohoFake(options)),
  ];
  const startBoth = async () => {
    for (const [at, fake] of fakes.entries()) bench.start(at === 0 ? 'gmail' : 'zoho', fake);
    await Promise.all([bench.upToDate('gmail'), bench.upToDate('zoho')]);
  };
  await startBoth();
  await bench.engine.stop();
  for (const [at, fake] of fakes.entries()) await put(fake, [`Mail for ${at}`]);
  bench.engine = bench.open();
  listen(bench.engine);
  await startBoth();
  await until(() => told.length > 0);
  await settle();
  expect(told).toEqual([{ subjects: ['Mail for 0', 'Mail for 1'], isAfterGap: true }]);
});
