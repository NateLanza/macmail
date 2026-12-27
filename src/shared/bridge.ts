import type { AccountCheckLine, AccountCheckReport } from './accountCheck.ts';
import type { CallFailure } from './callError.ts';
import type { ChosenCommand, CommandName, MenuState, TextEdit } from './commands.ts';
import type { AnswerKind, DraftSummary } from './drafts.ts';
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
  MailAction,
  MailEvent,
  MailFolder,
  MessageDetails,
  NewMailTarget,
  ReadableMessage,
} from './mail.ts';
import type { OutboxAction, OutboxEvent, OutboxHistory, OutboxView } from './outbox.ts';
import type { PictureAnswer } from './pictures.ts';
import type { PrintedMessage } from './print.ts';
import type { CheckId, CheckResult } from './selfTest.ts';
import type {
  AccountDetails,
  NewAccount,
  ReadingSettings,
  SettingsChange,
  SettingsEvent,
  SettingsView,
  SignInProblem,
} from './settings.ts';
import type { Signatures } from './signatures.ts';
import type { WritingCalls, WritingEvents } from './writing.ts';

/**
 * What the main window can ask for. The main process checks every argument. A call that fails
 * rejects with a `CallFailure`, which has a `code`.
 */
export interface MailCalls {
  accounts(): Promise<Account[]>;
  folders(account: string): Promise<MailFolder[]>;
  /** Null when the message is gone. */
  message(id: number): Promise<MessageDetails | null>;
  /** For at most 10,000 messages. Resolves with an id for `undo`. */
  act(account: string, folder: string, ids: number[], action: MailAction): Promise<string>;
  /** False when it cannot be undone any more. */
  undo(id: string): Promise<boolean>;
  /** Resolves with the folder's path. */
  createFolder(account: string, path: string): Promise<string>;

  /** The rows of a list, newest first, as the messages that each of them stands for. */
  list(query: ListQuery): Promise<RowIds[]>;
  /** What at most 1,000 rows show. Those whose messages are all gone are left out. */
  rows(rows: number[][]): Promise<ListRow[]>;
  /** The folders to give to `act` for messages of a list. */
  placesToFile(mailbox: Mailbox, ids: number[]): Promise<FilingPlace[]>;
  /** The messages of a row, and those of the same conversation in Sent, oldest first. */
  conversation(mailbox: Mailbox, ids: number[]): Promise<ConversationMessage[]>;
  /** How many messages the mailbox of all flagged ones has. */
  countFlagged(): Promise<number>;
  /** Asks the servers for what `list` does not find. One search at a time, for all windows. */
  searchServers(mailbox: Mailbox, text: string): Promise<ServerFindings>;
  /** The answer of the search then comes soon, with what was found until now. */
  stopServerSearch(): Promise<void>;

  /** The next three need a connection. Resolves with the new path. */
  renameFolder(account: string, path: string, newPath: string): Promise<string>;
  /** What to ask the user about before deleting a folder. */
  lookIntoFolder(account: string, path: string): Promise<FolderContents>;
  /** Refused when the folder has got something since `lookIntoFolder`. No message is lost. */
  deleteFolder(account: string, path: string, contents: FolderContents): Promise<void>;
  /** Opens the menu of a folder or an account in the sidebar, like `openMessageMenu`. */
  openFolderMenu(state: MenuState): Promise<CommandName | null>;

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
   * load. It holds until this window has shown a number of others.
   */
  showMessage(kind: MessageKind, html: string): Promise<string>;
  /**
   * Loads these pictures of a message from the internet. Unless the user has asked for them now,
   * only where the settings allow it.
   */
  loadPictures(id: number, addresses: string[], isAsked: boolean): Promise<PictureAnswer>;
  /** From now on the pictures of this sender are loaded without asking. */
  allowPicturesFrom(address: string): Promise<void>;
  /** Resolves when the system's window for printing is closed. */
  printMessage(message: PrintedMessage): Promise<void>;

  /** Asks where to save it. False when the user cancelled. */
  saveAttachment(id: number, index: number): Promise<boolean>;
  /** Asks for a folder. */
  saveAllAttachments(id: number): Promise<boolean>;
  /** Shows it with Quick Look, on a Mac. */
  previewAttachment(id: number, index: number): Promise<void>;

