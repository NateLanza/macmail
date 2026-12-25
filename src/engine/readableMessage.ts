import PostalMime, { type Attachment, type Email } from 'postal-mime';
import { CallError } from '../shared/callError.ts';
import type { AttachmentFile } from '../shared/engineCalls.ts';
import { safeFileName } from '../shared/fileName.ts';
import type { ReadableMessage } from '../shared/mail.ts';
import { contentId, isPictureType } from '../shared/pictures.ts';

/** Takes a message apart for a window to show. */
export async function readMessage(id: number, source: Uint8Array): Promise<ReadableMessage> {
  const email = await parse(source);
  const { html = '', text = '' } = email;
  const { pictures, others } = sortParts(email);
  return {
    id,
    html: html.trim() ? html : null,
    text,
    pictures: pictures.map(({ cid, type, part }) => ({
      cid,
      address: `data:${type};base64,${contentOf(part).toString('base64')}`,
    })),
    attachments: others.map(({ index, part }) => ({
      index,
      name: nameOf(part),
      type: part.mimeType,
      size: contentOf(part).length,
    })),
    headers: readHeaders(source),
  };
}

/** One attachment by its index, or all that a window lists. */
export async function readAttachments(
  source: Uint8Array,
  index: number | null,
): Promise<AttachmentFile[]> {
  const email = await parse(source);
  const one = index === null ? undefined : email.attachments[index];
  if (index !== null && !one) {
    throw new CallError('attachment-not-saved', 'The message has no such attachment.');
  }
  const chosen = one ? [one] : sortParts(email).others.map(({ part }) => part);
  return chosen.map((part) => ({ name: nameOf(part), content: contentOf(part) }));
}

/** Tells the pictures that the HTML shows from all other parts, so that no part goes unseen. */
export function sortParts({ html = '', attachments }: Email) {
  const wanted = wantedPictures(html);
  const pictures: { cid: string; type: string; part: Attachment }[] = [];
  const others: { index: number; part: Attachment }[] = [];
  for (const [index, part] of attachments.entries()) {
    const type = part.mimeType.toLowerCase();
    const cid = part.contentId?.trim().replace(/^<|>$/g, '');
    if (cid && wanted.has(cid) && isPictureType(type)) pictures.push({ cid, type, part });
    else others.push({ index, part });
  }
  return { pictures, others };
}

/** The message as text. Old mail can have letters in it that are not UTF-8. */
export function readSource(source: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(source);
  } catch {
    return Buffer.from(source).toString('latin1');
  }
}

function readHeaders(source: Uint8Array): string {
  const bytes = Buffer.from(source.buffer, source.byteOffset, source.byteLength);
  const ends = ['\r\n\r\n', '\n\n'].map((end) => bytes.indexOf(end)).filter((at) => at >= 0);
  return readSource(bytes.subarray(0, Math.min(bytes.length, ...ends)));
}

export async function parse(source: Uint8Array): Promise<Email> {
  try {
    return await PostalMime.parse(source, { forceRfc822Attachments: true });
  } catch {
    throw new CallError('unreadable-message', 'This message is damaged and cannot be shown.');
  }
}

/** The Content-IDs in the addresses of an HTML text, wherever they are in it. */
function wantedPictures(html: string): Set<string> {
  const addresses = html.match(/\bcid:[^\s"'<>()\\]+/gi) ?? [];
  return new Set(addresses.map((one) => contentId(one.replaceAll('&amp;', '&')) ?? ''));
}

export function contentOf({ content }: Attachment): Buffer {
  if (typeof content === 'string') return Buffer.from(content);
  return content instanceof ArrayBuffer
    ? Buffer.from(content)
    : Buffer.from(content.buffer, content.byteOffset, content.byteLength);
}

/** Cleaned here already, so that the list shows the name that the file will have. */
export function nameOf({ filename, mimeType }: Attachment): string {
  const unnamed = mimeType === 'message/rfc822' ? 'Message.eml' : 'Attachment';
  return safeFileName(filename ?? unnamed);
}
