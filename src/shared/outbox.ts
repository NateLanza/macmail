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
  /** The time that the user chose with Send Later. Only there when they did. */
  plannedAt?: number;
  /** Why it is not sent yet: the server's own words, or the app's if the server gave none. */
  reason: string | null;
  /** The account's sign-in was refused. The message goes when the sign-in is repeated. */
  isSignInRefused: boolean;
  /** Only for `unclear`: nothing more can be found out, so the user has to say what to do. */
  needsAnswer: boolean;
  /**
   * Only there when it is so: the answer to an attempt is missing, and nothing has shown since that
   * it did not arrive. So somebody who counts as without the message can have it.
   */
  mayHaveArrived?: true;
  acceptedAt: number | null;
  confirmedAt: number | null;
  /** When a report came back that does not say whom the message did not reach. */
  bouncedAt: number | null;
  /** A report has come back that the user has not looked at. */
  hasNewBounce: boolean;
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

/** For how long the Outbox shows what was sent. */
export const sentShownFor = 30 * 24 * 60 * 60_000;

/** What the user can do with a message in the outbox. */
export const outboxActions = [
  /** Also for one that could not be sent to everybody: the others are tried again. */
  'send-now',
  /** Takes it back and opens it as a draft. This is what undo does too. */
  'edit',
  'delete',
  /** The two answers for one that may have arrived. */
  'send-again',
  'mark-as-sent',
  /** The report about it was seen. */
  'look',
] as const;
export type OutboxAction = (typeof outboxActions)[number];

/** Not sent to everybody yet. Such a message stays in the outbox. */
export const isUnsent = ({ state }: Pick<OutboxMessage, 'state'>) =>
  !['accepted', 'confirmed', 'given-up'].includes(state);

/** The user wants it to go later, and that time has not come. */
export const isForLater = ({ state, plannedAt }: OutboxMessage) =>
  state === 'waiting' && plannedAt !== undefined;

/** Without the user nothing more happens, or it did not arrive and the user may not know. */
export const needsUser = (message: OutboxMessage) =>
  message.state === 'needs-attention' || message.needsAnswer || message.hasNewBounce;

/** Whether a report came back that it did not reach somebody. */
export const hasBounced = ({ bouncedAt, recipients }: OutboxMessage) =>
  bouncedAt !== null || recipients.some(({ bounce }) => bounce);

/** Whom a report names. It can be nobody, although one came back. */
export const undelivered = ({ recipients }: OutboxMessage) =>
  recipients.filter(({ bounce }) => bounce);

/** What the user is told once, also while no window is open. */
export type OutboxAlert = 'late' | 'needs-attention' | 'needs-answer' | 'bounced';

/** What windows hear without asking. */
export type OutboxEvent =
  | ({ type: 'changed' } & OutboxChange)
  /** Bring this message into view. */
  | { type: 'show'; id: number }
  /** The app is about to quit and waits for what is being sent. */
  | { type: 'finishing'; isFinishing: boolean }
  | { type: 'demo-servers'; mode: DemoServerMode | null };

/** All that a window has to know when it opens. */
export interface OutboxView {
  /** What is not sent, what needs the user, and what was sent in the last 30 days. */
  messages: OutboxMessage[];
  isFinishing: boolean;
  /** Null when the demo is not shown. */
  demoServers: DemoServerMode | null;
}

/** What the servers of the demo do with mail that is sent. */
export const demoServerModes = {
  working: 'Working',
  offline: 'Offline',
  refuse: 'Refuse Messages',
  'no-answer': 'No Answer',
  drop: 'Drop the Connection After a Message',
} as const;
export type DemoServerMode = keyof typeof demoServerModes;
