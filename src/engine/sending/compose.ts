import { randomUUID } from 'node:crypto';
import MailComposer, { type MailComposerOptions } from 'nodemailer/lib/mail-composer';
import MimeNode from 'nodemailer/lib/mime-node';
import { CallError } from '../../shared/callError.ts';
import type { Address } from '../../shared/mail.ts';
import type { OutboxRecipient, OutgoingFile, OutgoingMessage } from '../../shared/outbox.ts';
import type { DraftVersion } from './draftStore.ts';

/** Our own mark in each message, for finding it again where a server replaces the Message-ID. */
export const markHeader = 'X-MacMail-Mark';

/** Only in the copies of drafts: which draft it is, and which version of it. */
const draftHeader = 'X-MacMail-Draft';

/** The names, in small letters, of the headers that `draftOf` needs. */
export const draftHeaders = [draftHeader.toLowerCase(), 'message-id'];

/**
 * Which draft a message is our own copy of. Another program that saves a draft anew can leave a
 * header in it that it does not know, but it gives the message an ID of its own.
 */
export function draftOf(
  headers: ReadonlyMap<string, string>,
): { mark: string; version: number } | undefined {
  const [own = '', messageId] = draftHeaders.map((name) => headers.get(name));
  const [, mark, version] = /^(\S+) (\d+)$/.exec(own) ?? [];
  const isOurs = mark && messageId?.startsWith(`<${mark}.${version}@`);
  return isOurs ? { mark, version: Number(version) } : undefined;
}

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
  const { inReplyTo, references, files } = message;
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

  const messageId = `<${randomUUID()}@${domainOf(from.address)}>`;
  const mark = randomUUID();
  const subject = oneLine(message.subject);
  const source = await write(message, {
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
  });
  if (source.length > mostBytes) throw tooLarge();
  return { messageId, mark, from: from.address, subject, source, recipients };
}

/**
 * The copy of a draft for the server. What is not finished must not keep it from being made, so a
 * recipient whose address is not complete is left out. Bcc is in it, as in every draft.
 */
export async function copyDraft(draft: DraftVersion, mark: string): Promise<Buffer> {
  const { fields, files, version, changedAt } = draft;
  const { inReplyTo, references } = fields;
  const complete = (list: readonly Address[]) =>
    list.flatMap(({ name, address }) => {
      const normalized = normalize(address);
      return normalized ? [{ name: oneLine(name), address: normalized }] : [];
    });
  const [from] = complete([fields.from]);
  const lists = { to: complete(fields.to), cc: complete(fields.cc), bcc: complete(fields.bcc) };
  const filled = Object.entries(lists).filter(([, list]) => list.length > 0);
  const content = {
    ...fields,
    files: files.map((file) => ({
      ...file,
      name: oneLine(file.name),
      type: oneLine(file.type),
      contentId: file.contentId && oneLine(file.contentId),
    })),
  };
  return write(content, {
    ...(from ? { from } : {}),
    ...Object.fromEntries(filled),
    subject: oneLine(fields.subject),
    // Another one for each version: Gmail can take a message with a known ID for one that it has.
    messageId: `<${mark}.${version}@${from ? domainOf(from.address) : 'localhost'}>`,
    date: new Date(changedAt),
    headers: { [draftHeader]: `${mark} ${version}` },
    ...(inReplyTo ? { inReplyTo: oneLine(inReplyTo) } : {}),
    ...(references.length > 0 ? { references: references.map(oneLine) } : {}),
  });
}

async function write(
  { html, text, files }: Pick<OutgoingMessage, 'html' | 'text' | 'files'>,
  headers: MailComposerOptions,
): Promise<Buffer> {
  const isInside = ({ contentId }: OutgoingFile) => html !== null && contentId !== null;
  const composer = new MailComposer({
    ...headers,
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
  try {
    const message = composer.compile();
    // Whoever wants Bcc in the message has given it. A message to send never does.
    message.keepBcc = true;
    return await message.build();
  } catch {
    // The library's words can hold a part of the message.
    throw unfit('The message could not be put together.');
  }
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

export function withoutRepeats<R extends Address>(recipients: readonly R[]): R[] {
  const byKey = new Map<string, R>();
  for (const recipient of recipients) {
    const key = addressKey(recipient.address);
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

const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1);

const oneLine = (text: string) => text.replace(/[\r\n\0]+/g, ' ');

function checkLine(value: string, words: string): void {
  if (/[\r\n\0]/.test(value)) throw unfit(words);
}

const unfit = (words: string) => new CallError('unfit-message', words);

const tooLarge = () => unfit('The message is larger than 25 MB with its attachments.');
