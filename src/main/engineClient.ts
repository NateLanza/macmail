import type { AccountCheckLine } from '../shared/accountCheck.ts';
import { CallError } from '../shared/callError.ts';
import type {
  EngineMethod,
  EngineNotice,
  EngineReply,
  EngineRequest,
  EngineRequests,
  EngineSetup,
} from '../shared/engineCalls.ts';
import type { MailEvent, NewMail } from '../shared/mail.ts';
import type { OutboxAlert, OutboxEvent, OutboxMessage } from '../shared/outbox.ts';

/** The part of Electron's `UtilityProcess` this client uses, so that tests can stand in for it. */
export interface EngineProcess {
  postMessage(message: EngineRequest): void;
  on(event: 'message', listener: (message: EngineReply | EngineNotice) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): unknown;
}

interface Options {
  /** What each new process is told first. It holds passwords, so nothing here keeps it. */
  setup?: () => Promise<EngineSetup>;
  /** For the progress of an account check. */
  onChecked?: (line: AccountCheckLine) => void;
  onOutbox?: (event: OutboxEvent) => void;
  onAlert?: (alert: OutboxAlert, message: OutboxMessage) => void;
  onMissed?: (messages: OutboxMessage[]) => void;
  onNewMail?: (mail: NewMail) => void;
}

interface Pending {
  resolve(result: EngineRequests[EngineMethod]['result']): void;
  reject(error: Error): void;
}

/** Stops in a row that are made good at once. A crash now and then should not be noticed. */
const freeRestarts = 3;
/** The pauses after those, in milliseconds. Each is twice as long as the one before. */
const pauses = { first: 1_000, longest: 60_000 } as const;
/** An engine that ran for this long was well, and its stop is a first one again. */
const runsWell = 30_000;

/**
 * Asks the engine process to do something and waits for its answer. If the engine stops, every
 * waiting request fails, and the next one starts it again. When it stops again and again soon after
 * its start, there are pauses in which requests fail at once.
 */
export class EngineClient {
  readonly #start: () => EngineProcess;
  readonly #onEvent: (event: MailEvent) => void;
  readonly #options: Options;
  readonly #pending = new Map<number, Pending>();
  #process: EngineProcess | undefined;
  #nextId = 1;
  #isStopping = false;
  /** While one process makes way for another. */
  #replacing: Promise<void> | undefined;
  /** The end of the process that runs now is wanted. */
  #isEnding = false;
  /** How often it stopped since it last ran well. */
  #stops = 0;
  #restart: NodeJS.Timeout | undefined;
  #wellTimer: NodeJS.Timeout | undefined;

  constructor(
    start: () => EngineProcess,
    onEvent: (event: MailEvent) => void = () => {},
    options: Options = {},
  ) {
    this.#start = start;
    this.#onEvent = onEvent;
    this.#options = options;
  }

