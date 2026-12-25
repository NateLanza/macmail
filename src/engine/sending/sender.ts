import type { ImapFlow } from 'imapflow';
import type { Clock, Timer } from '../clock.ts';
import type { AccountSettings, FolderWork } from '../sync/accountSync.ts';
import { fileCopy, findCopies } from '../sync/sentFolder.ts';
import { markHeader } from './compose.ts';
import { BrokenOffError, deliver, type Outcome, type OutgoingServer } from './smtp.ts';
import { type Attempt, type OutboxStore, retryWait, unclearFor } from './store.ts';

/** How long a server has for filing its own copy in Sent, before the app does it. */
const ownCopyAfter = 2 * 60_000;

/** Between two looks in Sent: while the answer is awaited, and after that. */
const lookWaits = { soon: 15_000, later: 5 * 60_000 };

/** How far a server's clock may be behind ours, for the time of a copy in Sent. */
const clockMargin = 60 * 60_000;

/** When something could not be written to the outbox, such as on a full disk. */
const writeAgainAfter = 10_000;

/**
 * Timers of a computer that sleeps stand still, and none hears of it when the clock is set. So no
 * single one is long, and the clock is read again.
 */
const longestTimer = 60_000;

interface Options {
  account: AccountSettings & { outgoing: OutgoingServer };
  store: OutboxStore;
  clock: Clock;
  isPaused: boolean;
  inSentFolder(work: FolderWork): Promise<void>;
  onChanged(ids: readonly number[]): void;
  onLate(ids: readonly number[]): void;
  onUserNeeded(ids: readonly number[]): void;
  /** They went later than the user had chosen. */
  onMissed(ids: readonly number[]): void;
}

/**
 * Sends the messages of one account, one after the other, and finds out what became of them. All
 * it knows about a message is in the store, so it can be stopped at any moment.
 */
export class AccountSender {
  readonly #options: Options;
  readonly #stopping = new AbortController();
  #sending: { isHandedOver: boolean; breakOff(): void; end: Promise<void> } | undefined;
  /** After a failure of the server or the network nothing is tried until then. */
  #hold: { until: number; reason: string } | undefined;
  #holdFailures = 0;
  /** What the server said when it refused the sign-in. Nothing is tried while it is set. */
  #refusal: string | undefined;
  #isPaused: boolean;
  /** Whether what the sender before this one left without a result has been looked after. */
  #hasRecovered = false;
  #timer: Timer | undefined;
  #lookTimer: Timer | undefined;
  #isLooking = false;
  #isLookWanted = false;

  constructor(options: Options) {
    this.#options = options;
    this.#isPaused = options.isPaused;
    this.signInAgain();
    this.#look();
  }

  /** To be called when somebody else has changed a message or added one. */
  wake(): void {
    this.#next();
    this.#look();
  }

  /** Forgets why nothing could be sent. */
  release(): void {
    this.#hold = undefined;
    this.#holdFailures = 0;
    this.#refusal = undefined;
  }

