import { randomUUID } from 'node:crypto';
import MailComposer from 'nodemailer/lib/mail-composer';
import MimeNode from 'nodemailer/lib/mime-node';
import { CallError } from '../../shared/callError.ts';
import type { Address } from '../../shared/mail.ts';
import type { OutboxRecipient, OutgoingFile, OutgoingMessage } from '../../shared/outbox.ts';

/** Our own mark in each message, for finding it again where a server replaces the Message-ID. */
export const markHeader = 'X-MacMail-Mark';

/** In bytes, as it is sent. Files take about a third more there than on the disk. */
const mostBytes = 25_000_000;

export interface FinishedMessage {
  messageId: string;
  mark: string;
  /** The sender's address, as servers want it. */
  from: string;
  subject: string;
  /** Without a Date header, because its time is not known yet. */
  source: Buffer;
  /** Each address once. */
  recipients: Pick<OutboxRecipient, 'name' | 'address' | 'kind'>[];
}

/** Makes the message that every attempt sends. Throws a `CallError` when it cannot be sent. */
export async function finishMessage(message: OutgoingMessage): Promise<FinishedMessage> {
  const { inReplyTo, references, html, text, files } = message;
  const from = checkAddress(message.from);
  const to = message.to.map(checkAddress);
  const cc = message.cc.map(checkAddress);
  const bcc = message.bcc.map(checkAddress);
  const recipients = withoutRepeats([
    ...to.map((address) => ({ ...address, kind: 'to' as const })),
    ...cc.map((address) => ({ ...address, kind: 'cc' as const })),
    ...bcc.map((address) => ({ ...address, kind: 'bcc' as const })),
  ]);
  if (recipients.length === 0) throw unfit('The message has no recipient.');
  for (const value of [...(inReplyTo === null ? [] : [inReplyTo]), ...references]) {
    checkLine(value, 'The message it answers has an ID that cannot be used.');
  }
  for (const { name, type, contentId } of files) {
    checkLine(`${name}${type}${contentId ?? ''}`, 'The name of an attachment has a line break.');
  }
  // Before the work, because a very large file would take long and much memory.
  if (files.reduce((sum, { content }) => sum + content.byteLength, 0) > mostBytes) throw tooLarge();

  const messageId = `<${randomUUID()}@${from.address.slice(from.address.lastIndexOf('@') + 1)}>`;
  const mark = randomUUID();
  const subject = message.subject.replace(/[\r\n]+/g, ' ');
  const isInside = ({ contentId }: OutgoingFile) => html !== null && contentId !== null;
  const composer = new MailComposer({
    from,
    to,
    cc,
    subject,
    messageId,
    // A Date that is blank is left out.
    date: ' ',
    headers: { [markHeader]: mark },
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(references.length > 0 ? { references: [...references] } : {}),
    text,
    ...(html === null ? {} : { html }),
    attachments: files.map((file) => ({
      filename: file.name,
      content: Buffer.from(file.content),
      contentTransferEncoding: 'base64' as const,
      contentDisposition: isInside(file) ? ('inline' as const) : ('attachment' as const),
      ...typeOf(file),
      ...(file.contentId === null ? {} : { cid: file.contentId }),
    })),
    textEncoding: 'quoted-printable',
    newline: 'windows',
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  let source: Buffer;
  try {
    source = await composer.compile().build();
  } catch {
    // The library's words can hold a part of the message.
    throw unfit('The message could not be put together.');
  }
  if (source.length > mostBytes) throw tooLarge();
  return { messageId, mark, from: from.address, subject, source, recipients };
}

/** The same for two ways of writing one address. */
export function addressKey(address: string): string {
  return (normalize(address) ?? address).toLowerCase();
}

function checkAddress({ name, address }: Address): Address {
  checkLine(name, 'A name has a line break.');
  const normalized = normalize(address);
  if (!normalized) throw unfit('An address is not complete, or has a sign that it cannot have.');
  return { name, address: normalized };
}

/** As servers want it: a domain with other letters is written in ASCII. */
function normalize(address: string): string | undefined {
  // The library would read more than one address, or a name, from a text with these.
  if (!/^[^\s<>(),;:"\\[\]@\p{Cc}]+@[^\s<>(),;:"\\[\]@\p{Cc}]+$/u.test(address)) return undefined;
  const { to } = new MimeNode('text/plain')
    .setEnvelope({ to: [{ name: '', address }] })
    .getEnvelope();
  return to.length === 1 ? to[0] : undefined;
}

function withoutRepeats<R extends Address>(recipients: readonly R[]): R[] {
  const byKey = new Map<string, R>();
  for (const recipient of recipients) {
    const key = recipient.address.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, recipient);
  }
  return [...byKey.values()];
}

/**
 * A mail inside a mail may only be sent as it is, and the library would send it so, with lines and
 * letters that not every server takes. As a file of no special type it arrives byte for byte.
 */
function typeOf({ type }: OutgoingFile): { contentType?: string } {
  if (type === '') return {};
  const isPlain = /^[\w.+-]+\/[\w.+-]+$/.test(type) && !/^(?:message|multipart)\//i.test(type);
  return { contentType: isPlain ? type : 'application/octet-stream' };
}

function checkLine(value: string, words: string): void {
  if (/[\r\n\0]/.test(value)) throw unfit(words);
}

const unfit = (words: string) => new CallError('unfit-message', words);

const tooLarge = () => unfit('The message is larger than 25 MB with its attachments.');
