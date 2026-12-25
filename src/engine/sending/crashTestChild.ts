/**
 * The process that `crash.test.ts` kills: the engine as it is, with one account and a fast clock.
 * It sends one message if it is told to, and reports what the test has to know. The app does not
 * use this file, and nothing in the engine knows of it.
 */
import { flushCompileCache } from 'node:module';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { OutboxMessage } from '../../shared/outbox.ts';
import type { Clock } from '../clock.ts';
import { type AccountSettings, MailEngine } from '../mailEngine.ts';
import { outgoingMail } from '../testing.ts';

export interface ChildOrder {
  cachePath: string;
  account: AccountSettings;
  /** The clock shows `start` at the real time `since`, and runs that many times faster. */
  clock: { start: number; since: number; speed: number };
  send?: { subject: string; to: string; bytes: number; delay: number };
  /** Kills itself that many milliseconds after it has called `send`, or at once for 0. */
  dieAfter?: number;
}

export type ChildReport =
  | { type: 'returned' }
  | { type: 'state'; subject: string; state: string; needsAnswer: boolean }
  /** Nothing is left to do. */
  | { type: 'settled' };

export type ChildAnswer = { subject: string; answer: 'send-again' | 'mark-as-sent' };

// Node does this at the end of a process, which none of these reaches.
flushCompileCache();

const order = JSON.parse(process.argv[2] ?? '') as ChildOrder;
const { start, since, speed } = order.clock;
const clock: Clock = {
  now: () => Math.round(start + (Date.now() - since) * speed),
  after(milliseconds, run) {
    const timer = setTimeout(run, milliseconds / speed);
    return { cancel: () => clearTimeout(timer) };
  },
};
const report = (what: ChildReport) => process.send?.(what);
const die = () => process.kill(process.pid, 'SIGKILL');

const engine = new MailEngine({ cachePath: order.cachePath, clock, checkEvery: 600_000 });
const { outbox } = engine;
const reportState = ({ subject, state, needsAnswer }: OutboxMessage) =>
  report({ type: 'state', subject, state, needsAnswer });
outbox.on('changed', ({ message }) => {
  if (message) reportState(message);
});
process.on('message', ({ subject, answer }: ChildAnswer) => {
  const message = outbox.list().find((one) => one.subject === subject);
  if (!message) return;
  if (answer === 'send-again') outbox.sendAgain(message.id);
  else outbox.markAsSent(message.id);
});
// If the test ends early, nobody is left to do it.
process.on('disconnect', die);
for (const message of outbox.list()) reportState(message);
engine.startAccount(order.account);

if (order.send) {
  const { subject, to, bytes, delay } = order.send;
  const content = new Uint8Array(bytes);
  const files = bytes > 0 ? [{ name: 'file', type: '', content, contentId: null }] : [];
  const mail = outgoingMail('crash', { subject, files, to: [{ name: '', address: to }] });
  const sent = outbox.send(mail, clock.now() + delay);
  sent.then(() => report({ type: 'returned' }));
  if (order.dieAfter === 0) die();
  else if (order.dieAfter) setTimeout(die, order.dieAfter);
} else {
  // The outbox does not list a message that only waits for its copy in Sent.
  const database = new DatabaseSync(join(dirname(order.cachePath), 'outbox.db'));
  const left = database.prepare("SELECT 1 FROM messages WHERE state <> 'confirmed' LIMIT 1");
  setInterval(() => {
    if (!left.get()) report({ type: 'settled' });
  }, 50);
}
