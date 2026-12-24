import type { DiskCheck } from '../shared/engineCalls.ts';
import type { CheckId, CheckResult } from '../shared/selfTest.ts';

/** Thrown by a check that could not give an answer, as opposed to one that found a fault. */
export class NotRun extends Error {}

/** What the checks need from the computer. Each rejects when its check fails. */
export interface SelfTestTools {
  platform: NodeJS.Platform;
  arch: string;
  systemVersion(): string;
  verifySignature(): Promise<void>;
  /** Resolves when macOS says the notification was shown. */
  showNotification(): Promise<void>;
  /** Encrypts a value with a key kept in the Keychain, saves it, and returns what it reads back. */
  storeAndRead(secret: string): Promise<string>;
  checkDisk(): Promise<DiskCheck>;
}

/** How long each check may take. Notifications wait for a person to answer macOS's question. */
export interface SelfTestLimits {
  notificationMs: number;
  otherMs: number;
}

export async function runCheck(
  id: CheckId,
  tools: SelfTestTools,
  limits: SelfTestLimits,
): Promise<CheckResult> {
  try {
    const limit = id === 'notification' ? limits.notificationMs : limits.otherMs;
    return { id, status: 'pass', detail: await withLimit(perform(id, tools), limit, id) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { id, status: error instanceof NotRun ? 'not-run' : 'fail', detail };
  }
}

async function perform(id: CheckId, tools: SelfTestTools): Promise<string> {
  if (tools.platform !== 'darwin') throw new NotRun('This check needs a Mac.');
  switch (id) {
    case 'system': {
      if (tools.arch !== 'arm64') throw new Error(`This Mac is ${tools.arch}, not Apple Silicon.`);
      return `macOS ${tools.systemVersion()} on Apple Silicon.`;
    }
    case 'signature':
      await tools.verifySignature();
      return 'macOS accepts the signature.';
    case 'notification':
      await tools.showNotification();
      return 'macOS accepted a test notification. You should have seen it.';
    case 'keychain': {
      const secret = crypto.randomUUID();
      if ((await tools.storeAndRead(secret)) !== secret) {
        throw new Error('The value read back was not the value saved.');
      }
      return 'A test value was encrypted with a Keychain key, saved, and read back.';
    }
    case 'disk': {
      const { fullFlush, millisecondsPerWrite } = await tools.checkDisk();
      if (!fullFlush) throw new Error('SQLite did not turn on full flushing.');
      return `Full flushing is on. A saved row took ${millisecondsPerWrite.toFixed(1)} ms.`;
    }
  }
}

async function withLimit<T>(work: Promise<T>, limitMs: number, id: CheckId): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const seconds = Math.round(limitMs / 1000);
      reject(
        new NotRun(
          id === 'notification'
            ? `macOS did not confirm a notification within ${seconds} seconds. Allow notifications for MacMail, then run the checks again.`
            : `No answer within ${seconds} seconds.`,
        ),
      );
    }, limitMs);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}
