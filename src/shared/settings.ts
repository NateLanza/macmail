/** The settings and the user's own accounts, as plain data that can be sent between processes. */
import { isAddress } from './address.ts';
import type { Account, Address } from './mail.ts';
import type { PastingChoices } from './pasting.ts';

export interface Settings {
  /** Whether the app shows the demo accounts, and not the user's own. */
  showsDemo: boolean;
  /** Seconds between two checks for mail. */
  checkEvery: number;
  /** How many seconds a message waits after Send, so that sending can be undone. */
  undoSending: number;
  /** For the user's own accounts. In the demo it is always allowed. */
  allowsDeletingForever: boolean;
  pasting: PastingChoices;
  /** The id of the account for new messages while none is shown. Without it, it is the first one. */
  newMessagesFrom?: string;
  /** Whether spelling is checked while the user types. It is, unless they turned it off. */
  checksSpelling?: boolean;
  /** Whether pictures from the internet are loaded without asking. They are not, usually. */
  loadsPictures?: boolean;
  /** The senders whose pictures are loaded without asking, by their addresses in small letters. */
  picturesFrom?: string[];
  /** When a message that is open counts as read. After a second, unless they chose otherwise. */
  marksRead?: MarksRead;
  /** Whether the messages of a conversation are one row. They are, unless the user turned it off. */
  isByConversation?: boolean;
  /** The accounts whose new mail has notifications: all, unless they chose otherwise, or by ids. */
  notifiesAbout?: 'all' | 'none' | string[];
  /** Whether the Dock shows how many messages are unread. It does, unless they turned it off. */
  showsUnreadCount?: boolean;
}

/** `by-hand` is only when the user says so. */
export const marksReadChoices = ['at-once', 'after-a-second', 'by-hand'] as const;
export type MarksRead = (typeof marksReadChoices)[number];

/** What the main window has to know of the settings. */
export type ReadingSettings = Required<Pick<Settings, 'marksRead' | 'isByConversation'>>;

export const readingSettings = (settings: Settings): ReadingSettings => ({
  marksRead: settings.marksRead ?? 'after-a-second',
  isByConversation: settings.isByConversation ?? true,
});

export const mostPictureSenders = 1_000;

/** In seconds. */
export const settingLimits = {
  checkEvery: { least: 15, most: 600 },
  undoSending: { least: 0, most: 60 },
} as const;

/** What the settings window can change. */
export type SettingsChange = Partial<Omit<Settings, 'pasting'>> & {
  pasting?: Partial<PastingChoices>;
};

export const accountKinds = ['gmail', 'zoho', 'other'] as const;
export type AccountKind = (typeof accountKinds)[number];

export const encryptions = ['immediate', 'starttls', 'none'] as const;

export interface MailServer {
  host: string;
  port: number;
  /**
   * `immediate` is TLS from the first byte. With `starttls` nothing is sent unless the server
   * begins TLS when asked. `none` is only for a server on this computer.
   */
  encryption: (typeof encryptions)[number];
}

/** What the user can change about an account later. */
export interface AccountDetails {
  /** What the user calls the account. Nobody else sees it. */
  name: string;
  /** The user's own name, which recipients see. Empty when they gave none. */
  senderName: string;
  /** More addresses that the user writes from with this account. */
  otherAddresses?: Address[];
  /** For reading mail. */
  incoming: MailServer;
  /** For sending mail. */
  outgoing: MailServer;
}

export const mostOtherAddresses = 50;

/** Why these cannot be the other addresses of an account. Empty when they can. */
export function whyNotAddresses(own: string, others: readonly Address[]): string {
  const known = new Set([own.toLowerCase()]);
  for (const { name, address } of others) {
    if (!isAddress(address)) return `“${address}” is not a single mail address.`;
    if (/\p{Cc}/u.test(name)) return `The name for ${address} has a sign that it cannot have.`;
    if (known.has(address.toLowerCase())) return `${address} is there twice.`;
    known.add(address.toLowerCase());
  }
  if (others.length > mostOtherAddresses) {
    return `An account can have ${mostOtherAddresses} other addresses at most.`;
  }
  return '';
}

/** The address is also the name for the sign-in. */
export interface NewAccount extends AccountDetails {
  kind: AccountKind;
  address: string;
}

/** One of the user's own accounts. Its password is never part of it. */
export interface OwnAccount extends NewAccount {
  id: string;
}

export interface ListedAccount extends Account {
  /** Null for a demo account, which cannot be changed. */
  own: OwnAccount | null;
}

/** What the settings window shows. */
export interface SettingsView {
  settings: Settings;
  /** Those that the app shows now. */
  accounts: ListedAccount[];
  /** How many accounts of the user are kept, also while the demo is shown. */
  ownCount: number;
}

export type SignInProblemKind =
  | 'not-reached'
  | 'no-encryption'
  | 'wrong-password'
  /** This version does not connect to that host. */
  | 'refused-by-version';

/** Why the app could not sign in to one of the two servers of an account. */
export interface SignInProblem {
  server: 'incoming' | 'outgoing';
  kind: SignInProblemKind;
  /** Can be shown to the user. */
  message: string;
}

/** What the settings window is told without asking. */
export type SettingsEvent =
  /** Settings or accounts have changed, or the state of an account. */
  | { type: 'changed' }
  /** The user wants to give this account another password. */
  | { type: 'ask-password'; account: string }
  /** From the menu, for the text of a signature. */
  | { type: 'edit'; edit: 'undo' | 'redo' };
