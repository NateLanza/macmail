import type { ImapFlow } from 'imapflow';
import { CallError } from '../../shared/callError.ts';
import type { AccountStatus, Address, ChangeFailedEvent, FolderRole } from '../../shared/mail.ts';
import type { AccountKind } from '../../shared/settings.ts';
import type { Cache } from '../cache/cache.ts';
import type { ChangeList } from '../cache/changes.ts';
import type { Clock, Timer } from '../clock.ts';
import type { Arrivals } from '../newMail.ts';
import type { OutgoingServer } from '../sending/smtp.ts';
import { DownloadBudget } from './budget.ts';
import { Changer } from './changer.ts';
import { isBusy, isConnected, ServerFaultError, type ServerSettings } from './connection.ts';
import { Downloader } from './downloader.ts';
import { watchInbox } from './inboxWatcher.ts';
import { KeptConnection } from './keptConnection.ts';
import { FolderLister } from './lister.ts';

export interface AccountSettings extends ServerSettings {
  id: string;
  kind: AccountKind;
  /** The server that takes mail to send, with the same user and password. */
  outgoing?: OutgoingServer;
  /** What the user writes from, the usual address first. The name for signing in when left out. */
  addresses?: readonly Address[];
}

/** How often a connection with nothing to do says something, so that it is not taken for dead. */
const greetEvery = 60_000;

interface Options {
  account: AccountSettings;
  cache: Cache;
  changes: ChangeList;
  clock: Clock;
  /** Milliseconds between the end of one check and the start of the next. */
  checkEvery: number;
  silenceLimit: number | undefined;
  onChanged(paths: string[]): void;
  onStatus(status: AccountStatus): void;
  onChangeFailed(event: ChangeFailedEvent): void;
  /** Mail came in. It is called before the account says that it is up to date. */
  onArrived(arrivals: Arrivals): void;
}

interface BodyRequest {
  messageId: number;
  resolve(body: Uint8Array): void;
  reject(error: Error): void;
}

/** What there is to work with while an account is connected. */
export interface Connected {
  client: ImapFlow;
  downloader: Downloader;
  /** Brings the folders in the cache up to date. */
  listFolders(): Promise<void>;
}

/** Something that the user waits for. It resolves by itself. */
interface PromptRequest {
  work(connected: Connected): Promise<void>;
  /** With the status of an account that is not connected, or an error. */
  refuse(status: AccountStatus): void;
  reject(error: unknown): void;
}

/** Returns whether there is something new in a folder. The path is missing if the folder is. */
export type FolderWork = (
  client: ImapFlow,
  pathOf: (role: FolderRole) => string | undefined,
) => Promise<boolean>;

interface WorkRequest {
  role: FolderRole;
  work: FolderWork;
  resolve(): void;
  reject(error: unknown): void;
}

/**
 * Keeps one account's cache current, over two connections: one waits on the Inbox and only says
 * that something happened, the other does all the work, one step at a time.
 */
export class AccountSync {
  readonly #options: Options;
  readonly #budget: DownloadBudget;
  readonly #downloader: Downloader;
  readonly #changer: Changer;
  readonly #worker: KeptConnection;
  #watcher: KeptConnection | undefined;
  #status: AccountStatus | undefined;
  #requests: BodyRequest[] = [];
  #promptRequests: PromptRequest[] = [];
  #workRequests: WorkRequest[] = [];
  #lister: FolderLister | undefined;
  /** Those who wait for the end of a check that has not begun yet, or that is running. */
  #checkRequests: (() => void)[] = [];
  #isCheckWanted = true;
  /** The server was too busy for a change, so none is asked for until the next regular check. */
  #areChangesHeld = false;
  #checkEvery: number;
  #nextCheck: Timer | undefined;
  /** Background downloads finished since there last were none left. */
  #done = 0;
  /** No check has ended since there was no connection. */
  #isAfterGap = true;
  #isStopped = false;
  #isAwake = false;
  #wakeUp: (() => void) | undefined;

