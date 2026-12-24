import type { ImapFlow } from 'imapflow';
import type { AccountStatus } from '../../shared/mail.ts';
import type { Cache } from '../cache/cache.ts';
import type { Clock, Timer } from '../clock.ts';
import { type AccountKind, DownloadBudget } from './budget.ts';
import { ServerFaultError, type ServerSettings } from './connection.ts';
import { Downloader } from './downloader.ts';
import { watchInbox } from './inboxWatcher.ts';
import { KeptConnection } from './keptConnection.ts';
import { FolderLister } from './lister.ts';

export interface AccountSettings extends ServerSettings {
  id: string;
  kind: AccountKind;
}

/** How often a connection with nothing to do says something, so that it is not taken for dead. */
const greetEvery = 60_000;

interface Options {
  account: AccountSettings;
  cache: Cache;
  clock: Clock;
  /** Milliseconds between the end of one check and the start of the next. */
  checkEvery: number;
  silenceLimit: number | undefined;
  onChanged(paths: string[]): void;
  onStatus(status: AccountStatus): void;
}

interface BodyRequest {
  messageId: number;
  resolve(body: Uint8Array): void;
  reject(error: Error): void;
}

/**
 * Keeps one account's cache current, over two connections: one waits on the Inbox and only says
 * that something happened, the other does all the work, one step at a time.
 */
export class AccountSync {
  readonly #options: Options;
  readonly #budget: DownloadBudget;
  readonly #downloader: Downloader;
  readonly #worker: KeptConnection;
  #watcher: KeptConnection | undefined;
  #status: AccountStatus | undefined;
  #requests: BodyRequest[] = [];
  #isCheckWanted = true;
  #nextCheck: Timer | undefined;
  /** Background downloads finished since there last were none left. */
  #done = 0;
  #isStopped = false;
  #isAwake = false;
  #wakeUp: (() => void) | undefined;

