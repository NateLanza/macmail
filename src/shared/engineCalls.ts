import type { CallErrorCode } from './callError.ts';
import type {
  Account,
  FolderRole,
  MailAction,
  MailEvent,
  MailFolder,
  MessageDetails,
  MessagePage,
  ReadableMessage,
  SearchQuery,
  SearchResults,
} from './mail.ts';

/** Messages between the main process and the engine process. */
export interface DiskCheck {
  /** True when SQLite asks the drive itself, not only macOS, to finish each write. */
  fullFlush: boolean;
  /** The average time one saved row took, in milliseconds. */
  millisecondsPerWrite: number;
}

export interface AttachmentFile {
  name: string;
  content: Uint8Array;
}

export interface DemoServer {
  host: string;
  port: number;
  user: string;
  password: string;
}

export interface EngineRequests {
  checkDisk: { params: { directory: string }; result: DiskCheck };
  accounts: { params: null; result: Account[] };
  folders: { params: { account: string }; result: MailFolder[] };
  page: {
    params: { account: string; folder: string; offset: number; limit: number };
    result: MessagePage;
  };
  messageIds: { params: { account: string; folder: string }; result: number[] };
  message: { params: { id: number }; result: MessageDetails | null };
  search: { params: SearchQuery; result: SearchResults };
  act: {
    params: { account: string; folder: string; ids: number[]; action: MailAction };
    result: string;
  };
  undo: { params: { id: string }; result: boolean };
  createFolder: { params: { account: string; path: string }; result: string };
  checkNow: { params: { account: string }; result: null };
  networkReturned: { params: null; result: null };
  readMessage: { params: { id: number }; result: ReadableMessage };
  source: { params: { id: number }; result: string };
  /** One attachment, or all of them. */
  attachments: { params: { id: number; index: number | null }; result: AttachmentFile[] };
  resetDemo: { params: null; result: null };
  /** Saves everything and closes the databases. The engine answers nothing after this. */
  stop: { params: null; result: null };
  /** Only in builds for the whole-app tests: starts or stops a demo account's server. */
  setDemoServer: { params: { account: string; isRunning: boolean }; result: DemoServer };
}

export type EngineMethod = keyof EngineRequests;

export type EngineRequest = {
  [M in EngineMethod]: { id: number; method: M; params: EngineRequests[M]['params'] };
}[EngineMethod];

export type EngineReply =
  | { id: number; ok: true; result: EngineRequests[EngineMethod]['result'] }
  | { id: number; ok: false; error: string; code?: CallErrorCode; role?: FolderRole };

export interface EngineNotice {
  event: MailEvent;
}
