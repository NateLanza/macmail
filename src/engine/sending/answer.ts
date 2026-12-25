import type { Email, Address as ParsedAddress } from 'postal-mime';
import type { AnswerKind, DraftFields, Quote } from '../../shared/drafts.ts';
import type { Address } from '../../shared/mail.ts';
import type { OutgoingFile } from '../../shared/outbox.ts';
import type { MessageReference } from '../cache/changes.ts';
import { contentOf, nameOf, parse, sortParts } from '../readableMessage.ts';
import { addressKey, draftOf, withoutRepeats } from './compose.ts';
import type { NewDraft } from './draftStore.ts';

interface Given {
  account: string;
  /** What the user writes from with that account, the usual address first. */
  own: readonly Address[];
  message: MessageReference;
  source: Uint8Array;
}

/** The recipients of a message of ours that no header names, as the outbox remembers them. */
type FindBcc = (messageId: string) => Address[];

/** What a new draft begins with that answers a message, passes it on or sends it again. */
export async function startAnswer(
  kind: AnswerKind,
  { account, own, message, source }: Given,
  findBcc: FindBcc,
): Promise<{ draft: NewDraft; quote: Quote | null }> {
  const email = await parse(source);
  const { subject = '', html = '', text = '', date } = email;
  const [sender, to, cc] = [readAddress(email.from), readList(email.to), readList(email.cc)];
  const ids = readIds(email);
  const { pictures, others } = readFiles(email);
  const fields = emptyFields(account, chooseFrom(own, [...sender, ...to, ...cc]));

  if (kind === 'again') {
    const [messageId] = ids.own;
    const bcc = readList(email.bcc);
    if (bcc.length === 0 && messageId) bcc.push(...findBcc(messageId));
    Object.assign(fields, { to, cc, bcc, subject, ...readText(email) });
    return { draft: { fields, files: [...pictures, ...others] }, quote: null };
  }

  const sentAt = Date.parse(date ?? '');
  const quote: Quote = {
    html: html.trim() ? html : null,
    text,
    from: sender[0] ?? null,
    date: Number.isNaN(sentAt) ? null : sentAt,
    subject,
    to,
    cc,
  };
  fields.references = [...ids.before, ...ids.own];
  if (kind === 'forward') {
    fields.subject = withPrefix('Fwd:', subject);
    const original = { account, flag: '$Forwarded', message } as const;
    return { draft: { fields, files: [...pictures, ...others], original }, quote };
  }
  fields.subject = withPrefix('Re:', subject);
  fields.inReplyTo = ids.own[0] ?? null;
  const isOwn = isAmong(own);
  const replyTo = readList(email.replyTo);
  const isFromUser = sender.some(isOwn);
  fields.to = withoutRepeats(isFromUser ? to : replyTo.length > 0 ? replyTo : sender);
  if (kind === 'reply-all') {
    const isAsked = isAmong(fields.to);
    const rest = [...to, ...cc].filter((one) => !isOwn(one) && !isAsked(one));
    fields.cc = withoutRepeats(rest);
  }
  const original = { account, flag: '\\Answered', message } as const;
  return { draft: { fields, files: pictures, original }, quote };
}

/**
 * The draft that another mail program has saved, with all that is in it. If it is a copy of one of
 * ours, `mark` says of which.
 */
export async function readDraft({
  account,
  own,
  message,
  source,
}: Given): Promise<{ draft: NewDraft; mark: string | undefined }> {
  const email = await parse(source);
  const headers = new Map(email.headers.map(({ key, value }) => [key, value.trim()]));
  const [from = chooseFrom(own, [])] = readAddress(email.from);
  const { pictures, others } = readFiles(email);
  const fields: DraftFields = {
    ...emptyFields(account, from),
    to: readList(email.to),
    cc: readList(email.cc),
    bcc: readList(email.bcc),
    subject: email.subject ?? '',
    ...readText(email),
    inReplyTo: findIds(email.inReplyTo)[0] ?? null,
    references: findIds(email.references),
  };
  return {
    draft: { fields, files: [...pictures, ...others], source: message },
    mark: draftOf(headers)?.mark,
  };
}

export const emptyFields = (account: string, from: Address): DraftFields => ({
  account,
  from,
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  html: null,
  text: '',
  inReplyTo: null,
  references: [],
});

/** The one that the message came from or to. */
export const chooseFrom = (own: readonly Address[], seen: readonly Address[]): Address =>
  seen.flatMap((one) => own.find((address) => isAmong([one])(address)) ?? [])[0] ??
  own[0] ?? { name: '', address: '' };

/** RFC 5322, 3.6.4: what comes before the original, and the original itself if it has an ID. */
function readIds(email: Email): { before: string[]; own: string[] } {
  const references = findIds(email.references);
  const inReplyTo = findIds(email.inReplyTo);
  const before = references.length > 0 || inReplyTo.length !== 1 ? references : inReplyTo;
  const own = findIds(email.messageId).slice(0, 1);
  return { before: before.filter((id) => !own.includes(id)), own };
}

const findIds = (value: string | undefined): string[] => value?.match(/<[^<>\s\p{Cc}]+>/gu) ?? [];

function readText({ html = '', text = '' }: Email): Pick<DraftFields, 'html' | 'text'> {
  return { html: html.trim() ? html : null, text };
}

/** The pictures that the HTML shows keep their Content-IDs, and the others are files like any. */
function readFiles(email: Email): { pictures: OutgoingFile[]; others: OutgoingFile[] } {
  const { pictures, others } = sortParts(email);
  const toFile = (part: Email['attachments'][number], contentId: string | null) => ({
    name: nameOf(part),
    type: part.mimeType,
    contentId,
    content: contentOf(part),
  });
  return {
    pictures: pictures.map(({ part, cid }) => toFile(part, cid)),
    others: others.map(({ part }) => toFile(part, null)),
  };
}

const readAddress = (one: ParsedAddress | undefined) => (one ? readList([one]) : []);

/** The members of groups too. An empty group is how some programs write that nobody is named. */
function readList(list: readonly ParsedAddress[] | undefined): Address[] {
  return (list ?? [])
    .flatMap((one) => one.group ?? [one])
    .flatMap(({ name, address }) => (address ? [{ name, address }] : []));
}

function isAmong(list: readonly Address[]): (one: Address) => boolean {
  const keys = new Set(list.map(({ address }) => addressKey(address)));
  return ({ address }) => keys.has(addressKey(address));
}

const withPrefix = (prefix: string, subject: string) =>
  subject.trimStart().toLowerCase().startsWith(prefix.toLowerCase())
    ? subject
    : `${prefix} ${subject}`;
