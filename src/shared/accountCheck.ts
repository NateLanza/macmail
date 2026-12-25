/** What the account check does and reports. Nothing in it may tell whose account it was. */
import type { AccountKind } from './settings.ts';

export const accountCheckSteps = {
  'sign-in-to-read': 'Sign in to the server for reading',
  'sign-in-to-send': 'Sign in to the server for sending',
  encryption: 'Encryption',
  capabilities: 'What the server can do',
  roles: 'Folders that MacMail knows',
  sending: 'Send a message',
  arrival: 'Arrival in the Inbox',
  push: 'New mail is announced at once',
  'message-id': 'Message-ID is unchanged',
  'sent-copy': 'Copy in Sent',
  draft: 'Save, change and delete a draft',
  attachment: 'Attachment is unchanged',
  flag: 'Flag and remove the flag',
  read: 'Mark as read and as unread',
  archive: 'Archive',
  'move-back': 'Move back to the Inbox',
  junk: 'Junk and not junk',
  trash: 'Move to Trash',
  restore: 'Move from Trash to the Inbox',
  delete: 'Delete forever, with all copies',
} as const;

export type AccountCheckStep = keyof typeof accountCheckSteps;
export const accountCheckStepIds = Object.keys(accountCheckSteps) as AccountCheckStep[];

export interface AccountCheckLine {
  step: AccountCheckStep;
  result: 'passed' | 'failed' | 'not-run';
  /** In the app's own words. */
  detail: string;
  /** Null for a step that was not run. */
  milliseconds: number | null;
}

export interface AccountCheckReport {
  version: string;
  kind: AccountKind;
  /** One for each step, in their order. */
  lines: AccountCheckLine[];
  /** What is still on the server. */
  left: string;
}

export const checkResultLabels = {
  passed: 'Passed',
  failed: 'Failed',
  'not-run': 'Not run',
} as const satisfies Record<AccountCheckLine['result'], string>;

export const accountKindLabels = {
  gmail: 'Gmail',
  zoho: 'Zoho',
  other: 'Other',
} as const satisfies Record<AccountKind, string>;

export const seconds = (milliseconds: number) => `${(milliseconds / 1_000).toFixed(1)} s`;

export function formatAccountReport({ version, kind, lines, left }: AccountCheckReport): string {
  return [
    `${version}: account check`,
    `Type of account: ${accountKindLabels[kind]}`,
    '',
    ...lines.map(({ step, result, detail, milliseconds }) => {
      const time = milliseconds === null ? '' : ` (${seconds(milliseconds)})`;
      return `${checkResultLabels[result]}: ${accountCheckSteps[step]}${time}. ${detail}`.trim();
    }),
    '',
    left,
    '',
  ].join('\n');
}
