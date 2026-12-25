/** What the rest of the app knows about sending, as plain data that can be sent between processes. */
import type { Address } from './mail.ts';

export interface OutgoingFile {
  name: string;
  /** Such as `application/pdf`. Guessed from the name when empty. */
  type: string;
  content: Uint8Array;
  /** For a picture that the HTML shows with a `cid:` address: the part after `cid:`. */
  contentId: string | null;
}

/** A message as a writing window hands it in. */
export interface OutgoingMessage {
  account: string;
  from: Address;
  to: Address[];
  cc: Address[];
  /** They get the message, and nothing in it shows that. */
  bcc: Address[];
  subject: string;
  /** Null for a message of plain text only. */
  html: string | null;
  text: string;
  /** Message-IDs with their angle brackets. */
  inReplyTo: string | null;
  references: string[];
  files: OutgoingFile[];
}

export type OutboxState =
  /** Until `nextAt`: the time to undo, or send later. */
  | 'waiting'
  | 'sending'
  /** It did not work for a reason that can pass, and is tried again at `nextAt`. */
  | 'retrying'
  /** The server has said yes. */
  | 'accepted'
  /** And there is a copy in the Sent folder. */
  | 'confirmed'
  /** The server may have it, but its answer is missing. */
  | 'unclear'
  /** Somebody did not get it, and trying again would not help. `reason` says why. */
  | 'needs-attention'
  /** The user took it out of the outbox. Some may have got it before: see `recipients`. */
  | 'given-up';

/** A report has come back that says that the message did not reach somebody. */
export interface Bounce {
  /** When the app read the report. */
  at: number;
  /** What the server that gave up said, as far as the report has it. */
  words: string | null;
  /** Such as `5.1.1`. */
  status: string | null;
}

export interface OutboxRecipient extends Address {
  kind: 'to' | 'cc' | 'bcc';
  /** `open` means that the server has not taken the message for this one yet. */
  state: 'open' | 'accepted' | 'refused';
  /** What the server last said about this one, if it did not take it. */
  words: string | null;
  /** It can come after `accepted`, and changes no state. */
  bounce: Bounce | null;
}

export interface OutboxMessage {
  id: number;
  account: string;
  messageId: string;
  from: Address;
  subject: string;
  /** Each address once. */
  recipients: OutboxRecipient[];
  state: OutboxState;
  /** When the user pressed Send. */
  savedAt: number;
  /** When it goes or is tried again. Null when no time is set. */
  nextAt: number | null;
  /** Why it is not sent yet: the server's own words, or the app's if the server gave none. */
  reason: string | null;
  /** The account's sign-in was refused. The message goes when the sign-in is repeated. */
  isSignInRefused: boolean;
  /** Only for `unclear`: nothing more can be found out, so the user has to say what to do. */
  needsAnswer: boolean;
  acceptedAt: number | null;
  confirmedAt: number | null;
  /** When a report came back that does not say whom the message did not reach. */
  bouncedAt: number | null;
}

/** How far an attempt came. After `handed-over` the server could have the message. */
export type AttemptStage =
  'connecting' | 'signing-in' | 'addressing' | 'body' | 'handed-over' | 'answered';

export interface AttemptRecipient {
  address: string;
  /** Null when the server was not asked or gave no answer. */
  answer: 'taken' | 'refused' | 'later' | null;
  words: string | null;
}

export interface OutboxAttempt {
  startedAt: number;
  /** Null while it goes on. */
  endedAt: number | null;
  reached: AttemptStage;
  /** Null while it goes on. `unclear` can become `accepted` when a copy is found. */
  result: 'accepted' | 'refused' | 'failed' | 'unclear' | null;
  recipients: AttemptRecipient[];
  /** The server's words, or the app's if the server gave none. */
  words: string | null;
}

export interface OutboxHistory {
  message: OutboxMessage;
  /** Oldest first. */
  attempts: OutboxAttempt[];
}

export interface OutboxChange {
  account: string;
  id: number;
  /** Null when the message was taken back before anything was tried, so that nothing is left. */
  message: OutboxMessage | null;
}
