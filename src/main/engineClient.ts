import type {
  EngineMethod,
  EngineReply,
  EngineRequest,
  EngineRequests,
} from '../shared/engineCalls.ts';

/** The part of Electron's `UtilityProcess` this client uses, so that tests can stand in for it. */
export interface EngineProcess {
  postMessage(message: EngineRequest): void;
  on(event: 'message', listener: (reply: EngineReply) => void): unknown;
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
  readonly #pending = new Map<number, Pending>();
  #process: EngineProcess | undefined;
  #nextId = 1;

  constructor(start: () => EngineProcess) {
    this.#start = start;
  }

  request<M extends EngineMethod>(
    method: M,
    params: EngineRequests[M]['params'],
  ): Promise<EngineRequests[M]['result']> {
    const engine = this.#running();
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      engine.postMessage({ id, method, params });
    });
  }

  #running(): EngineProcess {
    if (this.#process) return this.#process;
    const engine = this.#start();
    engine.on('message', (reply) => this.#settle(reply));
    engine.on('exit', (code) => {
      if (this.#process === engine) this.#process = undefined;
      for (const { reject } of this.#pending.values()) {
        reject(new Error(`The engine process stopped (code ${code})`));
      }
      this.#pending.clear();
    });
    this.#process = engine;
    return engine;
  }

  #settle(reply: EngineReply): void {
    const pending = this.#pending.get(reply.id);
    if (!pending) return;
    this.#pending.delete(reply.id);
    if (reply.ok) pending.resolve(reply.result);
    else pending.reject(new Error(reply.error));
  }
}
