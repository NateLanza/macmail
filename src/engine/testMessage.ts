import { randomBytes } from 'node:crypto';
import type { OutboxMessage } from '../shared/outbox.ts';

const beginning = 'MacMail test message ';

/** With a word that no other message has. */
export const newTestSubject = () => beginning + randomBytes(16).toString('hex');

export const isTestSubject = (subject: string) =>
  subject.startsWith(beginning) && /^[\da-f]{32}$/.test(subject.slice(beginning.length));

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
