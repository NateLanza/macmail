import { type ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { startGmailFake } from '../../fakes/gmail.ts';
import type { FakeServer } from '../../fakes/server.ts';
import type { SmtpPoint } from '../../fakes/smtp.ts';
import { startZohoFake } from '../../fakes/zoho.ts';
import { startTime } from '../testing.ts';
import type { ChildAnswer, ChildOrder, ChildReport } from './crashTestChild.ts';
import { openOutbox } from './schema.ts';
import { OutboxStore } from './store.ts';

/**
 * Kills the engine again and again and counts what the server got. The engine has nothing in it
 * for this test: the child is killed from outside, at the moment when the fake server is asked for
 * something or when the child has reported something. Only for the first point it kills itself,
 * right after it has called `send`. The fake servers run here, so they outlive the child.
 */
type Moment = {
  name: string;
  /** The server kills when it gets there. */
  at?: SmtpPoint;
  /** Otherwise the child is killed once it has reported this. */
  on?: 'returned' | 'accepted';
};

const moments: Moment[] = [
  { name: 'before the message is saved' },
  { name: 'during the undo delay', on: 'returned' },
  { name: 'before the body', at: 'recipient' },
  { name: 'in the middle of the body', at: 'body' },
  { name: 'after the body', at: 'end' },
  { name: "after the server's yes was saved", on: 'accepted' },
];

// Tests that run at the same time have to be done within some seconds, and this one does not. The
// processes it starts inherit the priority. More of them at once would not be faster.
setPriority(15);
vi.setConfig({ maxConcurrency: 2 });

/**
 * What a killed process has written stays in the system's memory, so the drive has no part in this.
 * Where there is a folder in memory, it is used, because other tests wait for the drive.
 */
const place = existsSync('/dev/shm') ? '/dev/shm' : tmpdir();

const speed = 100;

/** What the history says about an attempt that a crash has ended. */
const stopped = 'MacMail stopped before it was done.';

interface Result {
  fake: FakeServer;
  /** The subjects whose `send` had returned. */
  returned: Set<string>;
  asked: string[];
  store: OutboxStore;
}

async function run(moment: Moment, rounds: number, fake: FakeServer): Promise<Result> {
  const directory = mkdtempSync(join(place, 'mail-crash-'));
  const { host, port, user, password, smtp } = fake;
  const outgoing = { host, port: smtp.port, encryption: 'none' } as const;
  const kind = fake.user.includes('gmail') ? 'gmail' : 'zoho';
  const order: ChildOrder = {
    cachePath: join(directory, 'cache.db'),
    account: { id: 'crash', kind, host, port, user, password, encryption: 'none', outgoing },
    clock: { start: startTime, since: Date.now(), speed },
  };
  const returned = new Set<string>();
  const asked: string[] = [];
  const addressOf = (number: number) => `round-${number}@example.com`;
  let round = 0;

  /** Starts the engine and resolves when it is gone. */
  const live = async (
    changes: Partial<ChildOrder>,
    onReport: (report: ChildReport, child: ChildProcess) => void,
  ) => {
    const file = join(import.meta.dirname, 'crashTestChild.ts');
    const child = fork(file, [JSON.stringify({ ...order, ...changes })], {
      execArgv: [],
      // Starting it again takes half as long with what Node remembers from the last time.
      env: { ...process.env, NODE_COMPILE_CACHE: join(directory, 'compiled') },
    });
    const subject = changes.send?.subject;
    child.on('message', (report: ChildReport) => {
      if (report.type === 'returned' && subject) returned.add(subject);
      if (report.type === 'state' && report.needsAnswer) {
        asked.push(report.subject);
        const isThere = smtp.taken.some((mail) => mail.source.includes(report.subject));
        const answer = isThere ? 'mark-as-sent' : 'send-again';
        child.send({ subject: report.subject, answer } satisfies ChildAnswer);
      }
      onReport(report, child);
    });
    // Kills when the server gets there with the message of this round, and not with an older one.
    smtp.onPoint = (point, recipients) => {
      if (point === moment.at && round > 0 && recipients.includes(addressOf(round))) {
        child.kill('SIGKILL');
      }
    };
    const [code, signal] = await once(child, 'exit');
    if (signal !== 'SIGKILL') throw new Error(`The child ended by itself: ${code}`);
  };

  // The account learns whether its server files copies.
  const known = { subject: 'Round 0;', to: addressOf(0), bytes: 0, delay: 0 };
  await live({ send: known }, (report, child) => {
    if (report.type === 'state' && report.state === 'confirmed') child.kill('SIGKILL');
  });
  for (round = 1; round <= rounds; round++) {
    const to = addressOf(round);
    // The server takes only every other message at the first time.
    const accepts = round % 2 === 0;
    if (moment.at === 'end') smtp.failAlways({ at: 'end', of: to, does: 'drop', accepts });
    const send = {
      subject: `Round ${round};`,
      to,
      // More than the system takes in while the server does not read.
      bytes: moment.at === 'body' ? 5_000_000 : 0,
      // Long enough for the word that `send` has returned to come before anything else.
      delay: moment.on === 'returned' ? 10_000 : 2_000,
    };
    // Half of them die long before, and the others closer and closer to the moment of saving.
    const dieAfter =
      moment.at || moment.on
        ? {}
        : { dieAfter: round <= rounds / 2 ? 0 : 5 * (round - rounds / 2) };
    await live({ send, ...dieAfter }, (report, child) => {
      const isThere =
        moment.on === 'returned'
          ? report.type === 'returned'
          : report.type === 'state' &&
            report.subject === send.subject &&
            (report.state === 'accepted' || report.state === 'confirmed');
      if (moment.on && isThere) child.kill('SIGKILL');
    });
  }
  smtp.failAlways();
  round = 0;
  await live({}, (report, child) => {
    if (report.type === 'settled') child.kill('SIGKILL');
  });
  const store = new OutboxStore(openOutbox(join(directory, 'outbox.db'), startTime));
  rmSync(directory, { recursive: true });
  return { fake, returned, asked, store };
}

/** Whether each message is where it should be, and how often. */
function check({ fake, returned, store }: Result, rounds: number) {
  const copies = fake.user.includes('gmail') ? '[Gmail]/Sent Mail' : 'Sent';
  const sent = fake.control.listMessages(copies, { raw: true }).map(({ raw }) => String(raw));
  const taken = fake.smtp.taken.map(({ source }) => String(source));
  const saved = store.list(['confirmed']);
  // Nothing is left in between.
  const others = ['waiting', 'sending', 'retrying', 'accepted', 'unclear', 'needs-attention'];
  expect(store.list(others as Parameters<typeof store.list>[0])).toEqual([]);
  for (let round = 0; round <= rounds; round++) {
    const subject = `Round ${round};`;
    const count = (sources: string[]) => sources.filter((text) => text.includes(subject)).length;
    const isSaved = saved.some((message) => message.subject === subject);
    if (returned.has(subject)) expect(isSaved, subject).toBe(true);
    expect(count(taken), subject).toBe(isSaved ? 1 : 0);
    expect(count(sent), subject).toBe(isSaved ? 1 : 0);
  }
  return saved.map(({ id }) => store.history(id)?.attempts ?? []);
}

const now = () => startTime;

test.concurrent.each(moments)(
  'an account that files copies, killed $name',
  async (moment) => {
    const rounds = 20;
    const fake = await startGmailFake({ now, mail: [] });
    try {
      const result = await run(moment, rounds, fake);
      const attempts = check(result, rounds);
      expect(result.asked).toEqual([]);
      const killed = attempts.slice(1).map((tried) => tried.find(({ words }) => words === stopped));
      const reached = new Set(killed.map((one) => one?.reached));
      // That it was killed where the name says, and not somewhere else.
      if (moment.at === 'recipient') expect(reached).toEqual(new Set(['addressing']));
      if (moment.at === 'body') expect(reached).toEqual(new Set(['body']));
      if (moment.at === 'end') expect(reached).toEqual(new Set(['handed-over']));
      // The end of a message was sent a second time only where the first one got lost.
      const ends = attempts.map(
        (tried) => tried.filter((one) => ['handed-over', 'answered'].includes(one.reached)).length,
      );
      const isLost = (index: number) => moment.at === 'end' && index % 2 === 1;
      expect(ends).toEqual(ends.map((_, index) => (isLost(index) ? 2 : 1)));
      if (moment.at || moment.on) expect(result.returned.size).toBe(rounds + 1);
      result.store.close();
    } finally {
      await fake.stop();
    }
  },
  90_000,
);

test.concurrent.each(moments)(
  'an account that files none, killed $name',
  async (moment) => {
    const rounds = 4;
    const fake = await startZohoFake({ now, mail: [], filesCopies: false });
    try {
      const result = await run(moment, rounds, fake);
      check(result, rounds);
      // Only then nobody can know, and both answers of the user work.
      const all = Array.from({ length: rounds }, (_, index) => `Round ${index + 1};`);
      expect(new Set(result.asked)).toEqual(new Set(moment.at === 'end' ? all : []));
      result.store.close();
    } finally {
      await fake.stop();
    }
  },
  90_000,
);
