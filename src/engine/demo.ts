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
import type { FakeOptions, FakeServer, FakeState } from '../fakes/server.ts';
import { PostOffice } from '../fakes/smtp.ts';
import { startZohoFake } from '../fakes/zoho.ts';
import type { Account } from '../shared/mail.ts';
import { type Clock, realClock } from './clock.ts';
import { MailEngine } from './mailEngine.ts';

const accounts = [
  { id: 'demo-gmail', kind: 'gmail', name: 'Gmail demo', startFake: startGmailFake },
  { id: 'demo-zoho', kind: 'zoho', name: 'Zoho demo', startFake: startZohoFake },
] as const;

type DemoAccount = (typeof accounts)[number];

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

  private constructor(options: Options, engine: MailEngine, servers: Map<string, FakeServer>) {
    this.#options = options;
    this.engine = engine;
    this.#servers = servers;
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
    const engine = new MailEngine({ cachePath: join(directory, 'cache.db'), clock });
    const demo = new Demo(options, engine, servers);
    try {
      for (const [index, account] of accounts.entries()) {
        const state = states[index];
        await demo.#startServer(account, state ? { state } : {});
        if (!areServersOn) await demo.#stopServer(account.id);
      }
      onEngine?.(engine);
      for (const { id, kind, name } of accounts) {
        const { host, port, user, password, smtp } = demo.#server(id);
        const encryption = 'none';
        const outgoing = { host, port: smtp.port, encryption } as const;
        const addresses = [{ name, address: user }];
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
    await this.engine.stop();
    for (const { id } of accounts) {
      if (this.#servers.has(id) && !this.#off.has(id)) await this.#stopServer(id);
    }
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

/** Whole or not at all. A disk without room must not stop the demo, and the next change tries again. */
function trySaving(path: string, state: FakeState): void {
  const unfinished = `${path}.new`;
  try {
    const file = openSync(unfinished, 'w');
    try {
      writeFileSync(file, JSON.stringify(state));
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(unfinished, path);
  } catch {
    // Said above.
  }
}
