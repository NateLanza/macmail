import { type ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { startGmailFake } from '../../fakes/gmail.ts';
import { allMail } from '../../fakes/gmailRules.ts';
import { startZohoFake } from '../../fakes/zoho.ts';
import { startTime, until } from '../testing.ts';
import type {
  DraftChildOrder,
  DraftChildReport,
  DraftChildSettings,
} from './draftCrashTestChild.ts';

/**
 * Kills the engine again and again while it works on a draft, and looks what the next one finds and
 * what the server has in the end. As in `crash.test.ts`, the engine has nothing in it for this
 * test, and the fake servers run here, so they outlive the child.
 */

setPriority(15);
// Most of the time is spent waiting: a copy comes at most every 2 minutes on the child's clock.
vi.setConfig({ maxConcurrency: 8 });

const place = existsSync('/dev/shm') ? '/dev/shm' : tmpdir();
const speed = 50;
const rounds = 10;
/** On the child's clock. */
const limit = 3 * 60_000;

type Found = Extract<DraftChildReport, { type: 'found' }>;

const moments = ['saving', 'copying', 'replacing', 'sending'] as const;

const kinds = {
  gmail: { start: startGmailFake, drafts: '[Gmail]/Drafts', trash: '[Gmail]/Trash' },
  zoho: { start: startZohoFake, drafts: 'Drafts', trash: 'Trash' },
};

async function run(kind: keyof typeof kinds, moment: (typeof moments)[number]): Promise<void> {
  const { start, drafts, trash } = kinds[kind];
  const directory = mkdtempSync(join(place, 'mail-draft-crash-'));
  let onServerChange = () => {};
  const fake = await start({ now: () => startTime, mail: [], onChanged: () => onServerChange() });
  const { host, port, user, password, smtp } = fake;
  const outgoing = { host, port: smtp.port, encryption: 'none' } as const;
  const settings: DraftChildSettings = {
    cachePath: join(directory, 'cache.db'),
    account: { id: 'crash', kind, host, port, user, password, encryption: 'none', outgoing },
    clock: { start: startTime, since: Date.now(), speed },
  };
  const listed = (path: string) => fake.control.listMessages(path, { raw: true });
  const subjects = (path: string) =>
    listed(path).map(({ raw }) => {
      const [, subject] = /^Subject: (.*)\r$/m.exec(String(raw)) ?? [];
      // All of it belongs to the same save.
      expect(String(raw)).toContain(`\r\n${subject}.`);
      return subject;
    });

  let saved = '';
  let found: Found | undefined;
  let onReport: (report: DraftChildReport) => void = () => {};
  const live = (): ChildProcess => {
    found = undefined;
    const file = join(import.meta.dirname, 'draftCrashTestChild.ts');
    const child = fork(file, [JSON.stringify(settings)], {
      execArgv: [],
      env: { ...process.env, NODE_COMPILE_CACHE: join(directory, 'compiled') },
    });
    child.on('message', (report: DraftChildReport) => {
      if (report.type === 'found') found = report;
      if (report.type === 'saved') saved = report.subject;
      onReport(report);
    });
    return child;
  };

  let child = live();
  try {
    await until(() => found !== undefined, 20_000);
    if (moment !== 'saving') {
      // So that there is an older copy.
      child.send({ do: 'write', subject: 'Round 0' } satisfies DraftChildOrder);
      await until(() => listed(drafts).length === 1, 20_000);
    }
    for (let round = 1; round <= rounds; round++) {
      const subject = `Round ${round}`;
      // What it did last can still be on its way, and all of it has arrived when the channel closes.
      const ended = Promise.all([once(child, 'exit'), once(child, 'disconnect')]);
      const kill = () => child.kill('SIGKILL');
      let fewest = Number.POSITIVE_INFINITY;
      let endRule = () => {};
      let order: DraftChildOrder = { do: 'write', subject };
      if (moment === 'saving') {
        order = { do: 'save', subject };
        let count = 0;
        onReport = () => {
          count += 1;
          // At another point of the next save each time.
          if (count === round * 5) setTimeout(kill, round % 4);
        };
      } else if (moment === 'copying') {
        // Every other time the server does not get it any more.
        const isLost = round % 2 === 1;
        const when = () => {
          kill();
          return isLost;
        };
        fake.script.add({ on: 'command', command: 'APPEND', when, drop: true });
        endRule = () => fake.script.clear();
      } else if (moment === 'replacing') {
        onServerChange = () => {
          const copies = listed(drafts);
          fewest = Math.min(fewest, copies.length);
          // When both are there, or when the older one is on its way out.
          const isHalfGone =
            copies.some(({ flags }) => flags.includes('\\Deleted')) || listed(trash).length > 0;
          if (round % 2 === 1 ? copies.length === 2 : isHalfGone) kill();
        };
      } else {
        order = { do: 'send', subject, dies: round % 4 === 0 };
        onReport = ({ type }) => {
          if (type === 'sent' && round % 4 === 1) kill();
        };
        smtp.onPoint = (point) => {
          if (round % 4 === 2 ? point === 'recipient' : round % 4 === 3 && point === 'end') kill();
        };
      }
      child.send(order);
      const [[code, signal]] = await ended;
      expect([code, signal]).toEqual([null, 'SIGKILL']);
      // The same for the sockets.
      await new Promise((resolve) => setTimeout(resolve, 20));
      onReport = () => {};
      onServerChange = () => {};
      smtp.onPoint = undefined;
      endRule();
      if (moment === 'replacing') expect(fewest).toBeGreaterThan(0);

      child = live();
      await until(() => found !== undefined, 20_000);
      const { drafts: foundDrafts, messages } = found as Found;
      const isMessage = messages.includes(subject);
      expect(foundDrafts.length + (isMessage ? 1 : 0), subject).toBe(1);
      const [last = subject] = foundDrafts;
      if (moment === 'saving') {
        // One more can have been written that the child could not report.
        const count = (text: string) => Number(text.replace(`${subject} `, ''));
        expect(count(last)).toBeGreaterThanOrEqual(count(saved));
        expect(count(last)).toBeLessThanOrEqual(count(saved) + 1);
      } else {
        expect(saved).toBe(subject);
        expect(last).toBe(subject);
      }
      if (moment === 'sending') expect(isMessage).toBe(round % 4 !== 0);
      else expect(messages).toEqual([]);

      const wanted = isMessage ? [] : [last];
      const taken = () =>
        smtp.taken.filter(({ source }) => String(source).includes(`${subject}.`)).length;
      await until(() => {
        const inAll = kind === 'gmail' ? subjects(allMail).length : 0;
        const sent = kind === 'gmail' ? subjects('[Gmail]/Sent Mail').length : 0;
        return (
          JSON.stringify(subjects(drafts)) === JSON.stringify(wanted) &&
          listed(trash).length === 0 &&
          taken() === (isMessage ? 1 : 0) &&
          (kind !== 'gmail' || inAll === wanted.length + sent)
        );
      }, limit / speed);
    }
  } finally {
    child.kill('SIGKILL');
    await fake.stop();
    rmSync(directory, { recursive: true, force: true });
  }
}

describe.concurrent.each(Object.keys(kinds) as (keyof typeof kinds)[])('on the %s fake', (kind) => {
  test.each(moments)(
    'nothing of a draft is lost when the engine is killed while %s',
    (moment) => run(kind, moment),
    90_000,
  );
});
