/** Messages between the main process and the engine process. */
export interface DiskCheck {
  /** True when SQLite asks the drive itself, not only macOS, to finish each write. */
  fullFlush: boolean;
  /** The average time one saved row took, in milliseconds. */
  millisecondsPerWrite: number;
}

export interface EngineRequests {
  checkDisk: { params: { directory: string }; result: DiskCheck };
}

export type EngineMethod = keyof EngineRequests;

export type EngineRequest = {
  [M in EngineMethod]: { id: number; method: M; params: EngineRequests[M]['params'] };
}[EngineMethod];

export type EngineReply =
  | { id: number; ok: true; result: EngineRequests[EngineMethod]['result'] }
  | { id: number; ok: false; error: string };
