import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { validateStorage } from 'imapkit';
import { startGmailFake } from '../fakes/gmail.ts';
import { type PictureServer, startPictureFake } from '../fakes/pictures.ts';
import type { FakeOptions, FakeServer, FakeState } from '../fakes/server.ts';
import { PostOffice, type SmtpFault } from '../fakes/smtp.ts';
import { startZohoFake } from '../fakes/zoho.ts';
import type { Account } from '../shared/mail.ts';
import { type DemoServerMode, demoServerModes } from '../shared/outbox.ts';
import { type Clock, realClock } from './clock.ts';
import { MailEngine } from './mailEngine.ts';

/** Whom the invented mail is written to. */
const person = 'Alex Marlow';

const accounts = [
  { id: 'demo-gmail', kind: 'gmail', name: 'Gmail demo', startFake: startGmailFake },
  { id: 'demo-zoho', kind: 'zoho', name: 'Zoho demo', startFake: startZohoFake },
] as const;

type DemoAccount = (typeof accounts)[number];

/** What goes wrong on every connection for sending. */
const faults: Record<DemoServerMode, SmtpFault[]> = {
  working: [],
  offline: [],
  refuse: [{ at: 'recipient', does: '550 5.7.1 This demo server refuses every message' }],
  'no-answer': [{ at: 'greeting', does: 'silence' }],
  // The case in which a message can get lost or come twice: it is there, and nobody says so.
  drop: [{ at: 'end', does: 'drop', accepts: true }],
};

interface Options {
  /** Everything of the demo is in it, and nothing else. */
  directory: string;
  clock?: Clock;
  /** Throws away what is there and starts with the invented mail. */
  isNew?: boolean;
  /** Only tests start with the servers off. */
  areServersOn?: boolean;
  /** Called with the engine before its first event. */
  onEngine?: (engine: MailEngine) => void;
}

/**
 * Two accounts with invented mail, on fake servers in this process. What the servers hold is saved
 * at every change, so they are the same after a restart or a crash.
 */
export class Demo {
  readonly engine: MailEngine;
  readonly #options: Options;
  readonly #servers: Map<string, FakeServer>;
  /** The state of each server that is off. */
  readonly #off = new Map<string, FakeState>();
  readonly #post = new PostOffice();
  /** Undefined while it is off. */
  #pictures: PictureServer | undefined;
  #mode: DemoServerMode;
  #lastChange: Promise<void> = Promise.resolve();

  private constructor(options: Options, engine: MailEngine, servers: Map<string, FakeServer>) {
    this.#options = options;
    this.engine = engine;
    this.#servers = servers;
    this.#mode = readMode(modePath(options.directory));
  }

  /** What its servers do now. It holds until it is changed or the demo is reset. */
  get mode(): DemoServerMode {
    return this.#mode;
  }

  static async start(options: Options): Promise<Demo> {
    const { directory, clock = realClock, isNew = false } = options;
    const { areServersOn = true, onEngine } = options;
    let states = accounts.map(({ id }) => readState(statePath(directory, id)));
    if (isNew || states.some((state) => !state)) {
      // The first start, or a damaged file. What was downloaded fits only the mail it came from.
      rmSync(directory, { recursive: true, force: true });
      states = [];
    }
    mkdirSync(directory, { recursive: true });

    const servers = new Map<string, FakeServer>();
    const engine = new MailEngine({
      ...{ cachePath: join(directory, 'cache.db'), clock, allowsPicturesFromHere: true },
    });
    const demo = new Demo(options, engine, servers);
    try {
      await demo.#startPictures();
      for (const [index, account] of accounts.entries()) {
        const state = states[index];
        await demo.#startServer(account, state ? { state } : {});
        if (!areServersOn || demo.mode === 'offline') await demo.#stopServer(account.id);
      }
      if (demo.mode === 'offline') await demo.#stopPictures();
      onEngine?.(engine);
      for (const { id, kind } of accounts) {
        const { host, port, user, password, smtp } = demo.#server(id);
        const encryption = 'none';
        const outgoing = { host, port: smtp.port, encryption } as const;
        const addresses = [{ name: person, address: user }];
        const signIn = { host, port, user, password, encryption } as const;
        engine.startAccount({ id, kind, ...signIn, outgoing, addresses });
      }
      return demo;
    } catch (error) {
      await demo.stop();
      throw error;
    }
  }

  accounts(): Account[] {
    return accounts.map(({ id, name }) => ({
      id,
      name,
      address: this.#server(id).user,
      status: this.engine.status(id) ?? { state: 'connecting' },
    }));
  }

