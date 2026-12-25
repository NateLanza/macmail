import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import imapkit from 'imapkit';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { realClock } from '../clock.ts';
import { findSignInProblems } from '../signInCheck.ts';
import {
  createConnection,
  describeFailure,
  type ServerSettings,
  signIn,
  withoutEncryption,
} from './connection.ts';

/** As if the gate were open for this one host, because the rule about encryption has to stay. */
vi.mock('../safetyGate.ts', async (importOriginal) => {
  const gate = await importOriginal<typeof import('../safetyGate.ts')>();
  const assertHostAllowed = (host: string) => {
    if (host !== 'mail.example') gate.assertHostAllowed(host);
  };
  return { ...gate, assertHostAllowed };
});

/** The one that the fake server shows. */
const cert = readFileSync(
  join(dirname(createRequire(import.meta.url).resolve('imapkit/package.json')), 'cert/server.crt'),
  'utf8',
);
const password = 'opal-lantern-42';

const standard = getCACertificates('default');
const running: ReturnType<typeof imapkit>[] = [];
beforeEach(() => setDefaultCACertificates([...standard, cert]));
afterEach(async () => {
  setDefaultCACertificates(standard);
  await Promise.all(running.splice(0).map((server) => server.stop()));
});

async function start(options: { plugins?: string[]; secure?: boolean } = {}) {
  const { plugins = [], secure = false } = options;
  const server = imapkit({
    users: { kim: { password } },
    plugins: ['ID', 'AUTH=PLAIN', 'SASL-IR', ...plugins],
    journal: true,
    secureConnection: secure,
  });
  running.push(server);
  const heard: string[] = [];
  server.on('trace', ({ direction, data }: { direction: string; data: Buffer }) => {
    if (direction === 'in') heard.push(data.toString('latin1'));
  });
  const port = await server.start(0, '127.0.0.1');
  return { server, port, heard: () => heard.join('') };
}

async function attempt(port: number, encryption: ServerSettings['encryption']): Promise<string> {
  const client = createConnection({
    ...{ host: '127.0.0.1', port, encryption, user: 'kim', password },
  });
  try {
    await signIn(client);
    return client.secureConnection ? 'encrypted' : 'readable';
  } catch (error) {
    return describeFailure(error);
  } finally {
    client.close();
  }
}

/** Whatever the way of signing in, the password would be in the text in one of these forms. */
const isPasswordIn = (text: string) =>
  text.includes(password) ||
  (text.match(/[A-Za-z0-9+/=]{8,}/g) ?? []).some((part) =>
    Buffer.from(part, 'base64').toString().includes(password),
  );

test('reads mail with encryption from the first byte and after STARTTLS', async () => {
  const immediate = await start({ secure: true });
  expect(await attempt(immediate.port, 'immediate')).toBe('encrypted');
  const later = await start({ plugins: ['STARTTLS'] });
  expect(await attempt(later.port, 'starttls')).toBe('encrypted');
  expect(isPasswordIn(later.heard())).toBe(true);
  const [beforeEncryption] = later.heard().split('STARTTLS');
  expect(isPasswordIn(beforeEncryption ?? '')).toBe(false);
});

test('a server that does not offer STARTTLS, or takes it back, does not get the password', async () => {
  const without = await start();
  expect(await attempt(without.port, 'starttls')).toBe(withoutEncryption);
  expect(without.heard()).toContain('CAPABILITY');
  expect(isPasswordIn(without.heard())).toBe(false);

  const refusing = await start({ plugins: ['STARTTLS'] });
  refusing.server.script.add({ on: 'command', command: 'STARTTLS', send: '$TAG NO Not now\r\n' });
  expect(await attempt(refusing.port, 'starttls')).toBe(withoutEncryption);
  expect(isPasswordIn(refusing.heard())).toBe(false);

  // Somebody in between who says that the sign-in is done already.
  const greeting = await start({ plugins: ['STARTTLS'] });
  greeting.server.script.add({ on: 'greeting', send: '* PREAUTH Welcome\r\n' });
  expect(await attempt(greeting.port, 'starttls')).toBe(withoutEncryption);
  expect(isPasswordIn(greeting.heard())).toBe(false);
});

test('a server without encryption gets nothing when it should encrypt from the first byte', async () => {
  const plain = await start();
  expect(await attempt(plain.port, 'immediate')).toBe(withoutEncryption);
  expect(isPasswordIn(plain.heard())).toBe(false);
});

test('a server that cannot prove who it is does not get the password', async () => {
  setDefaultCACertificates(standard);
  const immediate = await start({ secure: true });
  const later = await start({ plugins: ['STARTTLS'] });
  for (const [server, encryption] of [
    [immediate, 'immediate'],
    [later, 'starttls'],
  ] as const) {
    expect(await attempt(server.port, encryption)).toBe(
      'The server could not prove who it is, so nothing was sent to it.',
    );
    expect(isPasswordIn(server.heard())).toBe(false);
  }
});

test('reading without encryption is only for this computer, also when the gate is open', () => {
  const connect = vi.spyOn(net, 'connect');
  const server = { host: 'mail.example', port: 143, user: 'kim', password };
  expect(() => createConnection({ ...server, encryption: 'none' })).toThrow('without encryption');
  expect(() => createConnection({ ...server, encryption: 'starttls' })).not.toThrow();
  expect(connect).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

test('an account whose servers are elsewhere is not tried without encryption', async () => {
  const connect = vi.spyOn(net, 'connect');
  const server = { host: 'mail.example', port: 143, encryption: 'none' } as const;
  const account = { id: '', kind: 'other', user: 'kim', password, outgoing: server } as const;
  const message = 'MacMail gives a password to a server only with encryption.';
  expect(await findSignInProblems({ ...account, ...server }, realClock)).toEqual([
    { server: 'incoming', kind: 'no-encryption', message },
    { server: 'outgoing', kind: 'no-encryption', message },
  ]);
  expect(connect).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

test('the ID command says the name of the app and nothing else', async () => {
  const { server, port } = await start();
  expect(await attempt(port, 'none')).toBe('readable');
  const sent = server.control
    .journal({ type: 'imap' })
    .flatMap((entry) => (entry.type === 'imap' && entry.command === 'ID' ? [entry.args] : []));
  expect(sent.length).toBeGreaterThan(0);
  for (const args of sent) {
    expect(args).toEqual([
      [
        { type: 'STRING', value: 'name' },
        { type: 'STRING', value: 'MacMail' },
      ],
    ]);
  }
});
