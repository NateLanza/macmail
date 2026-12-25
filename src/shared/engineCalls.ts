import type { SmtpFault } from '../fakes/smtp.ts';
import type { AccountCheckLine, AccountCheckReport } from './accountCheck.ts';
import type { CallErrorCode } from './callError.ts';
import type { AnswerKind, Draft, DraftFields, DraftSummary, StartedDraft } from './drafts.ts';
import type {
  ConversationMessage,
  FilingPlace,
  FolderContents,
  ListQuery,
  ListRow,
  Mailbox,
  RowIds,
  ServerFindings,
} from './lists.ts';
import type {
  Account,
  Address,
  FolderRole,
  MailAction,
  MailEvent,
  MailFolder,
  MessageDetails,
  NewMail,
  ReadableMessage,
} from './mail.ts';
import type {
  DemoServerMode,
  OutboxAction,
  OutboxAlert,
  OutboxEvent,
  OutboxHistory,
  OutboxMessage,
  OutgoingFile,
  OutgoingMessage,
} from './outbox.ts';
import type { PictureAnswer } from './pictures.ts';
import type { NewAccount, OwnAccount, Settings, SignInProblem } from './settings.ts';
import type { Sender } from './writing.ts';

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

/** One of the user's own accounts, with its password. This goes to the engine and nowhere else. */
export interface AccountSetup extends OwnAccount {
  password: string;
}

/** The settings that change what the engine does. */
export type EngineSettings = Pick<
  Settings,
  'checkEvery' | 'allowsDeletingForever' | 'loadsPictures' | 'picturesFrom'
>;

/** What each new engine process is told first. */
export interface EngineSetup {
  /** For the mail of these accounts, and nothing else is in it. */
  directory: string;
  /** Null for the demo. */
  accounts: AccountSetup[] | null;
  settings: EngineSettings;
  /** Those that have a window, which can outlive the process before. */
  openDrafts: number[];
}

export interface EngineRequests {
  /** Once for each process. Everything about mail waits for it. */
  begin: { params: EngineSetup; result: null };
  changeSettings: { params: EngineSettings; result: null };
  /** Adds one of the user's own accounts, or gives it what has changed. */
  saveAccount: { params: AccountSetup; result: null };
  /** Deletes its mail here. Refused while the outbox has messages of it. */
  removeAccount: { params: { account: string }; result: null };
  /** Signs in to both servers and changes nothing. Empty when both work. */
  trySignIn: { params: NewAccount & { password: string }; result: SignInProblem[] };
  /** Each finished line arrives as a notice too. */
  checkAccount: { params: { account: string }; result: AccountCheckReport };
  stopAccountCheck: { params: null; result: null };
  checkDisk: { params: { directory: string }; result: DiskCheck };
  accounts: { params: null; result: Account[] };
  /** All that the user can write from: each address of these accounts, the usual one first. */
  senders: { params: null; result: Sender[] };
  folders: { params: { account: string }; result: MailFolder[] };
  message: { params: { id: number }; result: MessageDetails | null };
  act: {
    params: { account: string; folder: string; ids: number[]; action: MailAction };
    result: string;
  };
  undo: { params: { id: string }; result: boolean };
  createFolder: { params: { account: string; path: string }; result: string };
  list: { params: ListQuery; result: RowIds[] };
  rows: { params: { rows: number[][] }; result: ListRow[] };
  placesToFile: { params: { mailbox: Mailbox; ids: number[] }; result: FilingPlace[] };
  conversation: { params: { mailbox: Mailbox; ids: number[] }; result: ConversationMessage[] };
  countFlagged: { params: null; result: number };
  /** The unread messages in the Inboxes of all accounts. */
  countUnread: { params: null; result: number };
  searchServers: { params: Mailbox & { text: string }; result: ServerFindings };
  stopServerSearch: { params: null; result: null };
  renameFolder: { params: { account: string; path: string; newPath: string }; result: string };
  lookIntoFolder: { params: { account: string; path: string }; result: FolderContents };
  deleteFolder: {
    params: { account: string; path: string; contents: FolderContents };
    result: null;
  };
  checkNow: { params: { account: string }; result: null };
  networkReturned: { params: null; result: null };
  readMessage: { params: { id: number }; result: ReadableMessage };
  source: { params: { id: number }; result: string };
  loadPictures: {
    params: { id: number; addresses: string[]; isAsked: boolean };
    result: PictureAnswer;
  };
  /** One attachment, or all of them. */
  attachments: { params: { id: number; index: number | null }; result: AttachmentFile[] };
  drafts: { params: null; result: DraftSummary[] };
  makeDraft: { params: { account: string }; result: Draft };
  /** Starts one from a message. */
  answer: { params: { kind: AnswerKind; id: number }; result: StartedDraft };
  /** For a message in the folder for drafts. */
  openDraft: { params: { id: number }; result: Draft };
  /** From here on `id` is that of a draft. */
  readDraft: { params: { id: number }; result: Draft };
  saveDraft: { params: { id: number; fields: DraftFields }; result: null };
  addDraftFile: { params: { id: number; file: OutgoingFile; key: string }; result: number };
  removeDraftFile: { params: { id: number; fileId: number }; result: null };
  /** Makes one with all of this in it. It is not thrown away when nothing in it is changed. */
  addDraft: { params: { fields: DraftFields; files: OutgoingFile[] }; result: Draft };
  closeDraft: { params: { id: number }; result: null };
  discardDraft: { params: { id: number }; result: null };
  /** Resolves with the id in the outbox. The message goes after `delay` milliseconds. */
  sendDraft: { params: { id: number; delay: number }; result: number };
  /** The same at a time that the user chose. */
  sendDraftLater: { params: { id: number; at: number }; result: number };
  /** The likeliest people whom the user may mean, from the mail of these accounts only. */
  suggestPeople: { params: { typed: string }; result: Address[] };
  forgetPerson: { params: { address: string }; result: null };
  resetDemo: { params: null; result: null };