  /** The accounts first, so that a change on its way still finds its server. */
  async stop(): Promise<void> {
    await this.#lastChange;
    await this.engine.stop();
    await this.#stopPictures();
    for (const { id } of accounts) {
      if (this.#servers.has(id) && !this.#off.has(id)) await this.#stopServer(id);
    }
  }

  setMode(mode: DemoServerMode): Promise<void> {
    // One after the other, because a server cannot stop and start at a time.
    const done = this.#lastChange.then(() => this.#setMode(mode));
    this.#lastChange = done.catch(() => {});
    return done;
  }

  async #setMode(mode: DemoServerMode): Promise<void> {
    this.#mode = mode;
    saveWhole(modePath(this.#options.directory), mode);
    for (const { id } of accounts) {
      const server = await this.switchServer(id, mode !== 'offline');
      server.smtp.failAlways(...faults[mode]);
    }
    await (mode === 'offline' ? this.#stopPictures() : this.#startPictures());
    // Otherwise it would show only when the next try is due.
    this.engine.networkReturned();
  }

  /** For tests: a server that is off refuses connections and keeps its mail. */
  async switchServer(id: string, isOn: boolean): Promise<FakeServer> {
    const account = accounts.find((one) => one.id === id);
    if (!account) throw new Error('There is no such account');
    const state = this.#off.get(id);
    if (isOn && state) {
      const { port, smtp } = this.#server(id);
      await this.#startServer(account, { state, port, smtpPort: smtp.port });
      this.#off.delete(id);
    } else if (!isOn && !state) {
      await this.#stopServer(id);
    }
    return this.#server(id);
  }

  /** On the same port each time, because the demo's mail names it. */
  async #startPictures(): Promise<void> {
    if (this.#pictures) return;
    const path = join(this.#options.directory, 'pictures.txt');
    try {
      this.#pictures = await startPictureFake(readPort(path));
      saveWhole(path, String(this.#pictures.port));
    } catch {
      // Another program has the port now. Then the pictures of one message cannot be loaded.
    }
  }

  async #stopPictures(): Promise<void> {
    const server = this.#pictures;
    this.#pictures = undefined;
    await server?.stop();
  }

  async #startServer(
    { id, startFake }: DemoAccount,
    options: Pick<FakeOptions, 'state' | 'port' | 'smtpPort'>,
  ): Promise<void> {
    const { directory, clock = realClock } = this.#options;
    const path = statePath(directory, id);
    let isSaving = false;
    let server: FakeServer | undefined;
    const started = await startFake({
      now: () => clock.now(),
      post: this.#post,
      ...(this.#pictures ? { pictures: this.#pictures.address } : {}),
      ...options,
      onChanged: () => {
        // Once for all changes of a command, and before its answer can reach a mail program. What
        // the server has said it did is then true after a crash too.
        if (isSaving) return;
        isSaving = true;
        queueMicrotask(() => {
          isSaving = false;
          // Mail can come in while the server starts, and all of it is saved right after that.
          if (server) trySaving(path, server.snapshot());
        });
      },
    });
    server = started;
    started.smtp.failAlways(...faults[this.#mode]);
    this.#servers.set(id, started);
    trySaving(path, started.snapshot());
  }

  async #stopServer(id: string): Promise<void> {
    const server = this.#server(id);
    const state = server.snapshot();
    this.#off.set(id, state);
    trySaving(statePath(this.#options.directory, id), state);
    await server.stop();
  }

  #server(id: string): FakeServer {
    const server = this.#servers.get(id);
    if (!server) throw new Error('There is no such account');
    return server;
  }
}

const statePath = (directory: string, id: string) => join(directory, `${id}.json`);
const modePath = (directory: string) => join(directory, 'servers.txt');

function readMode(path: string): DemoServerMode {
  try {
    const mode = readFileSync(path, 'utf8');
    if (Object.hasOwn(demoServerModes, mode)) return mode as DemoServerMode;
  } catch {
    // It was never changed.
  }
  return 'working';
}

/** Zero, which stands for any that is free, when there is none yet. */
function readPort(path: string): number {
  try {
    const port = Number(readFileSync(path, 'utf8'));
    return Number.isInteger(port) && port > 0 && port < 65_536 ? port : 0;
  } catch {
    return 0;
  }
}

/** Undefined when there is none, or when it cannot be used. */
function readState(path: string): FakeState | undefined {
  try {
    const state = JSON.parse(readFileSync(path, 'utf8')) as FakeState;
    validateStorage(state.storage);
    return state;
  } catch {
    return undefined;
  }
}

const trySaving = (path: string, state: FakeState) => saveWhole(path, JSON.stringify(state));

/** Or not at all. A disk without room must not stop the demo, and the next change tries again. */
function saveWhole(path: string, content: string): void {
  const unfinished = `${path}.new`;
  try {
    const file = openSync(unfinished, 'w');
    try {
      writeFileSync(file, content);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(unfinished, path);
  } catch {
    // Said above.
  }
}
