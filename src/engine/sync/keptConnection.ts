import type { ImapFlow } from 'imapflow';
import type { AccountStatus } from '../../shared/mail.ts';
import type { Clock, Timer } from '../clock.ts';
import {
  createConnection,
  describeFailure,
  isSignInRefusal,
  type ServerSettings,
  signIn,
} from './connection.ts';

/** How long to wait after the first failure, the second, and so on. The last one repeats. */
const waits = [10_000, 30_000, 60_000, 120_000, 300_000];

interface Options {
  server: ServerSettings;
  silenceLimit: number | undefined;
  clock: Clock;
  /** Uses the open connection. Returning means that it is not needed any more. */
  work(client: ImapFlow): Promise<void>;
  /** Called when connecting starts and when it has failed. */
  onStatus?(status: AccountStatus): void;
}

/** Keeps one connection open: when it is lost, it is made again after a while. */
export class KeptConnection {
  readonly #options: Options;
  #client: ImapFlow | undefined;
  #failures = 0;
  #isStopped = false;
  /** The connection was dropped on purpose, to make a new one without waiting. */
  #isReplaced = false;
  #pause: { isRefusal: boolean; end: () => void } | undefined;
  readonly #running: Promise<void>;

  constructor(options: Options) {
    this.#options = options;
    this.#running = this.#run();
  }

  /** Ends the waiting after a failure. A refused sign-in is left alone. */
  retryNow(): void {
    if (!this.#pause?.isRefusal) this.#pause?.end();
  }

  /** For when the network came back: an open connection is likely dead without knowing it. */
  reconnect(): void {
    this.#failures = 0;
    if (this.#client) {
      this.#isReplaced = true;
      this.#client.close();
    }
    this.retryNow();
  }

  /** The only thing that tries again after a refused sign-in. */
  signInAgain(): void {
    if (this.#pause?.isRefusal) this.#pause.end();
  }

  /** The connection does its work, so the next failure is a first one again. */
  succeeded(): void {
    this.#failures = 0;
  }

  async stop(): Promise<void> {
    this.#isStopped = true;
    this.#client?.close();
    this.#pause?.end();
    await this.#running;
  }

  async #run(): Promise<void> {
    // Lets the owner finish setting up before the first status arrives.
    await Promise.resolve();
    while (!this.#isStopped) {
      this.#options.onStatus?.({ state: 'connecting' });
      this.#isReplaced = false;
      const failure = await this.#connect();
      if (!failure || this.#isStopped) return;
      if (this.#isReplaced) continue;
      if (isSignInRefusal(failure.error)) {
        const refusal = this.#wait();
        this.#options.onStatus?.({ state: 'sign-in-refused' });
        await refusal;
      } else {
        const retry = this.#wait(waits[Math.min(this.#failures, waits.length - 1)]);
        this.#failures += 1;
        const reason = describeFailure(failure.error);
        this.#options.onStatus?.({ state: 'offline', reason });
        await retry;
      }
    }
  }

  async #connect(): Promise<{ error: unknown } | undefined> {
    // Why the connection broke. The command that was running only says that it did.
    let cause: unknown;
    try {
      this.#client = createConnection(this.#options.server, this.#options.silenceLimit);
      this.#client.on('error', (error) => {
        cause = error;
      });
      await signIn(this.#client);
      if (this.#isStopped) return undefined;
      await this.#options.work(this.#client);
      return undefined;
    } catch (error) {
      return { error: cause ?? error };
    } finally {
      this.#client?.close();
      this.#client = undefined;
    }
  }

  /** Without a time it lasts until someone ends it. */
  async #wait(milliseconds?: number): Promise<void> {
    let timer: Timer | undefined;
    await new Promise<void>((resolve) => {
      this.#pause = { isRefusal: milliseconds === undefined, end: resolve };
      if (milliseconds !== undefined) timer = this.#options.clock.after(milliseconds, resolve);
    });
    timer?.cancel();
    this.#pause = undefined;
  }
}