  /** For work that does not wait for a request, such as looking for new mail. */
  start(): void {
    if (!this.#isStopping && !this.#isPaused) this.#running();
  }

  request<M extends EngineMethod>(
    method: M,
    params: EngineRequests[M]['params'],
  ): Promise<EngineRequests[M]['result']> {
    if (this.#replacing) return this.#replacing.then(() => this.request(method, params));
    if (this.#isStopping) return Promise.reject(stopped('MacMail is quitting.'));
    if (this.#isPaused) {
      return Promise.reject(stopped('Mail is not available. MacMail is starting it again.'));
    }
    return this.#send(this.#running(), method, params);
  }

  /** Lets the engine save everything. Resolves after the limit at the latest, whatever happened. */
  async stop(limitMs: number): Promise<void> {
    this.#isStopping = true;
    clearTimeout(this.#restart);
    clearTimeout(this.#wellTimer);
    await this.#saveAll(limitMs);
  }

  /**
   * Ends the process as `stop` does and starts another, which asks for its setup anew. Requests
   * wait for the new one. An id can stand for another message there.
   */
  async replace(limitMs: number): Promise<void> {
    while (this.#replacing) await this.#replacing;
    if (this.#isStopping) return;
    this.#replacing = this.#endProcess(limitMs);
    await this.#replacing;
    this.#replacing = undefined;
    if (this.#isStopping) return;
    // Before any event of the new process, and the calls that follow go to that one.
    this.#onEvent({ type: 'everything-changed', sameIds: false });
    this.start();
  }

  async #endProcess(limitMs: number): Promise<void> {
    clearTimeout(this.#restart);
    this.#stops = 0;
    const engine = this.#process;
    if (!engine) return;
    const ended = new Promise<void>((resolve) => engine.on('exit', () => resolve()));
    this.#isEnding = true;
    await this.#saveAll(limitMs);
    engine.kill();
    await ended;
    this.#isEnding = false;
  }

  async #saveAll(limitMs: number): Promise<void> {
    if (!this.#process) return;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise((resolve) => {
      timer = setTimeout(resolve, limitMs);
    });
    // An engine that just died has nothing left to save.
    await Promise.race([this.#send(this.#process, 'stop', null).catch(() => {}), limit]);
    clearTimeout(timer);
  }

  #send<M extends EngineMethod>(
    engine: EngineProcess,
    method: M,
    params: EngineRequests[M]['params'],
  ): Promise<EngineRequests[M]['result']> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      engine.postMessage({ id, method, params } as EngineRequest);
    });
  }

  get #isPaused(): boolean {
    return !this.#process && this.#stops > freeRestarts;
  }

  /** `isAnnounced` is for a start that no window asked for: they are told when it works. */
  #running(isAnnounced = false): EngineProcess {
    if (this.#process) return this.#process;
    clearTimeout(this.#restart);
    const engine = this.#start();
    let hasWorked = false;
    engine.on('message', (message) => {
      if (!hasWorked && isAnnounced) this.#tellToReadAgain();
      hasWorked = true;
      if ('event' in message) this.#onEvent(message.event);
      else if ('checked' in message) this.#options.onChecked?.(message.checked);
      else if ('outbox' in message) this.#options.onOutbox?.(message.outbox);
      else if ('alert' in message) this.#options.onAlert?.(message.alert, message.message);
      else if ('missed' in message) this.#options.onMissed?.(message.missed);
      else if ('newMail' in message) this.#options.onNewMail?.(message.newMail);
      else this.#settle(message);
    });
    engine.on('exit', (code) => {
      clearTimeout(this.#wellTimer);
      this.#process = undefined;
      if (!this.#isStopping && !this.#isEnding) this.#startLater();
      for (const { reject } of this.#pending.values()) {
        reject(stopped(`The engine process stopped (code ${code})`));
      }
      this.#pending.clear();
      // Windows answer this with calls, which start the engine again or fail because of a pause.
      if (hasWorked && !this.#isEnding) this.#tellToReadAgain();
    });
    this.#process = engine;
    // It answers nothing about mail until this has arrived, so the order does not matter.
    void this.#options.setup?.().then((setup) => {
      if (this.#process === engine) this.#send(engine, 'begin', setup).catch(() => {});
    });
    this.#wellTimer = setTimeout(() => {
      this.#stops = 0;
    }, runsWell);
    return engine;
  }

  /** Nobody may ask for anything until the pause is over, so this does not wait for a request. */
  #startLater(): void {
    this.#stops += 1;
    const doublings = Math.max(0, this.#stops - freeRestarts - 1);
    const pause = Math.min(pauses.first * 2 ** doublings, pauses.longest);
    this.#restart = setTimeout(() => this.#running(true), pause);
  }

  #tellToReadAgain(): void {
    if (!this.#isStopping) this.#onEvent({ type: 'everything-changed', sameIds: true });
  }

  #settle(reply: EngineReply): void {
    const pending = this.#pending.get(reply.id);
    if (!pending) return;
    this.#pending.delete(reply.id);
    if (reply.ok) pending.resolve(reply.result);
    else pending.reject(new CallError(reply.code ?? 'failed', reply.error, reply.role));
  }
}

const stopped = (message: string) => new CallError('engine-stopped', message);
