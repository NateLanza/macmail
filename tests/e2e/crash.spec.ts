/**
 * The whole app is killed while a message is on its way from a window for writing to the server.
 * Whatever the moment, the message is not lost and does not arrive twice.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { startGmailFake } from '../../src/fakes/gmail.ts';
import type { FakeServer } from '../../src/fakes/server.ts';
import type { SmtpFault } from '../../src/fakes/smtp.ts';
import { startZohoFake } from '../../src/fakes/zoho.ts';
import { defaultPasting } from '../../src/shared/pasting.ts';
import type { NewAccount } from '../../src/shared/settings.ts';
import { addOwnAccount, chooseMenuItem, engine, launchApp } from './app.ts';
import { address, close, field, ready, text } from './writing.ts';

const points = {
  'before the write to the outbox': { undoSending: 0 },
  // At no exact point, but a little later each time, from before it until after it.
  'around the write to the outbox': { undoSending: 0 },
  'during the time to undo': { undoSending: 5 },
  'before the body': { undoSending: 0, holdsAt: 'recipient' },
  'after the body': { undoSending: 0, holdsAt: 'end' },
  'after the yes of the server': { undoSending: 0 },
} as const satisfies Record<string, { undoSending: number; holdsAt?: SmtpFault['at'] }>;
type Point = keyof typeof points;

/** For each point, half of them on each account. */
const rounds = 20;

interface Round {
  subject: string;
  /** Whether the server files a copy of what it is given, and so can say what it has. */
  isFiled: boolean;
  server: FakeServer;
  /** Before the kill. From then on the app has promised to send the message. */
  hasClosed: boolean;
  /** The server had something of the body, so nobody but the server can know whether it took it. */
  hasBody: boolean;
}

const settings = (undoSending: number) => {
  const settings = { showsDemo: false, undoSending, pasting: defaultPasting };
  return JSON.stringify({ version: 1, settings, accounts: [] });
};

const addressFor = (subject: string) => `${subject.replace(' ', '-')}@example.com`;

/** Kills everything at once, the engine first, because it could still do something. */
async function killAll(app: ElectronApplication, processes: readonly number[]): Promise<void> {
  const ended = new Promise((resolve) => app.process().once('exit', resolve));
  for (const id of processes) {
    try {
      process.kill(id, 'SIGKILL');
    } catch {
      // It ended with the one before.
    }
  }
  await ended;
}

const processesOf = (app: ElectronApplication) =>
  app.evaluate(({ app }) =>
    app
      .getAppMetrics()
      .toSorted((a, b) => Number(b.name === 'MacMail engine') - Number(a.name === 'MacMail engine'))
      .map(({ pid }) => pid),
  );

