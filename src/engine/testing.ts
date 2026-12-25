/** Helpers for the engine's tests. The app does not use them. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ImapFlow } from 'imapflow';
import { writeMessage } from '../fakes/mime.ts';
import type { FakeMessage, FakeServer } from '../fakes/server.ts';
import type { AccountStatus } from '../shared/mail.ts';
import type { OutgoingMessage } from '../shared/outbox.ts';
import { TestClock } from './clock.ts';
import { type AccountSettings, MailEngine } from './mailEngine.ts';

export const day = 24 * 60 * 60_000;
export const startTime = Date.UTC(2026, 0, 15, 12);

/** Waits in real time, for what goes over a socket. */
export async function until(isTrue: () => boolean, milliseconds = 5000): Promise<void> {
  const end = Date.now() + milliseconds;
  while (!isTrue()) {
    if (Date.now() > end) throw new Error(`Still not so after ${milliseconds} ms: ${isTrue}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Long enough for anything that is going to happen over a local socket to have happened. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

type EngineChanges = Partial<ConstructorParameters<typeof MailEngine>[0]>;

export class Bench {
  readonly clock = new TestClock(startTime);
  readonly directory = mkdtempSync(join(tmpdir(), 'mail-engine-'));
  readonly cachePath = join(this.directory, 'cache.db');
  engine = this.open();
  statuses: AccountStatus[] = [];
  changed: string[] = [];
  readonly #fakes: FakeServer[] = [];

  open(options: EngineChanges = {}): MailEngine {
    const engine = new MailEngine({ cachePath: this.cachePath, clock: this.clock, ...options });
    engine.on('status', ({ status }) => this.statuses.push(status));
    engine.on('changed', ({ folders }) => this.changed.push(...folders));
    return engine;
  }

  async restart(options: EngineChanges = {}): Promise<void> {
    await this.engine.stop();
    this.statuses = [];
    this.changed = [];
    this.engine = this.open(options);
  }

  async fake<F extends FakeServer>(starting: Promise<F>): Promise<F> {
    const fake = await starting;
    this.#fakes.push(fake);
    return fake;
  }

  start(kind: AccountSettings['kind'], fake: FakeServer, changes: Partial<AccountSettings> = {}) {
    const { host, port, user, password, smtp } = fake;
    this.engine.startAccount({
      id: kind,
      kind,
      host,
      port,
      encryption: 'none',
      user,
      password,
      outgoing: { host, port: smtp.port, encryption: 'none' },
      ...changes,
    });
  }

  state(id: string): string | undefined {
    return this.engine.status(id)?.state;
  }

  async upToDate(id: string): Promise<void> {
    await until(() => this.state(id) === 'up-to-date', 20_000);
  }

  /** Lets the time between two checks pass and waits for the check to end. */
  async nextCheck(id: string): Promise<void> {
    await this.upToDate(id);
    const { length } = this.statuses;
    this.clock.advance(30_000);
    await until(() => this.statuses.slice(length).some(({ state }) => state === 'checking'));
    await this.upToDate(id);
  }

  /** The subjects in a folder of the cache, newest first. */
  subjects(id: string, path: string): string[] {
    return this.engine.page(id, path, 0, 100_000).messages.map(({ subject }) => subject);
  }

  async close(): Promise<void> {
    await this.engine.stop();
    await Promise.all(this.#fakes.map((fake) => fake.stop()));
    rmSync(this.directory, { recursive: true });
  }
}

/** Another mail program on the same account. */
export async function otherClient(
  fake: Pick<FakeServer, 'host' | 'port' | 'user' | 'password'>,
): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: fake.host,
    port: fake.port,
    secure: false,
    auth: { user: fake.user, pass: fake.password },
    logger: false,
  });
  await client.connect();
  return client;
}

/** Runs commands in one folder as another mail program. */
export async function elsewhere(
  fake: FakeServer,
  path: string,
  work: (client: ImapFlow) => Promise<unknown>,
): Promise<void> {
  const client = await otherClient(fake);
  await client.mailboxOpen(path);
  await work(client);
  await client.logout();
}

export function rawMail(subject: string, text = 'Hello.'): string {
  return writeMessage({
    id: `<${subject.replaceAll(' ', '-')}@example.com>`,
    date: startTime,
    from: { name: 'Robin Example', address: 'robin@example.com' },
    to: [{ name: 'Kim Example', address: 'kim@example.com' }],
    subject,
    text,
  });
}

/** Read messages called `Mail 1` (the oldest), `Mail 2` and so on, one minute apart. */
export function manyMails(count: number, folder = 'INBOX', newest = startTime): FakeMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    folders: [folder],
    raw: rawMail(`Mail ${index + 1}`),
    date: newest - (count - index) * 60_000,
    flags: ['\\Seen'],
  }));
}

/** A message as a writing window would hand it in. */
export function outgoingMail(
  account: string,
  changes: Partial<OutgoingMessage> = {},
): OutgoingMessage {
  return {
    account,
    from: { name: 'Alex Marlow', address: 'alex@example.com' },
    to: [{ name: 'Kim Example', address: 'kim@example.com' }],
    cc: [],
    bcc: [],
    subject: 'Plans',
    html: null,
    text: 'Hello.',
    inReplyTo: null,
    references: [],
    files: [],
    ...changes,
  };
}

/** The commands the server was given, in order. */
export const commands = (fake: FakeServer): string[] =>
  fake.control.journal().map((entry) => (entry.type === 'imap' ? entry.command : entry.type));