  /** What is not sent, what needs the user, and what was sent in the last 30 days. */
  outbox: { params: null; result: OutboxMessage[] };
  sendingHistory: { params: { id: number }; result: OutboxHistory | null };
  /** Resolves with the id of the draft that `edit` makes. */
  actOnSending: { params: { id: number; action: OutboxAction }; result: number | null };
  sendLater: { params: { id: number; at: number }; result: null };
  /**
   * Starts nothing new and waits for what is being sent, up to the limit in milliseconds. Resolves
   * with what is still not sent.
   */
  finishSending: { params: { limit: number }; result: OutboxMessage[] };
  resumeSending: { params: null; result: null };
  changeDemoServers: { params: { mode: DemoServerMode }; result: null };
  /** Saves everything and closes the databases. The engine answers nothing after this. */
  stop: { params: null; result: null };
  /** Only in builds for the whole-app tests: starts or stops a demo account's server. */
  setDemoServer: { params: { account: string; isRunning: boolean }; result: DemoServer };
  /** The same for these: hands in a message as a window for writing does. */
  testSend: { params: { message: OutgoingMessage; undoFor: number }; result: number };
  /** Makes something go wrong with the next messages, one fault for each connection. */
  testFaults: { params: { account: string; faults: SmtpFault[][] }; result: null };
  /** What a demo account's server took. */
  testTaken: { params: { account: string }; result: { to: string[]; source: string }[] };
  /** Moves the clock of the engine forward. */
  testSkip: { params: { milliseconds: number }; result: null };
}

export type EngineMethod = keyof EngineRequests;

export type EngineRequest = {
  [M in EngineMethod]: { id: number; method: M; params: EngineRequests[M]['params'] };
}[EngineMethod];

export type EngineReply =
  | { id: number; ok: true; result: EngineRequests[EngineMethod]['result'] }
  | { id: number; ok: false; error: string; code?: CallErrorCode; role?: FolderRole };

export type EngineNotice =
  | { event: MailEvent }
  | { checked: AccountCheckLine }
  | { outbox: OutboxEvent }
  /** Once each time that the user has to know something about a message. */
  | { alert: OutboxAlert; message: OutboxMessage }
  /** Once for all messages that went later than the user had chosen. */
  | { missed: OutboxMessage[] }
  | { newMail: NewMail };