  /**
   * Opens a window for a new message from this account. Without one, it is from the account that
   * the settings name for this.
   */
  newMessage(account: string | null): Promise<void>;
  /** The same for one that answers a message, passes it on or sends it again. */
  answerMessage(kind: AnswerKind, id: number): Promise<void>;
  /** The same for a message in the folder for drafts. */
  editMessage(id: number): Promise<void>;
  drafts(): Promise<DraftSummary[]>;
  /** The same for one of `drafts`. */
  editDraft(id: number): Promise<void>;

  setMenuState(state: MenuState): Promise<void>;
  /** Opens the menu of a message at the pointer. Resolves with what was chosen, when it closes. */
  openMessageMenu(state: MenuState): Promise<CommandName | null>;
  /** Does what the Edit menu does, where the keyboard is: in a text field or in the message. */
  editText(edit: TextEdit): Promise<void>;
  /** The system's accent color, such as `#007aff`, or an empty text when it has none. */
  accentColor(): Promise<string>;
  /** Opens the settings, at the password of an account when it is one of the user's own. */
  openSettings(account: string | null): Promise<void>;
  readingSettings(): Promise<ReadingSettings>;
  /** For the menu item, which changes the same setting as the settings window. */
  organize(isByConversation: boolean): Promise<void>;
}

/**
 * `text` follows the light or dark setting of the system. `html` is on white, and `dark` is HTML
 * whose colors were turned around for a dark window.
 */
export type MessageKind = 'html' | 'text' | 'dark';

/** Each takes a function to call, and gives back one that stops it. */
export interface MailEvents {
  onMailEvent(listener: (event: MailEvent) => void): () => void;
  /** A menu command. */
  onCommand(listener: (command: ChosenCommand) => void): () => void;
  /** The true address of the link under the pointer in a message, or an empty text. */
  onLinkTarget(listener: (address: string) => void): () => void;
  onReadingSettings(listener: (settings: ReadingSettings) => void): () => void;
  /** The user has clicked on a notification of new mail. */
  onNewMailChosen(listener: (target: NewMailTarget) => void): () => void;
}

/** What the main window can ask about messages that are sent. */
export interface OutboxCalls {
  outbox(): Promise<OutboxView>;
  /** Null when the message was taken back before anything was tried. */
  sendingHistory(id: number): Promise<OutboxHistory | null>;
  /** Rejects with `too-late` when the message has got further by now. */
  actOnSending(id: number, action: OutboxAction): Promise<void>;
  /** Another time for a message that waits. False when it does not wait any more. */
  sendLater(id: number, at: number): Promise<boolean>;
  /** While the app is about to quit: does not wait any longer for what is being sent. */
  skipFinishing(): Promise<void>;
}

export interface OutboxEvents {
  onOutboxEvent(listener: (event: OutboxEvent) => void): () => void;
}

/** `window.macmail` in the main window. A window has no other access to anything. */
export type Bridge = MailCalls & MailEvents & OutboxCalls & OutboxEvents;

/** `window.macmail` in the window that checks this Mac. */
export interface SelfTestCalls {
  version(): Promise<string>;
  runCheck(id: CheckId): Promise<CheckResult>;
  copyResults(): Promise<void>;
}

/** What the settings window can ask for. */
export interface SettingsCalls {
  settings(): Promise<SettingsView>;
  /** Saves at once. What is left out stays as it is. */
  changeSettings(change: SettingsChange): Promise<void>;
  /** Back to what a paste usually keeps. */
  resetPasting(): Promise<void>;
  signatures(): Promise<Signatures>;
  /** Saves all of them, with the addresses that they are chosen for. */
  changeSignatures(signatures: Signatures): Promise<void>;
  /** Whether the system gives links to a mail address to this app. */
  opensMailLinks(): Promise<boolean>;
  /** Asks the system for that. Resolves with whether it is so now. */
  takeMailLinks(): Promise<boolean>;
  /** Signs in to both servers first. Saved only when the answer is empty. */
  addAccount(account: NewAccount, password: string): Promise<SignInProblem[]>;
  /** The same. The password that is there stays when it is null. */
  changeAccount(
    id: string,
    details: AccountDetails,
    password: string | null,
  ): Promise<SignInProblem[]>;
  removeAccount(id: string): Promise<void>;
  /** Resolves at the end of the check. Each finished line arrives as an event before. */
  checkAccount(id: string): Promise<AccountCheckReport>;
  stopAccountCheck(): Promise<void>;
  /** Copies the report of the last check. */
  copyReport(): Promise<void>;
  /** Asks where to save what is on the clipboard. False when the user cancelled. */
  saveClipboard(): Promise<boolean>;
  /** Like `accentColor` in the main window. */
  accent(): Promise<string>;
}

