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

/**
 * Asks the engine process to do something and waits for its answer. If the engine stops, every
 * waiting request fails, and the next one starts it again.
 */
export class EngineClient {
  readonly #start: () => EngineProcess;
  readonly #onEvent: (event: MailEvent) => void;
  readonly #pending = new Map<number, Pending>();
  #process: EngineProcess | undefined;
  #nextId = 1;
  #isStopping = false;

  constructor(start: () => EngineProcess, onEvent: (event: MailEvent) => void = () => {}) {
    this.#start = start;
    this.#onEvent = onEvent;
  }

  /** For work that does not wait for a request, such as looking for new mail. */
  start(): void {
    if (!this.#isStopping) this.#running();
  }

  request<M extends EngineMethod>(
    method: M,
    params: EngineRequests[M]['params'],
  ): Promise<EngineRequests[M]['result']> {
    if (this.#isStopping) return Promise.reject(stopped('MacMail is quitting.'));
    return this.#send(this.#running(), method, params);
  }

  /** Lets the engine save everything. Resolves after the limit at the latest, whatever happened. */
  async stop(limitMs: number): Promise<void> {
    this.#isStopping = true;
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

  #running(): EngineProcess {
    if (this.#process) return this.#process;
    const engine = this.#start();
    let hasWorked = false;
    engine.on('message', (message) => {
      hasWorked = true;
      if ('event' in message) this.#onEvent(message.event);
      else this.#settle(message);
    });
    engine.on('exit', (code) => {
      if (this.#process === engine) this.#process = undefined;
      for (const { reject } of this.#pending.values()) {
        reject(stopped(`The engine process stopped (code ${code})`));
      }
      this.#pending.clear();
      // Windows answer this with calls, which start the engine again. For one that never got
      // going, that would be a circle without end.
      if (hasWorked && !this.#isStopping) {
        this.#onEvent({ type: 'everything-changed', sameIds: true });
      }
    });
    this.#process = engine;
    return engine;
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