  signInAgain(): void {
    this.release();
    this.#try(() => {
      const { store, account, clock } = this.#options;
      this.#tell(store.signInAgain(account.id, clock.now()));
    });
    this.#next();
  }

  networkReturned(): void {
    this.#hold = undefined;
    this.#holdFailures = 0;
    this.#try(() => {
      const { store, account, clock } = this.#options;
      this.#tell(store.retryAll(account.id, clock.now()));
    });
    // An open connection is likely dead without knowing it. But if the server may have the message,
    // the answer is worth waiting for.
    if (!this.#sending?.isHandedOver) this.#sending?.breakOff();
    this.#next();
  }

  /** Starts nothing new. Resolves when nothing is being sent any more. */
  async pause(): Promise<void> {
    this.#isPaused = true;
    await this.#sending?.end;
  }

  resume(): void {
    this.#isPaused = false;
    this.#next();
  }

  async stop(): Promise<void> {
    this.#stopping.abort(new BrokenOffError('MacMail was closed.'));
    this.#timer?.cancel();
    this.#lookTimer?.cancel();
    await this.#sending?.end;
  }

  /** Does what the time asks for, and sets the timer for the next time. */
  #next(): void {
    this.#timer?.cancel();
    if (this.#stopping.signal.aborted) return;
    const { store, account, clock, onLate, onUserNeeded, onMissed } = this.#options;
    const now = clock.now();
    let wait: number | undefined = writeAgainAfter;
    this.#try(() => {
      // Before the first message goes, so what is `sending` now is nobody's. When it cannot be
      // written down, nothing goes, and it is tried again.
      if (!this.#hasRecovered) {
        const found = store.recover(now, account.id);
        this.#hasRecovered = true;
        this.#tell(found);
        if (found.length > 0) this.#look();
      }
      store.markMissed(now);
      if (this.#refusal !== undefined) {
        this.#tell(store.holdForSignIn(account.id, this.#refusal, now));
      } else if (this.#hold && this.#hold.until > now) {
        this.#tell(store.hold(account.id, this.#hold.until, this.#hold.reason, now));
      } else if (!this.#sending && !this.#isPaused) {
        const due = store.nextDue(account.id, now);
        const attempt = due === undefined ? undefined : store.begin(due, now);
        if (attempt) this.#send(attempt);
      }
      onLate(store.takeLate(account.id, now));
      onUserNeeded(store.takeUntold(account.id));
      onMissed(store.takeMissed());
      const time = store.nextTime(account.id, now);
      wait = time === undefined ? undefined : Math.min(time - now, longestTimer);
    });
    if (wait !== undefined) this.#timer = clock.after(wait, () => this.#next());
  }

  #send(attempt: Attempt): void {
    const own = new AbortController();
    const signal = AbortSignal.any([own.signal, this.#stopping.signal]);
    const sending = {
      isHandedOver: false,
      breakOff: () => own.abort(new BrokenOffError('The network changed.')),
      end: Promise.resolve(),
    };
    this.#sending = sending;
    this.#tell([attempt.message]);
    const { store, account, clock } = this.#options;
    const run = async () => {
      const outcome = await deliver({
        server: account.outgoing,
        user: account.user,
        password: account.password,
        from: attempt.from,
        to: attempt.to,
        source: attempt.source,
        clock,
        signal,
        onStage: (stage) => store.reach(attempt, stage),
        onHandOver: (recipients) => {
          store.handOver(attempt, recipients);
          sending.isHandedOver = true;
        },
      });
      await this.#finish(attempt, outcome, signal.aborted);
      this.#sending = undefined;
      this.#tell([attempt.message]);
      this.#next();
      this.#look();
    };
    sending.end = run();
  }

  /** What is not written down is found out again by the next sender, so stopping is no loss. */
  async #finish(attempt: Attempt, outcome: Outcome, isBrokenOff: boolean): Promise<void> {
    const { store, clock } = this.#options;
    const now = clock.now();
    const { result, words } = outcome;
    let until = isBrokenOff ? now : undefined;
    if (result === 'no-server' && !isBrokenOff) {
      until = now + retryWait(this.#holdFailures);
      this.#holdFailures += 1;
      this.#hold = { until, reason: words };
    } else if (result === 'no-sign-in') {
      this.#refusal = words;
    } else {
      this.#holdFailures = 0;
    }
    const { signal } = this.#stopping;
    while (!this.#try(() => store.finish(attempt, outcome, now, until)) && !signal.aborted) {
      await new Promise<void>((resolve) => {
        const timer = clock.after(writeAgainAfter, resolve);
        signal.addEventListener('abort', () => {
          timer.cancel();
          resolve();
        });
      });
    }
  }

  /** Looks in Sent for all messages whose copy is not certain yet, now and again later. */
  #look(): void {
    this.#lookTimer?.cancel();
    if (this.#stopping.signal.aborted) return;
    if (this.#isLooking) {
      this.#isLookWanted = true;
      return;
    }
    if (this.#nextLook() === undefined) return;
    this.#isLooking = true;
    this.#isLookWanted = false;
    const end = () => {
      this.#isLooking = false;
      this.#next();
      if (this.#isLookWanted) return this.#look();
      const wait = this.#nextLook();
      if (wait === undefined || this.#stopping.signal.aborted) return;
      this.#lookTimer = this.#options.clock.after(wait, () => this.#look());
    };
    this.#options
      .inSentFolder((client, pathOf) => this.#lookIn(client, pathOf('sent')))
      .then(end, end);
  }

  /** In how many milliseconds. Undefined when there is nothing to look for. */
  #nextLook(): number | undefined {
    const { store, account, clock } = this.#options;
    let wait: number | undefined = lookWaits.soon;
    this.#try(() => {
      const times = store.unsettled(account.id).map(({ askedSince }) => askedSince);
      const isOld = clock.now() - Math.max(...times) > unclearFor + lookWaits.soon;
      if (times.length === 0) wait = undefined;
      else if (isOld) wait = lookWaits.later;
    });
    return wait;
  }

  /** One look. It can run again from the beginning when the connection is lost. */
  async #lookIn(client: ImapFlow, path: string | undefined): Promise<boolean> {
    const { store, account, clock } = this.#options;
    const startedAt = clock.now();
    const wanted = store.unsettled(account.id);
    if (wanted.length === 0) return false;
    const since = Math.min(...wanted.map((message) => message.since)) - clockMargin;
    const found =
      path === undefined ? undefined : await findCopies(client, path, wanted, markHeader, since);
    const isComplete = found?.isComplete ?? true;
    let isNew = false;
    for (const [index, { id }] of wanted.entries()) {
      const copies = found?.copies[index];
      if (store.settle(id, { startedAt, copies, isComplete }, clock.now())) {
        this.#tell([id]);
        if (copies && copies.length > 0) isNew = true;
      }
      if (path === undefined || copies?.length !== 0) continue;
      if (!store.claimCopy(id, clock.now(), ownCopyAfter)) continue;
      // Where the server did not show everything, there could be a copy already.
      const { source, date } = store.source(id);
      const isFiled =
        isComplete && (await fileCopy(client, path, source, ['\\Seen'], date)) !== undefined;
      store.ownCopyDone(id, isFiled, clock.now());
      this.#tell([id]);
      if (isFiled) isNew = true;
    }
    return isNew;
  }

  #tell(ids: readonly number[]): void {
    if (ids.length > 0) this.#try(() => this.#options.onChanged(ids));
  }

  /** A write can fail at any time. The message then stays in its state, and time goes on. */
  #try(work: () => void): boolean {
    try {
      work();
      return true;
    } catch {
      return false;
    }
  }
}
