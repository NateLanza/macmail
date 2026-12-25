import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { assertHostAllowed, HostRefusedError } from './safetyGate.ts';
import { createConnection } from './sync/connection.ts';

test.each(['127.0.0.1', '127.8.9.10', '::1', 'localhost', 'LOCALHOST'])(
  'lets %s through',
  (host) => {
    expect(() => assertHostAllowed(host)).not.toThrow();
  },
);

test.each([
  'imap.gmail.com',
  'imap.zoho.com',
  '127.0.0.1.example.com',
  '127.example.com',
  'localhost.example.com',
  'localhost.',
  'evil.example#127.0.0.1',
  '127.0.0.1@evil.example',
  ' 127.0.0.1',
  '127.0.0.1\n',
  '',
  '0.0.0.0',
  '::',
  // 142.250.1.109 in other spellings.
  '142.250.1.109',
  '2398748013',
  '0x8efa016d',
  '0216.0372.01.0155',
  '::ffff:142.250.1.109',
  '::ffff:8efa:16d',
  '[::ffff:142.250.1.109]',
  '2001:db8::1',
  // This computer in spellings that not every program reads the same way.
  '2130706433',
  '127.1',
  '0177.0.0.1',
])('refuses %j', (host) => {
  expect(() => assertHostAllowed(host)).toThrow(HostRefusedError);
  const server = {
    host,
    port: 993,
    encryption: 'immediate' as const,
    user: 'kim@example.com',
    password: 'secret',
  };
  expect(() => createConnection(server)).toThrow(HostRefusedError);
});

const sources = (directory: string) =>
  readdirSync(join(import.meta.dirname, '..', directory), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => ({
      name: join(directory, name),
      text: readFileSync(join(import.meta.dirname, '..', directory, name), 'utf8'),
    }));

test('one place makes connections', () => {
  // `testing.ts` plays another mail program in tests.
  const engine = sources('engine').filter(({ name }) => name !== join('engine', 'testing.ts'));
  const making = engine.filter(({ text }) => /\bnew ImapFlow\b|from 'node:(net|tls)'/.test(text));
  expect(making.map(({ name }) => name).sort()).toEqual([
    join('engine', 'remotePictures.ts'),
    join('engine', 'safetyGate.ts'),
    join('engine', 'sync', 'connection.ts'),
  ]);
  const gate = making.find(({ name }) => name.endsWith('safetyGate.ts'));
  expect(gate?.text).toContain("import { isIPv4 } from 'node:net'");
  // It asks web servers for pictures, after the same gate, and knows of addresses from here only.
  const pictures = making.find(({ name }) => name.endsWith('remotePictures.ts'));
  expect(pictures?.text).toContain("import { BlockList, isIP } from 'node:net'");
  expect(making.map(({ text }) => text.split('new ImapFlow').length - 1).sort()).toEqual([0, 0, 1]);
});

test('the engine and the fakes run without Electron', () => {
  const files = [...sources('engine'), ...sources('fakes')];
  expect(files.length).toBeGreaterThan(15);
  // The engine's process is started by Electron, but nothing it loads for mail may need that.
  const using = files.filter(({ text }) => /from 'electron|import\('electron/.test(text));
  expect(using.map(({ name }) => name)).toEqual([]);
});
