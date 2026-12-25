/** What windows know about mail, as plain data that can be sent between processes. */

import type { DraftChange } from './drafts.ts';
import type { OutboxMessage } from './outbox.ts';

export const folderRoles = [
  'inbox',
  'all',
  'archive',
  'drafts',
  'sent',
  'junk',
  'trash',
  'flagged',
] as const;

export type FolderRole = (typeof folderRoles)[number];

export interface Address {
  name: string;
  address: string;
}

export interface MailFolder {
  path: string;
  /** The last part of the path. */
  name: string;
  /** What separates the parts of the path. Empty when the server has no folders in folders. */
  delimiter: string;
  role: FolderRole | null;
  /** False for a folder that only holds other folders, such as `[Gmail]`. */
  selectable: boolean;
  /** The server's counts, as of the last check. */
  total: number;
  unread: number;
}

/**
 * Where a role leads. Gmail has no archive folder: archived mail is whatever is only in All Mail,
 * so there `archive` means that folder.
 */
export function folderForRole<F extends Pick<MailFolder, 'role'>>(
  folders: readonly F[],
  role: FolderRole,
): F | undefined {
  const find = (wanted: FolderRole) => folders.find((folder) => folder.role === wanted);
  return find(role) ?? (role === 'archive' ? find('all') : undefined);
}

/** One line of a message list. */
export interface MessageSummary {
  id: number;
  subject: string;
  from: Address[];
  to: Address[];
  /** When the server received it, in milliseconds since 1970. */
  date: number;
  unread: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  hasAttachments: boolean;
  /** In bytes, attachments included. */
  size: number;
  /** What became of it, when this app has sent it. */
  sending?: OutboxMessage;
}

export interface MessagePage {
  /** How many of the folder's messages are in the cache. */
  total: number;
  messages: MessageSummary[];
}

export interface SearchQuery {
  /**
   * As typed. All words have to match, each the beginning of a word. Words in double quotes have to
   * stand together. `from:`, `to:` and `subject:` limit the word after them to that part.
   */
  text: string;
  /** All accounts when left out. */
  account?: string;
  /** A path. When left out, every folder but Trash and Junk. */
  folder?: string;
  /** Counts from the newest message found. */
  offset: number;
  limit: number;
}

export interface FoundMessage extends MessageSummary {
  account: string;
  /** The folders that hold it. */
  folders: string[];
}

export interface SearchResults {
  /** How many messages match in all. */
  total: number;
  messages: FoundMessage[];
}

export interface MessageDetails extends MessageSummary {
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
  /** The date the sender wrote in the message, which can be missing or wrong. */
  sentAt: number | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  /** The folders that hold it. */
  folders: string[];
  /** Whether the body is in the cache. */
  downloaded: boolean;
}

/** A message that has come into the Inbox of an account. */
export interface NewMessage {
  id: number;
  account: string;
  from: Address[];
  subject: string;
}

/** Messages that came in at a time and are unread, newest first. */
export interface NewMail {
  messages: NewMessage[];
  /** They came while the app was closed or had no connection. */
  isAfterGap: boolean;
}

/** What to go to for a notification: its message, or the newest that it is about. */
export type NewMailTarget = Pick<NewMessage, 'id' | 'account'>;

/** What a user can do with messages in the folder they are looking at. */
export type MailAction =
  | {
      type:
        | 'read'
        | 'unread'
        | 'flag'
        | 'unflag'
        | 'archive'
        | 'trash'
        | 'junk'
        | 'not-junk'
        /** Only in Trash and Junk. It cannot be undone. */
        | 'delete-forever';
    }
  | { type: 'move'; to: string };

export type AccountStatus =
  | { state: 'connecting' }
  | { state: 'checking' }
  | { state: 'up-to-date' }
  /** Counts headers and bodies together. `paused` means that the download limit is used up. */
  | { state: 'downloading'; done: number; total: number; paused: boolean }
  | { state: 'offline'; reason: string }
  /** Not tried again until someone says so. */
  | { state: 'sign-in-refused' };

export interface Account {
  id: string;
  /** What the user calls it. */
  name: string;
  address: string;
  /** All that the user writes from, in small letters and spelled as they are in sent mail. */
  aliases?: string[];
  status: AccountStatus;
}

export interface AttachmentInfo {
  /** Names it in calls. It stays the same for as long as the message exists. */
  index: number;
  /** Cleaned, so it is the name the file is saved under. */
  name: string;
  /** What the sender says it is, such as `application/pdf`. */
  type: string;
  /** In bytes. */
  size: number;
}

/** One message, taken apart. */
export interface ReadableMessage {
  id: number;
  /** As the sender wrote it, so it is not safe to show. Null when there is only plain text. */
  html: string | null;
  text: string;
  /** The pictures the HTML asks for with a `cid:` address, as `data:` addresses. */
  pictures: { cid: string; address: string }[];
  /** All other parts. */
  attachments: AttachmentInfo[];
  /** All headers as they were sent, one or more lines each. */
  headers: string;
}

export interface ChangedEvent {
  account: string;
  /** The paths of the folders whose messages or counts changed. */
  folders: string[];
}

/** The server did not make a change, so the messages are back where the server has them. */
export interface ChangeFailedEvent {
  account: string;
  action: MailAction['type'] | 'undo';
  /** Their ids. A message that is gone from the server may be gone here too. */
  messages: number[];
  reason: string;
}

export interface StatusEvent {
  account: string;
  status: AccountStatus;
}

/** What windows are told without asking. */
export type MailEvent =
  | ({ type: 'changed' } & ChangedEvent)
  | ({ type: 'status' } & StatusEvent)
  | ({ type: 'change-failed' } & ChangeFailedEvent)
  | ({ type: 'draft' } & DraftChange)
  /**
   * Everything has to be read again: the background process was started anew, or the demo mail was
   * reset. After a reset an id can stand for another message, so `sameIds` is false and what a
   * window remembers by id is no longer good.
   */
  | { type: 'everything-changed'; sameIds: boolean };
