import type { FolderRole } from './mail.ts';

/** What a window can tell apart when a call fails. */
export type CallErrorCode =
  /** The account has no folder for that. `role` says which, and a window can offer to create one. */
  | 'missing-folder'
  | 'no-such-folder'
  /** Only messages in Trash and Junk can be deleted forever. */
  | 'not-in-trash'
  /** Deleting forever is turned off in the settings for the user's own accounts. */
  | 'deleting-forever-off'
  | 'folder-not-created'
  | 'folder-not-renamed'
  | 'folder-not-deleted'
  /** The app or the server needs the folder as it is. */
  | 'folder-fixed'
  /** The servers could not be asked. */
  | 'not-searched'
  | 'message-gone'
  /** There is no connection, or the server gave no answer. */
  | 'not-downloaded'
  /** The message is damaged. Its source can still be shown. */
  | 'unreadable-message'
  | 'attachment-not-saved'
  | 'account-not-running'
  /** The message cannot be sent as it is. Nothing of it was saved. */
  | 'unfit-message'
  /** The message could not be written to the disk, so it will not be sent. */
  | 'not-saved'
  /** What was asked does not fit the state the message is in by now: it is being sent, or was. */
  | 'too-late'
  | 'settings-not-saved'
  /** The password cannot be encrypted here, so it was not saved. */
  | 'no-secure-storage'
  /** There is an account with that address. */
  | 'account-exists'
  | 'no-such-account'
  /** The account cannot be removed while the outbox has messages of it. */
  | 'unsent-messages'
  /** The same while the server does not have a draft of it. */
  | 'uncopied-drafts'
  /** Only one account is checked at a time. */
  | 'check-running'
  /**
   * The background process stopped in the middle of the call, or is about to be started again after
   * it stopped several times. An `everything-changed` event says when it works.
   */
  | 'engine-stopped'
  | 'wrong-arguments'
  /** The call did not come from a page that may make it. */
  | 'not-allowed'
  /** Anything nobody expected. */
  | 'failed';

/** What a failed call rejects with in a window: a plain object, and no `Error`. */
export interface CallFailure {
  code: CallErrorCode;
  /** Can be shown to the user. */
  message: string;
  /** Only with `missing-folder`. */
  role?: FolderRole;
}

/** An error whose words are meant for the user. All others are replaced before a window sees them. */
export class CallError extends Error implements CallFailure {
  readonly code: CallErrorCode;
  declare readonly role?: FolderRole;

  constructor(code: CallErrorCode, message: string, role?: FolderRole) {
    super(message);
    this.code = code;
    if (role) this.role = role;
  }
}

/** Other errors can hold an address, a subject or a path, so nothing of them is passed on. */
export function describeFailure(error: unknown): CallFailure {
  if (!(error instanceof CallError)) {
    return { code: 'failed', message: 'Something went wrong in MacMail.' };
  }
  const { code, message, role } = error;
  return { code, message, ...(role ? { role } : {}) };
}
