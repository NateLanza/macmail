/** What windows know about mail, as plain data that can be sent between processes. */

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