export interface SettingsEvents {
  onSettingsEvent(listener: (event: SettingsEvent) => void): () => void;
  onCheckLine(listener: (line: AccountCheckLine) => void): () => void;
}

/** `window.macmail` in the settings window. */
export type SettingsBridge = SettingsCalls & SettingsEvents;

/**
 * Each page has its own calls, and the main process refuses those of the others. So no two calls
 * have the same name.
 */
export const pages = {
  main: 'index.html',
  selfTest: 'self-test.html',
  settings: 'settings.html',
  writing: 'writing.html',
} as const;

/** What is inside the frame of a writing window, in which its text is edited. */
export const writingFrame = 'writing-text.html';
/** What is inside the frame of the main window in which messages are measured. */
export const measuringFrame = 'measuring.html';

export const mailCallNames = [
  'accounts',
  'folders',
  'message',
  'act',
  'undo',
  'createFolder',
  'list',
  'rows',
  'placesToFile',
  'conversation',
  'countFlagged',
  'searchServers',
  'stopServerSearch',
  'renameFolder',
  'lookIntoFolder',
  'deleteFolder',
  'openFolderMenu',
  'checkNow',
  'networkReturned',
  'readMessage',
  'source',
  'showMessage',
  'loadPictures',
  'allowPicturesFrom',
  'printMessage',
  'saveAttachment',
  'saveAllAttachments',
  'previewAttachment',
  'newMessage',
  'answerMessage',
  'editMessage',
  'drafts',
  'editDraft',
  'setMenuState',
  'openMessageMenu',
  'editText',
  'accentColor',
  'openSettings',
  'readingSettings',
  'organize',
] as const satisfies readonly (keyof MailCalls)[];

export const outboxCallNames = [
  'outbox',
  'sendingHistory',
  'actOnSending',
  'sendLater',
  'skipFinishing',
] as const satisfies readonly (keyof OutboxCalls)[];

export const selfTestCallNames = [
  'version',
  'runCheck',
  'copyResults',
] as const satisfies readonly (keyof SelfTestCalls)[];

export const settingsCallNames = [
  'settings',
  'changeSettings',
  'resetPasting',
  'signatures',
  'changeSignatures',
  'opensMailLinks',
  'takeMailLinks',
  'addAccount',
  'changeAccount',
  'removeAccount',
  'checkAccount',
  'stopAccountCheck',
  'copyReport',
  'saveClipboard',
  'accent',
] as const satisfies readonly (keyof SettingsCalls)[];

export const writingCallNames = [
  'startWriting',
  'saveDraft',
  'addDraftFile',
  'removeDraftFile',
  'replaceDraft',
  'sendDraft',
  'sendDraftLater',
  'deleteDraft',
  'suggestPeople',
  'forgetPerson',
  'paste',
  'finishSaving',
  'writingAccent',
] as const satisfies readonly (keyof WritingCalls)[];

/** What a window hears about links in a message. */
export interface LinkTarget {
  /** Empty when a link was left, and null when the mouse has only moved. */
  address: string | null;
  /** Where in the window the mouse is. */
  x: number;
  y: number;
}

/** The channel of a call is its name with this in front. */
export const callPrefix = 'call:';

export const eventChannels = {
  onMailEvent: 'event:mail',
  onCommand: 'event:command',
  onLinkTarget: 'event:link-target',
  onReadingSettings: 'event:reading-settings',
  onNewMailChosen: 'event:new-mail-chosen',
  onOutboxEvent: 'event:outbox',
  onSettingsEvent: 'event:settings',
  onCheckLine: 'event:check-line',
  onWritingEvent: 'event:writing',
} as const satisfies Record<
  keyof (MailEvents & OutboxEvents & SettingsEvents & WritingEvents),
  string
>;

/**
 * What the main process answers a call with. An error would lose its code on the way, and Electron
 * would add words of its own.
 */
export type CallAnswer = { ok: true; result: unknown } | { ok: false; failure: CallFailure };