/** Goes through all rounds for one point, with an app and servers of its own. */
async function killAt(point: Point): Promise<void> {
  const { undoSending, holdsAt }: { undoSending: number; holdsAt?: SmtpFault['at'] } =
    points[point];
  const userData = mkdtempSync(join(tmpdir(), 'macmail-crash-'));
  writeFileSync(join(userData, 'settings.json'), settings(undoSending));
  const filing = await startGmailFake({ now: Date.now, mail: [] });
  const other = await startZohoFake({ now: Date.now, mail: [], filesCopies: false });
  let app = await launchApp(userData);
  try {
    let window = await app.firstWindow();
    const add = ({ host, port, user, password, smtp }: FakeServer, kind: NewAccount['kind']) => {
      const at = (port: number) => ({ host, port, encryption: 'none' as const });
      const servers = { incoming: at(port), outgoing: at(smtp.port) };
      const account = { kind, address: user, name: kind, senderName: 'Alex Marlow', ...servers };
      return addOwnAccount(app, window, account, password);
    };
    const accounts = new Map([
      [filing, await add(filing, 'gmail')],
      [other, await add(other, 'zoho')],
    ]);
    const idOf = (server: FakeServer) => accounts.get(server) ?? '';

    const outbox = () => window.evaluate(() => macmail.outbox());
    const inOutbox = async (subject: string) =>
      (await outbox()).messages.find((one) => one.subject === subject);
    const inDrafts = async (subject: string) =>
      (await window.evaluate(() => macmail.drafts())).filter((one) => one.subject === subject)
        .length;

    async function write(server: FakeServer, subject: string): Promise<Page> {
      const opened = app.waitForEvent('window');
      await window.evaluate((id) => macmail.newMessage(id), idOf(server));
      const page = await ready(await opened);
      await address(page, subject, addressFor(subject));
      await text(page).click();
      await page.keyboard.type(`What stands in ${subject}`);
      return page;
    }
    const pressSend = (page: Page) =>
      page.getByRole('button', { name: 'Send', exact: true }).click({ noWaitAfter: true });

    // The app learns from the first message whether the server files copies.
    const first = await write(filing, 'First');
    const isGone = first.waitForEvent('close');
    await pressSend(first);
    await isGone;
    await expect
      .poll(async () => (await inOutbox('First'))?.state, { timeout: 30_000 })
      .toBe('confirmed');

    const all: Round[] = [];
    for (let index = 0; index < rounds; index += 1) {
      const server = index % 2 === 0 ? filing : other;
      // Every other time on each account.
      const isOther = index % 4 > 1;
      const subject = `Round ${index}`;
      const round: Round = {
        subject,
        isFiled: server === filing,
        server,
        hasClosed: false,
        hasBody: false,
      };
      all.push(round);
      const page = await write(server, subject);
      const processes = await processesOf(app);
      let isKilled = false;
      const closed = new Promise<void>((resolve) => {
        page.on('close', () => {
          if (!isKilled) round.hasClosed = true;
          resolve();
        });
      });

      const to = addressFor(subject);
      const isHeld = Promise.withResolvers<void>();
      server.smtp.onPoint = (at, recipients) => {
        if (!recipients.includes(to)) return;
        if (at === 'body') round.hasBody = true;
        if (at === holdsAt) isHeld.resolve();
      };
      if (point.endsWith('the write to the outbox')) {
        // The window has asked for it. The engine never hears of that, or just before the end.
        const isPassedOn = point.startsWith('around');
        const asked = app.evaluate(
          (_, isPassedOn) =>
            new Promise<void>((resolve) => {
              const { testEngine } = globalThis;
              const request = testEngine.request.bind(testEngine);
              testEngine.request = ((method, params) => {
                if (method !== 'sendDraft') return request(method, params);
                resolve();
                return isPassedOn ? request(method, params) : new Promise(() => {});
              }) as typeof request;
            }),
          isPassedOn,
        );
        await pressSend(page);
        await asked;
        if (isPassedOn) await new Promise((resolve) => setTimeout(resolve, index * 2));
      } else {
        if (holdsAt) {
          // Every other time the server has the message although it does not say so.
          const accepts = isOther && holdsAt === 'end' ? { accepts: true } : {};
          server.smtp.failAlways({ at: holdsAt, of: to, does: 'wait', ...accepts });
        }
        await pressSend(page);
        await closed;
        if (holdsAt) await isHeld.promise;
        if (point === 'after the yes of the server') {
          const state = async () => (await inOutbox(subject))?.state;
          await expect
            .poll(state, { intervals: [20], timeout: 30_000 })
            .toMatch(/^(accepted|confirmed)$/);
        }
      }
      isKilled = true;
      await killAll(app, processes);
      server.smtp.failAlways();
      server.smtp.onPoint = undefined;

      app = await launchApp(userData);
      window = await app.firstWindow();
      // The draft or the message is there at once, and never both.
      const [drafts, message] = [await inDrafts(subject), await inOutbox(subject)];
      expect([point, subject, drafts + (message ? 1 : 0)]).toEqual([point, subject, 1]);
      if (round.hasClosed) expect([point, subject, drafts]).toEqual([point, subject, 0]);
      if (drafts === 1) {
        // It is back in its window, with all that was in it.
        const isBack = (one: Page) => one.url().includes('/writing.html');
        await expect.poll(() => app.windows().filter(isBack).length).toBe(1);
        const [again] = app.windows().filter(isBack);
        if (!again) throw new Error('The window is gone again');
        await ready(again);
        await expect(field(again, 'Subject')).toHaveValue(subject);
        await expect(text(again)).toHaveText(`What stands in ${subject}`);
        const isClosed = again.waitForEvent('close');
        await close(app, again);
        await isClosed;
      }
    }

    // Everything comes to its end, in little time and not in minutes.
    const open = async () =>
      (await outbox()).messages
        .filter(({ state, needsAnswer }) => state !== 'confirmed' && !needsAnswer)
        .map(({ subject, state }) => `${subject}: ${state}`);
    await expect
      .poll(
        async () => {
          await engine(app, 'testSkip', { milliseconds: 20_000 });
          return open();
        },
        { timeout: 90_000, intervals: [250] },
      )
      .toEqual([]);

    const asked: string[] = [];
    for (const { subject, isFiled, server, hasClosed, hasBody } of all) {
      const taken = server.smtp.taken.filter(({ source }) =>
        String(source).includes(`Subject: ${subject}\r\n`),
      );
      for (const { source } of taken) expect(String(source)).toContain(`What stands in ${subject}`);
      const message = await inOutbox(subject);
      const drafts = await inDrafts(subject);
      const found = { point, subject, taken: taken.length, drafts };
      if (message?.needsAnswer) {
        // Only here can nobody know, and then it is for the user to say.
        expect({ ...found, isFiled, hasBody }).toMatchObject({ isFiled: false, hasBody: true });
        expect([0, 1]).toContain(taken.length);
        expect(drafts).toBe(0);
        asked.push(subject);
      } else if (hasClosed) expect(found).toEqual({ point, subject, taken: 1, drafts: 0 });
      else expect(found).toMatchObject({ taken: 1 - drafts });
    }
    await chooseMenuItem(app, 'Go to Outbox');
    const questions = window
      .getByRole('listbox', { name: 'Outbox' })
      .getByRole('option')
      .filter({ hasText: 'did it arrive' });
    await expect(questions).toHaveCount(asked.length);
    for (const subject of asked) {
      await expect(questions.filter({ hasText: new RegExp(`${subject}(?!\\d)`) })).toBeVisible();
    }
    const kept = await Promise.all(all.map(({ subject }) => inDrafts(subject)));
    console.log(
      `${point}: ${rounds} kills, ${all.filter((one) => one.hasClosed).length} windows had closed, ` +
        `${kept.filter(Boolean).length} drafts came back, ${asked.length} questions`,
    );
  } finally {
    await killAll(app, await processesOf(app).catch(() => []));
    await Promise.all([filing.stop(), other.stop()]);
    rmSync(userData, { recursive: true, force: true });
  }
}

test('a message is neither lost nor doubled, wherever the whole app is killed', async () => {
  test.setTimeout(900_000);
  // Side by side, because a hundred starts one after the other take too long.
  const results = await Promise.allSettled((Object.keys(points) as Point[]).map(killAt));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
});
