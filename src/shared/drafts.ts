/** What windows know about drafts, as plain data that can be sent between processes. */
import type { Address } from './mail.ts';
import type { OutgoingFile, OutgoingMessage } from './outbox.ts';

/**
 * What a writing window saves in one go. A recipient that is not finished is an address without a
 * name, exactly as it was typed. The HTML can come from another mail program, so a window has to
 * clean it before it shows it.
 */
export type DraftFields = Omit<OutgoingMessage, 'files'>;

export interface DraftFile extends OutgoingFile {
  /** For removing it again. */
  id: number;
}

export interface Draft {
  id: number;
  fields: DraftFields;
  /** In the order in which they were added. */
  files: DraftFile[];
}

/** One line of a list of drafts. */
export interface DraftSummary {
  id: number;
  account: string;
  subject: string;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  changedAt: number;
  /** Whether the server has it as it is now. */
  isCopied: boolean;
  /** Whether the folder for drafts shows it, as it is now or as it was before. */
  isInFolder: boolean;
  /** Whether it has a window. After a crash: whether it had one, so that it can be opened again. */
  isOpen: boolean;
}

export interface DraftChange {
  account: string;
  id: number;
  /** Null when it is gone: sent, discarded, or deleted in another mail program. */
  draft: DraftSummary | null;
}

/** `again` makes a new message of one that was sent. */
export type AnswerKind = 'reply' | 'reply-all' | 'forward' | 'again';

/** What a window needs of the original to quote it. Only a window can clean the HTML. */
export interface Quote {
  /** Null when there is only plain text. */
  html: string | null;
  text: string;
  /** Null when the message does not say. */
  from: Address | null;
  date: number | null;
  subject: string;
  to: Address[];
  cc: Address[];
}

export interface StartedDraft {
  draft: Draft;
  /** Null for `again`, where the draft has the whole message. */
  quote: Quote | null;
}
