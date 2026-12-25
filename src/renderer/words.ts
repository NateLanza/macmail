import type {
  Account,
  AccountStatus,
  Address,
  ChangeFailedEvent,
  MailAction,
} from '../shared/mail.ts';

const dayNumber = (time: number) => {
  const date = new Date(time);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
};

/** As Apple Mail writes it: the time today, "Yesterday", the weekday for a week, then the date. */
export function listDate(time: number, now: number, locale?: string): string {
  const days = dayNumber(now) - dayNumber(time);
  const date = new Date(time);
  if (days === 0) return date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return date.toLocaleDateString(locale, { weekday: 'long' });
  return date.toLocaleDateString(locale, { dateStyle: 'short' });
}

export const fullDate = (time: number, locale?: string) =>
  new Date(time).toLocaleString(locale, { dateStyle: 'long', timeStyle: 'short' });

/** As the Finder counts: 1 KB is 1,000 bytes. */
export function fileSize(bytes: number, locale?: string): string {
  if (bytes < 1_000) return bytes === 1 ? '1 byte' : `${bytes} bytes`;
  const units = ['KB', 'MB', 'GB'];
  let size = bytes / 1_000;
  let unit = 0;
  while (size >= 999.5 && unit < units.length - 1) {
    size /= 1_000;
    unit += 1;
  }
  const digits = unit > 0 && size < 100 ? 1 : 0;
  return `${size.toLocaleString(locale, { maximumFractionDigits: digits })} ${units[unit]}`;
}

export const number = (count: number) => count.toLocaleString();

export const messages = (count: number) =>
  count === 1 ? '1 message' : `${number(count)} messages`;

/** A long text would take time to lay out and is cut off in a line anyway. */
export const oneLine = (text: string) => text.slice(0, 500).replace(/[\s\p{Cc}]+/gu, ' ');

export const subjectOf = (subject: string) => (subject.trim() ? oneLine(subject) : '(No Subject)');

export const nameOf = ({ name, address }: Address) => oneLine(name.trim() || address);

/**
 * For a name inside a sentence of ours. Signs that change the writing direction end with the name,
 * so that they do not turn the rest of the sentence around.
 */
export const inside = (name: string) =>
  /[\u0590-\u08ff\u200e\u200f\u202a-\u202e\u2066-\u2069\ufb1d-\ufefc]/.test(name)
    ? `\u2068${oneLine(name)}\u2069`
    : oneLine(name);

/** What was done, for the notice. `folder` is the name of the folder of a move. */
export function whatWasDone(action: MailAction['type'], count: number, folder: string): string {
  const many = messages(count);
  switch (action) {
    case 'archive':
      return `Archived ${many}`;
    case 'trash':
      return `Moved ${many} to Trash`;
    case 'junk':
      return `Moved ${many} to Junk`;
    case 'not-junk':
      return `Moved ${many} to the Inbox`;
    case 'move':
      return `Moved ${many} to ${inside(folder)}`;
    case 'read':
      return `Marked ${many} as read`;
    case 'unread':
      return `Marked ${many} as unread`;
    case 'flag':
      return `Flagged ${many}`;
    case 'unflag':
      return `Removed the flag from ${many}`;
    case 'delete-forever':
      return `Deleted ${many} forever`;
  }
}

const refused: Record<ChangeFailedEvent['action'], (many: string) => string> = {
  archive: (many) => `${many} could not be archived`,
  trash: (many) => `${many} could not be moved to Trash`,
  junk: (many) => `${many} could not be moved to Junk`,
  'not-junk': (many) => `${many} could not be moved to the Inbox`,
  move: (many) => `${many} could not be moved`,
  read: (many) => `${many} could not be marked as read`,
  unread: (many) => `${many} could not be marked as unread`,
  flag: (many) => `${many} could not be flagged`,
  unflag: (many) => `The flag could not be removed from ${many}`,
  'delete-forever': (many) => `${many} could not be deleted`,
  undo: (many) => `The change to ${many} could not be undone`,
};

export const whatFailed = (
  { action, reason }: Pick<ChangeFailedEvent, 'action' | 'reason'>,
  count: number,
  account: string,
) => `${refused[action](messages(count))} in ${inside(account)}. ${reason}`;

/** What stands under an account's name. Nothing when all is as it should be. */
export function statusText(status: AccountStatus): string {
  switch (status.state) {
    case 'connecting':
      return 'Connecting…';
    case 'offline':
      return 'Offline';
    case 'sign-in-refused':
      return 'Sign-in refused';
    case 'downloading': {
      const progress = `${number(status.done)} of ${number(status.total)}`;
      return status.paused ? `Paused at ${progress}` : `Downloading ${progress}`;
    }
    default:
      return '';
  }
}

/** The same with its reason, for the pointer and for screen readers. */
export function statusDetails(status: AccountStatus): string {
  if (status.state === 'offline') return `Offline. ${status.reason}`;
  if (status.state === 'sign-in-refused') return 'The server refused the name or password.';
  if (status.state === 'downloading' && status.paused) {
    return 'The limit for downloads is used up. It goes on by itself.';
  }
  return statusText(status);
}

export const accountName = (accounts: readonly Account[], id: string) =>
  accounts.find((account) => account.id === id)?.name ?? '';
