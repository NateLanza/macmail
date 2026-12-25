import { randomBytes } from 'node:crypto';
import type { DraftFields } from '../shared/drafts.ts';
import type { OutboxMessage } from '../shared/outbox.ts';

const beginning = 'MacMail test message ';

/** What the account check writes. Each is short enough to stay on one line of a mail. */
export const testTexts = {
  message: 'MacMail sent this message to test the account, and deletes it at the end of the test.',
  draft: 'MacMail made this draft to test the account, and deletes it.',
  changedDraft: 'MacMail changed this draft to test the account, and deletes it.',
} as const;

/** With a word that no other message has. */
export const newTestSubject = () => beginning + randomBytes(16).toString('hex');

export const isTestSubject = (subject: string) =>
  subject.startsWith(beginning) && /^[\da-f]{32}$/.test(subject.slice(beginning.length));

/** Whether a draft was made by the account check, also of a message that it took back. */
export const isTestDraft = ({ subject, text }: Pick<DraftFields, 'subject' | 'text'>) =>
  isTestSubject(subject) && (Object.values(testTexts) as string[]).includes(text);

/**
 * The same for a message on a server, which may have changed all that tells the app's own drafts.
 * The word in the subject is random, and what the draft says has to be there too.
 */
export function isTestDraftCopy(source: Uint8Array, subject: string): boolean {
  const text = Buffer.from(source).toString('latin1');
  const subjects = readTestHeaders(source).get('subject');
  return (
    isTestSubject(subject) &&
    subjects?.length === 1 &&
    subjects[0] === subject &&
    [testTexts.draft, testTexts.changedDraft].some((one) => text.includes(one))
  );
}

/** What is compared, by its name in lower case. */
export const testHeaders = ['subject', 'message-id', 'x-google-original-message-id'];

/**
 * Whether a message, or its headers alone, are those of the test message that was sent. The subject
 * and the Message-ID have to be right. Gmail can replace the ID and then keeps ours beside it.
 */
export function isTestCopy(
  source: Uint8Array,
  { subject, messageId }: Pick<OutboxMessage, 'subject' | 'messageId'>,
): boolean {
  const headers = readTestHeaders(source);
  const [subjects, ids, originals] = testHeaders.map((name) => headers.get(name) ?? []);
  return (
    subjects?.length === 1 &&
    subjects[0] === subject &&
    (ids?.includes(messageId) === true || originals?.includes(messageId) === true)
  );
}

export function readTestHeaders(source: Uint8Array): Map<string, string[]> {
  const [head = ''] = Buffer.from(source)
    .toString('latin1')
    .split(/\r?\n\r?\n/, 1);
  const found = new Map<string, string[]>();
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const [, name = '', value = ''] = /^([^:\s]+)\s*:\s*(.*?)\s*$/.exec(line) ?? [];
    const key = name.toLowerCase();
    if (testHeaders.includes(key)) found.set(key, [...(found.get(key) ?? []), value]);
  }
  return found;
}
