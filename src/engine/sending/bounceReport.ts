import PostalMime, { type Attachment } from 'postal-mime';
import { markHeader } from './compose.ts';

export interface FailedRecipient {
  /** The address that failed and the one the message was sent to, which can be the same. */
  addresses: string[];
  words: string | null;
  status: string | null;
}

/** What a report says about a message that somebody sent. */
export interface BounceReport {
  /** The Message-IDs and our own marks in the part with the original message. */
  messageIds: string[];
  marks: string[];
  /** Null when the report does not say who did not get it. */
  failed: FailedRecipient[] | null;
}

/** A stranger writes the report. A real one says what matters at its beginning. */
const most = {
  bytes: 1_000_000,
  headerBytes: 64_000,
  recipients: 1_000,
  address: 320,
  words: 2_000,
};

/**
 * Reads a message as a report about mail that did not arrive (RFC 3464). Undefined when it is none
 * or does not say which message it is about. It throws when the message cannot be parsed.
 */
export async function readBounceReport(source: Uint8Array): Promise<BounceReport | undefined> {
  const headers = readHeaderBlock(source);
  if (!isReport(headers)) return undefined;
  const beginning = source.subarray(0, most.bytes);
  const { attachments } = await PostalMime.parse(beginning, { forceRfc822Attachments: true });
  const originals = attachments
    .filter(({ mimeType }) =>
      /^(?:message\/(?:rfc822|global)|text\/rfc822-headers|message\/global-headers)$/i.test(
        mimeType,
      ),
    )
    .map((part) => readHeaderBlock(bytesOf(part)));
  const inOriginals = (name: string) => originals.flatMap((original) => original.get(name) ?? []);
  const messageIds = [...inOriginals('message-id'), ...inOriginals('x-google-original-message-id')];
  const marks = inOriginals(markHeader.toLowerCase());
  if (messageIds.length + marks.length === 0) return undefined;
  const status = attachments.filter(({ mimeType }) =>
    /^message\/(?:global-)?delivery-status$/i.test(mimeType),
  );
  const failed =
    readStatus(status.map((part) => Buffer.from(bytesOf(part)).toString())) ??
    readFailedHeader(headers.get('x-failed-recipients') ?? []);
  return { messageIds, marks, failed };
}

function isReport(headers: ReadonlyMap<string, string[]>): boolean {
  const [type = ''] = headers.get('content-type') ?? [];
  const reportType = /\breport-type\s*=\s*"?([\w-]+)/i.exec(type)?.[1];
  // The receipts of a mail server for other things have a type of their own.
  if (/^multipart\/report\b/i.test(type) && reportType)
    return /^delivery-status$/i.test(reportType);
  const [from = ''] = headers.get('from') ?? [];
  return /(?:^|[\s<"])(?:mailer-daemon|postmaster)(?:$|[\s>"@])/i.test(from);
}

/** Undefined when no part tells of any recipient. */
function readStatus(parts: readonly string[]): FailedRecipient[] | undefined {
  const recipients = parts
    .flatMap((part) => part.replaceAll('\r\n', '\n').split(/\n[ \t]*\n/))
    .map(readFields)
    .filter((fields) => fields.has('final-recipient') || fields.has('original-recipient'));
  if (recipients.length === 0) return undefined;
  const failed = recipients.filter((fields) => /^failed\b/i.test(fields.get('action')?.[0] ?? ''));
  return failed.slice(0, most.recipients).map((fields) => ({
    addresses: ['original-recipient', 'final-recipient']
      .flatMap((name) => fields.get(name) ?? [])
      .map((value) => toAddress(withoutType(value)))
      .filter(isAddress),
    words: withoutType(fields.get('diagnostic-code')?.[0] ?? '').slice(0, most.words) || null,
    status: /^\d\.\d{1,3}\.\d{1,3}\b/.exec(fields.get('status')?.[0] ?? '')?.[0] ?? null,
  }));
}

function readFailedHeader(values: readonly string[]): FailedRecipient[] | null {
  const addresses = values
    .flatMap((value) => value.split(','))
    .map(toAddress)
    .filter(isAddress);
  if (addresses.length === 0) return null;
  return addresses
    .slice(0, most.recipients)
    .map((address) => ({ addresses: [address], words: null, status: null }));
}

function readHeaderBlock(source: Uint8Array): Map<string, string[]> {
  const text = Buffer.from(source.subarray(0, most.headerBytes))
    .toString()
    .replaceAll('\r\n', '\n');
  const end = text.indexOf('\n\n');
  return readFields(end < 0 ? text : text.slice(0, end));
}

/** Without a pattern that a long line of spaces could keep busy. */
function readFields(text: string): Map<string, string[]> {
  const fields = new Map<string, string[]>();
  for (const line of text.replace(/\n[ \t]+/g, ' ').split('\n')) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line
      .slice(colon + 1)
      .replace(/\p{Cc}+/gu, ' ')
      .trim();
    const values = fields.get(name);
    if (values) values.push(value);
    else fields.set(name, [value]);
  }
  return fields;
}

/** Such as `rfc822; kim@example.com` and `smtp; 550 No such user`. */
const withoutType = (value: string) => value.replace(/^[\w-]+\s*;/, '').trim();

const toAddress = (value: string) => value.trim().replace(/^<|>$/g, '');

const isAddress = (value: string) => value.length <= most.address && value.includes('@');

const bytesOf = ({ content }: Attachment): Uint8Array =>
  typeof content === 'string' ? Buffer.from(content) : new Uint8Array(content as ArrayBuffer);