  constructor(options: Options) {
    this.#options = options;
    this.#checkEvery = options.checkEvery;
    const { account, cache, changes, clock } = options;
    this.#budget = new DownloadBudget(cache, clock, account.id, account.kind);
    this.#downloader = new Downloader({
      account: account.id,
      kind: account.kind,
      cache,
      changes,
      clock,
      budget: this.#budget,
      onChanged: options.onChanged,
      onBreak: async (client) => {
        await this.#answerRequests(client);
        await this.#workInFolders(client);
        return this.#carryOutChanges(client);
      },
    });
    this.#changer = new Changer({
      account: account.id,
      changes,
      onChanged: options.onChanged,
      onFailed: (event) => {
        // What the server has is not what the cache says, or it would not have failed.
        this.#isCheckWanted = true;
        options.onChangeFailed(event);
      },
    });
    this.#worker = new KeptConnection({
      server: account,
      silenceLimit: options.silenceLimit,
      clock,
      work: (client) => this.#work(client),
      onStatus: (status) => this.#onConnection(status),
    });
  }

  get account(): AccountSettings {
    return this.#options.account;
  }

  /** The time to the next check begins anew. */
  set checkEvery(milliseconds: number) {
    this.#checkEvery = milliseconds;
    if (this.#nextCheck && !this.#isStopped) this.#setNextCheck();
  }

  /** Whether it is about to say what has come in while there was no connection. */
  get isCatchingUp(): boolean {
    return this.#isAfterGap && ['connecting', 'checking'].includes(this.status.state);
  }

  get status(): AccountStatus {
    return this.#status ?? { state: 'connecting' };
  }

  /**
   * Looks for changes now, and tries to connect if that is what is missing. Resolves at the end of
   * a check that began after this was called, or when there is no connection to make one.
   */
  checkNow(): Promise<void> {
    if (this.#isStopped || this.status.state === 'sign-in-refused') return Promise.resolve();
    return new Promise((resolve) => {
      this.#checkRequests.push(resolve);
      this.#worker.retryNow();
      this.#startCheck();
    });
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
    if (this.#isStopped) return Promise.reject(notRunning());
    const { status } = this;
    if (status.state === 'sign-in-refused') return Promise.reject(notDownloaded(status));
    return new Promise((resolve, reject) => {
      this.#requests.push({ messageId, resolve, reject });
      this.#worker.retryNow();
      this.#wake();
    });
  }

  /** To be called after a change was added to the list. */
  carryOutChanges(): void {
    this.#wake();
  }

  /**
   * Does something that the user waits for, as soon as the work under way allows it, and after the
   * changes that wait. Without a connection it is refused with these words, and not made later. When
   * the connection is lost in the middle, `work` is run again on the next one, unless it throws a
   * `CallError`.
   */
  promptly<T>(
    work: (connected: Connected) => Promise<T>,
    refusal: (reason: string) => CallError,
  ): Promise<T> {
    const { status } = this;
    if (this.#isStopped) return Promise.reject(notRunning());
    if (status.state === 'sign-in-refused') return Promise.reject(refusal(describeStatus(status)));
    return new Promise((resolve, reject) => {
      this.#promptRequests.push({
        work: async (connected) => resolve(await work(connected)),
        refuse: (now) => reject(refusal(describeStatus(now))),
        reject,
      });
      this.#worker.retryNow();
      this.#wake();
    });
  }

  /**
   * Does something in the folder with that role, ahead of downloads. It waits for a connection,
   * however long that takes. When the connection is lost in the middle, `work` is run again on the
   * next one.
   */
  inFolder(role: FolderRole, work: FolderWork): Promise<void> {
    if (this.#isStopped) return Promise.reject(notRunning());
    return new Promise((resolve, reject) => {
      this.#workRequests.push({ role, work, resolve, reject });
      this.#wake();
    });
  }

  async stop(): Promise<void> {
    this.#isStopped = true;
    this.#nextCheck?.cancel();
    this.#wake();
    await Promise.all([this.#worker.stop(), this.#watcher?.stop()]);
    const error = notRunning();
    for (const { reject } of [...this.#requests.splice(0), ...this.#promptRequests.splice(0)]) {
      reject(error);
    }
    for (const { reject } of this.#workRequests.splice(0)) reject(error);
    this.#endChecks(this.#checkRequests);
  }

  #onConnection(status: AccountStatus): void {
    if (status.state !== 'connecting') {
      for (const { reject } of this.#requests.splice(0)) reject(notDownloaded(status));
      for (const { refuse } of this.#promptRequests.splice(0)) refuse(status);
    }
    this.#setStatus(status);
    if (status.state !== 'connecting') this.#endChecks(this.#checkRequests);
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
    // This connection shows that the server can be reached, so the other need not wait for its time.
    watcher.retryNow();
    const lister = new FolderLister(client, this.#options.account.kind === 'gmail');
    this.#lister = lister;
    this.#isCheckWanted = true;
    this.#areChangesHeld = false;
    this.#isAfterGap = true;
    while (client.usable && !this.#isStopped) {
      this.#isAwake = false;
      await this.#answerRequests(client);
      await this.#workInFolders(client);
      await this.#carryOutChanges(client);
      await this.#workPromptly(client, lister);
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
    // Who asks from now on gets another check, because this one may have passed their folder.
    const requests = [...this.#checkRequests];
    this.#nextCheck?.cancel();
    if (this.#downloader.remaining === 0) this.#setStatus({ state: 'checking' });
    if (!(await this.#downloader.check(client, lister))) {
      this.#isCheckWanted = true;
      return;
    }
    const ids = this.#downloader.takeArrivals();
    if (ids.length > 0) this.#options.onArrived({ ids, isAfterGap: this.#isAfterGap });
    this.#isAfterGap = false;
    this.#showProgress();
    this.#endChecks(requests);
    this.#setNextCheck();
  }

  #setNextCheck(): void {
    this.#nextCheck?.cancel();
    this.#nextCheck = this.#options.clock.after(this.#checkEvery, () => this.#startCheck());
  }

  /** Returns whether anything on the server can be different now. */
  async #carryOutChanges(client: ImapFlow): Promise<boolean> {
    if (this.#areChangesHeld) return false;
    let isChanged = true;
    try {
      isChanged = await this.#changer.carryOut(client);
    } catch (error) {
      // A server can be too busy to change something and still have new mail to give.
      if (!isBusy(error) || !isConnected(client)) throw error;
      this.#areChangesHeld = true;
    }
    if (isChanged) this.#downloader.forgetPlaces();
    return isChanged;
  }

  async #workPromptly(client: ImapFlow, lister: FolderLister): Promise<void> {
    const downloader = this.#downloader;
    const listFolders = async () => {
      await downloader.listFolders(lister);
    };
    for (;;) {
      const [request] = this.#promptRequests;
      if (!request) return;
      try {
        await request.work({ client, downloader, listFolders });
      } catch (error) {
        // It stays in the list, so the next connection does it again, or it is refused.
        if (!isConnected(client) && !(error instanceof CallError)) throw error;
        request.reject(error);
      }
      this.#promptRequests = this.#promptRequests.filter((one) => one !== request);
      this.#isCheckWanted = true;
      if (!isConnected(client)) return;
    }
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
        request.reject(
          new CallError(
            'message-gone',
            'The message is no longer where it was. Checking for changes.',
          ),
        );
      }
    }
  }

  async #workInFolders(client: ImapFlow): Promise<void> {
    const { account, cache } = this.#options;
    const pathOf = (wanted: FolderRole) =>
      cache.folders(account.id).find(({ role }) => role === wanted)?.path;
    for (;;) {
      const [request] = this.#workRequests;
      if (!request) return;
      try {
        // An account that was added just now has no folders in the cache.
        if (pathOf(request.role) === undefined && this.#lister) {
          await this.#downloader.listFolders(this.#lister);
        }
        if (await request.work(client, pathOf)) this.#isCheckWanted = true;
        request.resolve();
      } catch (error) {
        // It stays in the list, so the next connection does it again.
        if (!isConnected(client)) throw error;
        this.#isCheckWanted = true;
        request.reject(error);
      }
      this.#workRequests = this.#workRequests.filter((one) => one !== request);
    }
  }

  #endChecks(requests: readonly (() => void)[]): void {
    this.#checkRequests = this.#checkRequests.filter((one) => !requests.includes(one));
    for (const resolve of requests) resolve();
  }

  /** For the timer and the user. News of mail alone does not make a busy server less busy. */
  #startCheck(): void {
    this.#areChangesHeld = false;
    this.#wantCheck();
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

const notRunning = () => new CallError('account-not-running', 'The account is not running.');

const notDownloaded = (status: AccountStatus) =>
  new CallError('not-downloaded', `The message could not be downloaded. ${describeStatus(status)}`);

const describeStatus = (status: AccountStatus) =>
  status.state === 'offline' ? status.reason : 'The server refused the name or password.';
