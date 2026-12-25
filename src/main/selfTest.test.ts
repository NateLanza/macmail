import { expect, test } from 'vitest';
import { checkIds, formatReport } from '../shared/selfTest.ts';
import { runCheck, type SelfTestTools } from './selfTest.ts';

const limits = { notificationMs: 1_000, otherMs: 1_000 };

function mac(changes: Partial<SelfTestTools> = {}): SelfTestTools {
  return {
    platform: 'darwin',
    arch: 'arm64',
    systemVersion: () => '26.6.1',
    verifySignature: async () => {},
    showNotification: async () => {},
    storeAndRead: async (secret) => secret,
    checkDisk: async () => ({ fullFlush: true, millisecondsPerWrite: 4.25 }),
    ...changes,
  };
}

test('every check passes on a Mac where everything works', async () => {
  const results = await Promise.all(checkIds.map((id) => runCheck(id, mac(), limits)));
  expect(results.map((result) => result.status)).toEqual(checkIds.map(() => 'pass'));
  expect(results[0]?.detail).toBe('macOS 26.6.1 on Apple Silicon.');
});

test('no check passes away from a Mac', async () => {
  for (const id of checkIds) {
    const result = await runCheck(id, mac({ platform: 'linux' }), limits);
    expect(result.status).toBe('not-run');
  }
});

test.each([
  ['system', { arch: 'x64' }, 'This Mac is x64, not Apple Silicon.'],
  [
    'signature',
    { verifySignature: () => Promise.reject(new Error('codesign: invalid signature')) },
    'codesign: invalid signature',
  ],
  [
    'notification',
    { showNotification: () => Promise.reject(new Error('not allowed')) },
    'not allowed',
  ],
  [
    'keychain',
    { storeAndRead: async () => 'something else' },
    'The value read back was not the value saved.',
  ],
  [
    'disk',
    { checkDisk: async () => ({ fullFlush: false, millisecondsPerWrite: 1 }) },
    'SQLite did not turn on full flushing.',
  ],
] as const)('%s fails and says why', async (id, change, detail) => {
  expect(await runCheck(id, mac(change), limits)).toEqual({ id, status: 'fail', detail });
});

test('a check that never answers is reported as not run', async () => {
  const silent = mac({ showNotification: () => new Promise(() => {}) });
  const result = await runCheck('notification', silent, { notificationMs: 20, otherMs: 20 });
  expect(result.status).toBe('not-run');
  expect(result.detail).toContain('Allow notifications');
});

test('the copied report names each check, its result and the reason', () => {
  const report = formatReport('MacMail 1.2.3', [
    { id: 'disk', status: 'not-run', detail: 'This check needs a Mac.' },
  ]);
  expect(report).toBe('MacMail 1.2.3\nSafe writes to disk: Not run. This check needs a Mac.');
});
