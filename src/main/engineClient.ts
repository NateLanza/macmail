import { CallError } from '../shared/callError.ts';
import type {
  EngineMethod,
  EngineNotice,
  EngineReply,
  EngineRequest,
  EngineRequests,
} from '../shared/engineCalls.ts';
import type { MailEvent } from '../shared/mail.ts';

/** The part of Electron's `UtilityProcess` this client uses, so that tests can stand in for it. */
export interface EngineProcess {
  postMessage(message: EngineRequest): void;
  on(event: 'message', listener: (message: EngineReply | EngineNotice) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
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
  readonly #pending = new Map<number, Pending>();
  #process: EngineProcess | undefined;
  #nextId = 1;
  #isStopping = false;
  /** How often it stopped since it last ran well. */
  #stops = 0;
  #restart: NodeJS.Timeout | undefined;
  #wellTimer: NodeJS.Timeout | undefined;

  constructor(start: () => EngineProcess, onEvent: (event: MailEvent) => void = () => {}) {
    this.#start = start;
    this.#onEvent = onEvent;
  }

  /** For work that does not wait for a request, such as looking for new mail. */
  start(): void {
    if (!this.#isStopping && !this.#isPaused) this.#running();
  }

  request<M extends EngineMethod>(
    method: M,
    params: EngineRequests[M]['params'],
  ): Promise<EngineRequests[M]['result']> {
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
      else this.#settle(message);
    });
    engine.on('exit', (code) => {
      clearTimeout(this.#wellTimer);
      this.#process = undefined;
      if (!this.#isStopping) this.#startLater();
      for (const { reject } of this.#pending.values()) {
        reject(stopped(`The engine process stopped (code ${code})`));
      }
      this.#pending.clear();
      // Windows answer this with calls, which start the engine again or fail because of a pause.
      if (hasWorked) this.#tellToReadAgain();
    });
    this.#process = engine;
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
