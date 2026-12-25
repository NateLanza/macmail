/** What a list of the main window can show, as plain data that can be sent between processes. */

import type { FolderRole, FoundMessage } from './mail.ts';

/**
 * Stands in the place of an account for all of them. The folder is then one of `combinedRoles`:
 * the mailbox that has the mail of all folders with that role. No account has this id.
 */
export const allAccounts = '*';

/** The mailboxes above the accounts, in their order. */
export const combinedRoles = ['inbox', 'flagged', 'drafts', 'sent'] as const satisfies FolderRole[];

export type CombinedRole = (typeof combinedRoles)[number];

export const listFilters = ['unread', 'flagged', 'attachments'] as const;

export type ListFilter = (typeof listFilters)[number];

export interface ListQuery {
  /** An account, or `allAccounts`. */
  account: string;
  /** A path, or for all accounts one of `combinedRoles`. */
  folder: string;
  /** What was typed, for a search. See `SearchQuery`. */
  text: string | null;
  /** A search in every folder of every account but Trash and Junk, and not in the folder. */
  isEverywhere: boolean;
  /** Messages that the servers have found, which belong to the search whatever it finds here. */
  found: number[];
  isByConversation: boolean;
  /** All of them have to be true for a row. */
  filters: ListFilter[];
  /** Messages whose rows stay although they no longer pass the filters. */
  kept: number[];
}

/** Which mailbox a list is of. */
export type Mailbox = Pick<ListQuery, 'account' | 'folder' | 'isEverywhere'>;

/**
 * The messages of one row, newest first: an id, or the ids of a conversation that has more than one
 * message in the list.
 */
export type RowIds = number | number[];

/**
 * What a row shows: its newest message, but with the people, the marks and the size of all. A row
 * goes by the id of that message.
 */
export interface ListRow extends FoundMessage {
  /** How many messages it stands for. */
  count: number;
}

/** Messages that can be filed with one call. */
export interface FilingPlace {
  account: string;
  folder: string;
  ids: number[];
}

/** What the server had in a folder when the user was asked about deleting it. */
export interface FolderContents {
  count: number;
  /** Every message that comes later has this number or a higher one. */
  uidNext: number;
  uidValidity: number;
}

/** How many results of one account are fetched from its server, the newest. */
export const mostFromServer = 200;

/** What the servers have found for a search. */
export interface ServerFindings {
  /** The ids of messages that the search here did not find. Their headers are downloaded now. */
  found: number[];
  /** The accounts that had more than was fetched. */
  cut: string[];
  /** The accounts that could not be asked, or not about everything, with the reason. */
  failures: { account: string; reason: string }[];
}

/** A message in the pane, among those of its conversation. */
export interface ConversationMessage extends FoundMessage {
  /** The folder it is filed from. */
  folder: string;
  /** It is from Sent, and what is done with the row does not touch it. */
  isContext: boolean;
}
