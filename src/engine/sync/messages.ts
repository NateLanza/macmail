import type {
  FetchMessageObject,
  FetchQueryObject,
  MessageAddressObject,
  MessageStructureObject,
} from 'imapflow';
import type { Address } from '../../shared/mail.ts';
import type { FolderMessage, Headers } from '../cache/cache.ts';
import type { Identity } from '../cache/changes.ts';

/** Everything the cache keeps about a message but its body. None of it marks a message as read. */
export const headerQuery: FetchQueryObject = {
  uid: true,
  flags: true,
  envelope: true,
  bodyStructure: true,
  internalDate: true,
  size: true,
  threadId: true,
  headers: ['references', 'list-id', 'list-unsubscribe', 'precedence'],
};

/** What is needed to find out whether the cache has a Gmail message already. */
export const identityQuery: FetchQueryObject = { uid: true, flags: true, internalDate: true };

/** What tells whether a message is the one that a change was meant for. */
export const comparisonQuery: FetchQueryObject = { ...identityQuery, envelope: true, size: true };

/**
 * Whether it is the same message. A server may give a copy a new date, so the date counts only
 * where a search has to tell messages apart, and for a message without a Message-ID.
 */
export function isSame(wanted: Identity, message: FetchMessageObject, byDate: boolean): boolean {
  // On Gmail the library asks for this with every message.
  if (wanted.gmailId !== null) return message.emailId === wanted.gmailId;
  const headerId = message.envelope?.messageId || null;
  if (headerId !== wanted.headerId || (message.size ?? 0) !== wanted.size) return false;
  return (!byDate && headerId !== null) || (time(message.internalDate) ?? 0) === wanted.date;
}

export function toFolderMessage(message: FetchMessageObject): FolderMessage {
  return {
    uid: message.uid,
    flags: message.flags ?? [],
    gmailId: null,
    date: time(message.internalDate) ?? 0,
  };
}

export function toHeaders(message: FetchMessageObject): Headers {
  const { envelope = {}, bodyStructure } = message;
  const lines = (message.headers?.toString('latin1') ?? '').replace(/\r?\n(?=[ \t])/g, '');
  return {
    size: message.size ?? 0,
    hasAttachments: bodyStructure ? hasAttachments(bodyStructure) : false,
    subject: envelope.subject ?? '',
    from: addresses(envelope.from),
    to: addresses(envelope.to),
    cc: addresses(envelope.cc),
    bcc: addresses(envelope.bcc),
    replyTo: addresses(envelope.replyTo),
    sentAt: time(envelope.date),
    messageId: envelope.messageId || null,
    inReplyTo: envelope.inReplyTo || null,
    references: /^references:.*$/im.exec(lines)?.[0].match(/<[^<>\s]+>/g) ?? [],
    isBulk: /^(?:list-(?:id|unsubscribe):|precedence:\s*(?:bulk|list|junk)\b)/im.test(lines),
  };
}

const addresses = (list: MessageAddressObject[] = []): Address[] =>
  list.map(({ name = '', address = '' }) => ({ name, address }));

function time(value: Date | string | undefined): number | null {
  // An unreadable date arrives as the text the message had.
  const milliseconds = value instanceof Date ? value.getTime() : Number.NaN;
  return Number.isNaN(milliseconds) ? null : milliseconds;
}

/** Pictures shown inside the text and signatures are not what a reader calls an attachment. */
export function hasAttachments(part: MessageStructureObject): boolean {
  if (part.disposition?.toLowerCase() === 'attachment') return !isSignature(part.type);
  if (part.type === 'message/rfc822') return true;
  if (part.childNodes) return part.childNodes.some(hasAttachments);
  if (part.type.startsWith('text/') || isSignature(part.type)) return false;
  return !part.id;
}

const isSignature = (type: string) =>
  /^application\/(pgp-signature|(x-)?pkcs7-signature)$/i.test(type);
