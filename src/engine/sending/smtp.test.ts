import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { FakeSmtp, type FakeSmtpOptions } from '../../fakes/smtp.ts';
import type { AttemptRecipient } from '../../shared/outbox.ts';
import { TestClock } from '../clock.ts';
import { startTime } from '../testing.ts';
import { assertEncrypted, deliver, type OutgoingServer } from './smtp.ts';

const files = join(dirname(createRequire(import.meta.url).resolve('imapkit/package.json')), 'cert');
const cert = readFileSync(join(files, 'server.crt'), 'utf8');
const key = readFileSync(join(files, 'server.key'), 'utf8');

const running: FakeSmtp[] = [];
const standard = getCACertificates('default');
beforeEach(() => setDefaultCACertificates([...standard, cert]));
afterEach(async () => {
  setDefaultCACertificates(standard);
  await Promise.all(running.splice(0).map((server) => server.stop()));
});

async function start(type?: 'immediate' | 'starttls'): Promise<FakeSmtp> {
  const options: FakeSmtpOptions = {
    ...{ user: 'kim', password: 'demo', host: '127.0.0.1', port: 0, pipelining: true },
    onTaken: () => {},
    ...(type && { encryption: { type, key, cert } }),
  };
  const smtp = await FakeSmtp.start(options);
  running.push(smtp);
  return smtp;
}

function send(
  { port }: { port: number },
  encryption: OutgoingServer['encryption'],
  onHandOver: (recipients: AttemptRecipient[]) => void = () => {},
  host = '127.0.0.1',
) {
  return deliver({
    server: { host, port, encryption },
    ...{ user: 'kim', password: 'demo', from: 'kim@example.com', to: ['jo@example.com'] },
    source: Buffer.from('Subject: Hello\r\n\r\n.\r\n..\r\nNo line at the end'),
    clock: new TestClock(startTime),
    signal: new AbortController().signal,
    onStage: () => {},
    onHandOver,
  });
}

test.each(['immediate', 'starttls'] as const)('sends with encryption: %s', async (type) => {
  const smtp = await start(type);
  expect(await send(smtp, type)).toMatchObject({ result: 'accepted', reached: 'answered' });
  expect(smtp.taken).toHaveLength(1);
});

test('without STARTTLS nothing is said to a server that should have it', async () => {
  const smtp = await start();
  const points: string[] = [];
  smtp.onPoint = (point) => points.push(point);
  expect(await send(smtp, 'starttls')).toMatchObject({ result: 'no-server' });
  expect(points).toEqual(['greeting']);
});

test('a server that cannot prove who it is gets nothing', async () => {
  setDefaultCACertificates(standard);
  for (const type of ['immediate', 'starttls'] as const) {
    const smtp = await start(type);
    const points: string[] = [];
    smtp.onPoint = (point) => points.push(point);
    expect(await send(smtp, type)).toMatchObject({
      result: 'no-server',
      words: 'The server could not prove who it is, so nothing was sent to it.',
    });
    expect(points).not.toContain('sign-in');
  }
});

test('no encryption is only for this computer', () => {
  for (const host of ['localhost', '127.0.0.1', '127.1.2.3', '::1']) {
    expect(() => assertEncrypted({ host, port: 25, encryption: 'none' })).not.toThrow();
  }
  for (const host of ['mail.example', '10.0.0.1', '127.0.0.1.example', '', '0.0.0.0']) {
    expect(() => assertEncrypted({ host, port: 25, encryption: 'none' })).toThrow('encryption');
    expect(() => assertEncrypted({ host, port: 465, encryption: 'immediate' })).not.toThrow();
  }
});

test('the safety gate stands before every connection', async () => {
  const outcome = await send({ port: 465 }, 'immediate', undefined, 'mail.example');
  expect(outcome).toMatchObject({ result: 'no-server', reached: 'connecting' });
  expect(outcome.words).toContain('does not connect to real mail servers yet');
});

test('the end of the message leaves only after the record of it', async () => {
  const smtp = await start();
  const points: string[] = [];
  smtp.onPoint = (point) => points.push(point);
  const outcome = await send(smtp, 'none', () => {
    throw new Error('No room');
  });
  expect(outcome).toMatchObject({ result: 'later', reached: 'body' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(points.at(-1)).toBe('body');
  expect(smtp.taken).toEqual([]);

  let given: AttemptRecipient[] = [];
  await send(smtp, 'none', (recipients) => {
    given = recipients;
  });
  expect(given).toEqual([{ address: 'jo@example.com', answer: 'taken', words: null }]);
  expect(String(smtp.taken[0]?.source)).toBe(
    'Subject: Hello\r\n\r\n.\r\n..\r\nNo line at the end\r\n',
  );
  // Not the name of this computer.
  expect(smtp.taken[0]?.client).toBe('[127.0.0.1]');
});
