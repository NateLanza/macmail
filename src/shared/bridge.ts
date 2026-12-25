import type { CallFailure } from './callError.ts';
import type { ChosenCommand, CommandName, MenuState, TextEdit } from './commands.ts';
import type {
  Account,
  MailAction,
  MailEvent,
  MailFolder,
  MessageDetails,
  MessagePage,
  ReadableMessage,
  SearchQuery,
  SearchResults,
} from './mail.ts';
import type { CheckId, CheckResult } from './selfTest.ts';

/**
 * What the main window can ask for. The main process checks every argument. A call that fails
 * rejects with a `CallFailure`, which has a `code`.
 */
export interface MailCalls {
  accounts(): Promise<Account[]>;
  folders(account: string): Promise<MailFolder[]>;
  /** Newest first, at most 1,000 rows. */
  page(account: string, folder: string, offset: number, limit: number): Promise<MessagePage>;
  /** The ids of a whole folder, in the order of `page`. */
  messageIds(account: string, folder: string): Promise<number[]>;
  /** Null when the message is gone. */
  message(id: number): Promise<MessageDetails | null>;
  search(query: SearchQuery): Promise<SearchResults>;
  /** For at most 10,000 messages. Resolves with an id for `undo`. */
  act(account: string, folder: string, ids: number[], action: MailAction): Promise<string>;
  /** False when it cannot be undone any more. */
  undo(id: string): Promise<boolean>;
  /** Resolves with the folder's path. */
  createFolder(account: string, path: string): Promise<string>;
  /** Resolves when the check has ended, also when the account could not be reached. */
  checkNow(account: string): Promise<void>;
  /** Connects anew at once, without waiting for the next try. */
  networkReturned(): Promise<void>;

  /** Downloads the message first if it has to. `frameMessage` in the renderer shows the answer. */
  readMessage(id: number): Promise<ReadableMessage>;
  /** The whole message as it was sent. */
  source(id: number): Promise<string>;
  /**
   * Hands a cleaned message to the main process and gives back the address that the frame has to
   * load. It holds until this window shows another message.
   */
  showMessage(kind: MessageKind, html: string): Promise<string>;

  /** Asks where to save it. False when the user cancelled. */
  saveAttachment(id: number, index: number): Promise<boolean>;
  /** Asks for a folder. */
  saveAllAttachments(id: number): Promise<boolean>;
  /** Shows it with Quick Look, on a Mac. */
  previewAttachment(id: number, index: number): Promise<void>;

  setMenuState(state: MenuState): Promise<void>;
  /** Opens the menu of a message at the pointer. Resolves with what was chosen, when it closes. */
  openMessageMenu(state: MenuState): Promise<CommandName | null>;
  /** Does what the Edit menu does, where the keyboard is: in a text field or in the message. */
  editText(edit: TextEdit): Promise<void>;
  /** The system's accent color, such as `#007aff`, or an empty text when it has none. */
  accentColor(): Promise<string>;
}

/** `text` follows the light or dark setting of the system. `html` is always on white. */
export type MessageKind = 'html' | 'text';

/** Each takes a function to call, and gives back one that stops it. */
export interface MailEvents {
  onMailEvent(listener: (event: MailEvent) => void): () => void;
  /** A menu command. */
  onCommand(listener: (command: ChosenCommand) => void): () => void;
  /** The true address of the link under the pointer in a message, or an empty text. */
  onLinkTarget(listener: (address: string) => void): () => void;
}

/** `window.macmail` in the main window. A window has no other access to anything. */
export type Bridge = MailCalls & MailEvents;

/** `window.macmail` in the window that checks this Mac. */
export interface SelfTestCalls {
  version(): Promise<string>;
  runCheck(id: CheckId): Promise<CheckResult>;
  copyResults(): Promise<void>;
}

/** Each page has its own calls, and the main process refuses those of the other. */
export const pages = { main: 'index.html', selfTest: 'self-test.html' } as const;

export const mailCallNames = [
  'accounts',
  'folders',
  'page',
  'messageIds',
  'message',
  'search',
  'act',
  'undo',
  'createFolder',
  'checkNow',
  'networkReturned',
  'readMessage',
  'source',
  'showMessage',
  'saveAttachment',
  'saveAllAttachments',
  'previewAttachment',
  'setMenuState',
  'openMessageMenu',
  'editText',
  'accentColor',
] as const satisfies readonly (keyof MailCalls)[];

export const selfTestCallNames = [
  'version',
  'runCheck',
  'copyResults',
] as const satisfies readonly (keyof SelfTestCalls)[];

/** The channel of a call is its name with this in front. */
export const callPrefix = 'call:';

export const eventChannels = {
  onMailEvent: 'event:mail',
  onCommand: 'event:command',
  onLinkTarget: 'event:link-target',
} as const satisfies Record<keyof MailEvents, string>;

/**
 * What the main process answers a call with. An error would lose its code on the way, and Electron
 * would add words of its own.
 */
export type CallAnswer = { ok: true; result: unknown } | { ok: false; failure: CallFailure };