  constructor(options: Options) {
    this.#options = options;
    const { account, cache, clock } = options;
    this.#budget = new DownloadBudget(cache, clock, account.id, account.kind);
    this.#downloader = new Downloader({
      account: account.id,
      kind: account.kind,
      cache,
      clock,
      budget: this.#budget,
      onChanged: options.onChanged,
      onBreak: (client) => this.#answerRequests(client),
    });
    this.#worker = new KeptConnection({
      server: account,
      silenceLimit: options.silenceLimit,
      clock,
      work: (client) => this.#work(client),
      onStatus: (status) => this.#onConnection(status),
    });
  }

  get status(): AccountStatus {
    return this.#status ?? { state: 'connecting' };
  }

  /** Looks for changes now, and tries to connect if that is what is missing. */
  checkNow(): void {
    this.#worker.retryNow();
    this.#wantCheck();
  }

  /** The network came back or the computer woke up. */
  reconnect(): void {
    this.#worker.reconnect();
    this.#watcher?.reconnect();
  }

  signInAgain(): void {
    this.#worker.signInAgain();
    this.#watcher?.signInAgain();
  }

  /** Downloads a body ahead of everything else. */
  body(messageId: number): Promise<Uint8Array> {
    if (this.#isStopped) return Promise.reject(new Error('The account is not running.'));
    const { status } = this;
    if (status.state === 'sign-in-refused') return Promise.reject(notDownloaded(status));
    return new Promise((resolve, reject) => {
      this.#requests.push({ messageId, resolve, reject });
      this.#worker.retryNow();
      this.#wake();
    });
  }

  async stop(): Promise<void> {
    this.#isStopped = true;
    this.#nextCheck?.cancel();
    this.#wake();
    await Promise.all([this.#worker.stop(), this.#watcher?.stop()]);
    this.#rejectRequests(new Error('The account was stopped.'));
  }

  #onConnection(status: AccountStatus): void {
    if (status.state !== 'connecting') this.#rejectRequests(notDownloaded(status));
    this.#setStatus(status);
  }

  async #work(client: ImapFlow): Promise<void> {
    client.once('close', () => this.#wake());
    const watcher: KeptConnection =
      this.#watcher ??
      new KeptConnection({
        server: this.#options.account,
        silenceLimit: this.#options.silenceLimit,
        clock: this.#options.clock,
        work: (watching) =>
          watchInbox(watching, {
            onNews: () => this.#wantCheck(),
            onWaited: () => watcher.succeeded(),
          }),
      });
    this.#watcher = watcher;
    const lister = new FolderLister(client, this.#options.account.kind === 'gmail');
    this.#isCheckWanted = true;
    while (client.usable && !this.#isStopped) {
      this.#isAwake = false;
      await this.#answerRequests(client);
      if (this.#isCheckWanted) {
        await this.#check(client, lister);
        continue;
      }
      const isIdle = this.#budget.wait() > 0 || !(await this.#download(client));
      // Not right after the check, or a download that always fails would be tried without end.
      this.#worker.succeeded();
      if (!isIdle) continue;
      await this.#sleep();
      if (!this.#isAwake) await client.noop();
    }
    if (!this.#isStopped) throw new ServerFaultError('The connection to the server was lost.');
  }

  async #check(client: ImapFlow, lister: FolderLister): Promise<void> {
    this.#isCheckWanted = false;
    this.#nextCheck?.cancel();
    if (this.#downloader.remaining === 0) this.#setStatus({ state: 'checking' });
    await this.#downloader.check(client, lister);
    this.#showProgress();
    this.#nextCheck = this.#options.clock.after(this.#options.checkEvery, () => this.#wantCheck());
  }

  async #download(client: ImapFlow): Promise<boolean> {
    const count = await this.#downloader.downloadBatch(client);
    if (count === 0) return false;
    this.#done += count;
    this.#showProgress();
    return true;
  }

  #showProgress(): void {
    const { remaining } = this.#downloader;
    if (remaining === 0) {
      this.#done = 0;
      this.#setStatus({ state: 'up-to-date' });
      return;
    }
    const total = this.#done + remaining;
    const paused = this.#budget.wait() > 0;
    this.#setStatus({ state: 'downloading', done: this.#done, total, paused });
  }

  async #answerRequests(client: ImapFlow): Promise<void> {
    for (;;) {
      const [request] = this.#requests;
      if (!request) return;
      // It stays in the list until it is answered, so that a lost connection rejects it.
      const body = await this.#downloader.downloadBody(client, request.messageId);
      this.#requests = this.#requests.filter((one) => one !== request);
      if (body) {
        request.resolve(body);
      } else {
        this.#isCheckWanted = true;
        request.reject(new Error('The message is no longer where it was. Checking for changes.'));
      }
    }
  }

  #rejectRequests(error: Error): void {
    const requests = this.#requests;
    this.#requests = [];
    for (const { reject } of requests) reject(error);
  }

  #wantCheck(): void {
    this.#isCheckWanted = true;
    this.#wake();
  }

  #wake(): void {
    this.#isAwake = true;
    this.#wakeUp?.();
  }

  /**
   * Until something is wanted, the connection closes, the download limit has room again, or the
   * server has to hear from us.
   */
  async #sleep(): Promise<void> {
    if (this.#isAwake) return;
    const wait = Math.min(this.#budget.wait() || greetEvery, greetEvery);
    let timer: Timer | undefined;
    await new Promise<void>((resolve) => {
      this.#wakeUp = resolve;
      timer = this.#options.clock.after(wait, resolve);
    });
    this.#wakeUp = undefined;
    timer?.cancel();
  }

  #setStatus(status: AccountStatus): void {
    if (JSON.stringify(status) === JSON.stringify(this.#status)) return;
    this.#status = status;
    this.#options.onStatus(status);
  }
}

function notDownloaded(status: AccountStatus): Error {
  const reason =
    status.state === 'offline' ? status.reason : 'The server refused the name or password.';
  return new Error(`The message could not be downloaded. ${reason}`);
}
