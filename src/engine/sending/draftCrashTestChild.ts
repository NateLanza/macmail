/**
 * The process that `draftCrash.test.ts` kills: the engine as it is, with one account and a fast
 * clock. It says what it finds at the start, and then works on its one draft as it is told. The app
 * does not use this file, and nothing in the engine knows of it.
 */
import { flushCompileCache } from 'node:module';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Clock } from '../clock.ts';
import { type AccountSettings, MailEngine } from '../mailEngine.ts';
import { outgoingMail } from '../testing.ts';

export interface DraftChildSettings {
  cachePath: string;
  account: AccountSettings;
  /** The clock shows `start` at the real time `since`, and runs that many times faster. */
  clock: { start: number; since: number; speed: number };
}

export type DraftChildOrder =
  /** Saves again and again, with a number after the subject. */
  | { do: 'save'; subject: string }
  /** Saves once and closes the window. */
  | { do: 'write'; subject: string }
  /** Saves once and sends the draft. */
  | { do: 'send'; subject: string; dies: boolean };

export type DraftChildReport =
  | { type: 'found'; drafts: string[]; messages: string[] }
  | { type: 'saved'; subject: string }
  | { type: 'sent' };

// Node does this at the end of a process, which none of these reaches.
flushCompileCache();

const {
  cachePath,
  account,
  clock: times,
} = JSON.parse(process.argv[2] ?? '') as DraftChildSettings;
const { start, since, speed } = times;
const clock: Clock = {
  now: () => Math.round(start + (Date.now() - since) * speed),
  after(milliseconds, run) {
    const timer = setTimeout(run, milliseconds / speed);
    return { cancel: () => clearTimeout(timer) };
  },
};
/** Resolves when it is out of this process, so that it arrives even if the process is killed then. */
const report = (what: DraftChildReport) =>
  new Promise<void>((resolve) => process.send?.(what, () => resolve()));
const die = () => process.kill(process.pid, 'SIGKILL');
// If the test ends early, nobody is left to do it.
process.on('disconnect', die);

const engine = new MailEngine({ cachePath, clock, checkEvery: 600_000 });
const { outbox } = engine;
const { drafts } = outbox;

process.on('message', async (order: DraftChildOrder) => {
  const id = drafts.list()[0]?.id ?? drafts.make(account.id).id;
  drafts.open(id);
  const save = (subject: string) => {
    const { files: _, ...fields } = outgoingMail(account.id, { subject, text: `${subject}.` });
    drafts.save(id, fields);
    return report({ type: 'saved', subject });
  };
  if (order.do === 'save') {
    for (let count = 1; ; count++) {
      // At most one save is not reported, however busy the computer is.
      await save(`${order.subject} ${count}`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  void save(order.subject);
  if (order.do === 'write') return drafts.close(id);
  const sent = outbox.sendDraft(id);
  if (order.dies) return die();
  await sent;
  void report({ type: 'sent' });
});

const database = new DatabaseSync(join(dirname(cachePath), 'outbox.db'));
void report({
  type: 'found',
  drafts: drafts.list().map(({ subject }) => subject),
  messages: database
    .prepare('SELECT subject FROM messages')
    .all()
    .map(({ subject }) => String(subject)),
});
database.close();
engine.startAccount(account);
