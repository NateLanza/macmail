import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { app, Notification, safeStorage } from 'electron';
import { product } from '../shared/product.ts';
import type { EngineClient } from './engineClient.ts';
import type { SelfTestTools } from './selfTest.ts';

/** The self-test's tools, on the computer the app is running on. */
export function macTools(engine: EngineClient): SelfTestTools {
  return {
    platform: process.platform,
    arch: process.arch,
    systemVersion: () => process.getSystemVersion(),
    verifySignature,
    showNotification,
    storeAndRead,
    checkDisk: () => engine.request('checkDisk', { directory: app.getPath('userData') }),
  };
}

function verifySignature(): Promise<void> {
  // <name>.app/Contents/MacOS/<name>
  const bundle = resolve(app.getPath('exe'), '..', '..', '..');
  return new Promise((done, reject) => {
    execFile(
      '/usr/bin/codesign',
      ['--verify', '--deep', '--strict', bundle],
      (error, _, stderr) => {
        if (error) reject(new Error(`codesign: ${stderr.trim() || error.message}`));
        else done();
      },
    );
  });
}

/** Notifications still waiting for an answer. Without this, only their own callbacks hold them. */
const waitingNotifications = new Set<Notification>();

async function showNotification(): Promise<void> {
  const notification = new Notification({
    title: product.name,
    body: 'Notifications work.',
  });
  waitingNotifications.add(notification);
  try {
    await new Promise<void>((done, reject) => {
      notification.once('show', () => done());
      notification.once('failed', (_, error) => reject(new Error(error)));
      notification.show();
    });
  } finally {
    waitingNotifications.delete(notification);
  }
}

async function storeAndRead(secret: string): Promise<string> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('macOS did not give access to the Keychain.');
  }
  const folder = await mkdtemp(join(app.getPath('userData'), 'self-test-'));
  try {
    const path = join(folder, 'value');
    const encrypted = await safeStorage.encryptStringAsync(secret);
    if (encrypted.includes(secret)) throw new Error('The value was saved without encryption.');
    await writeFile(path, encrypted);
    return (await safeStorage.decryptStringAsync(await readFile(path))).result;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
