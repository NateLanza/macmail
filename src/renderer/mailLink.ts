import type { Address } from '../shared/mail.ts';
import { readRecipients } from './recipients.ts';

export interface MailLink {
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  body: string;
  /** What the user has to know because not all of the link is here. */
  problem: string;
}

export const mailLinkLimits = { length: 100_000, recipients: 100, subject: 1_000 } as const;
/** No mail address is longer. What is longer is shown in part, and is no address either way. */
const longestAddress = 320;

/** All that a link can fill in. Everything else in it is left out, an attachment above all. */
const fields = ['to', 'cc', 'bcc', 'subject', 'body'] as const;
type Field = (typeof fields)[number];

/**
 * Reads a `mailto:` link as RFC 6068 says. All of it is text that somebody else has written: it is
 * shown to the user as plain text, and nothing is done with it here.
 */
export function readMailLink(link: string): MailLink {
  const whole = link.slice(0, mailLinkLimits.length);
  // What stands behind this sign means nothing in such a link.
  const [address = ''] = whole.replace(/^mailto:/i, '').split('#');
  const at = address.indexOf('?');
  const found = new Map<Field, string[]>(fields.map((name) => [name, []]));
  found.get('to')?.push(decode(at < 0 ? address : address.slice(0, at)));
  for (const part of at < 0 ? [] : address.slice(at + 1).split('&')) {
    const [name = '', ...value] = part.split('=');
    const field = decode(name).toLowerCase();
    found.get(field as Field)?.push(decode(value.join('=')));
  }
  let left: number = mailLinkLimits.recipients;
  let isAll = true;
  const people = (name: Field) => {
    const all = readRecipients(found.get(name)?.join('\n') ?? '');
    const some = all.slice(0, left).map((one) => ({
      name: withoutControls(one.name),
      address: withoutControls(one.address).slice(0, longestAddress),
    }));
    left -= some.length;
    isAll &&= some.length === all.length;
    return some;
  };
  const [to, cc, bcc] = [people('to'), people('cc'), people('bcc')];
  const subject = withoutControls(found.get('subject')?.[0] ?? '');
  const body = (found.get('body')?.[0] ?? '').replace(/\r\n?/g, '\n');
  return {
    to,
    cc,
    bcc,
    subject: subject.slice(0, mailLinkLimits.subject),
    body: body.replace(/[^\P{Cc}\n\t]/gu, ''),
    problem: isAll
      ? link.length > whole.length || subject.length > mailLinkLimits.subject
        ? 'The link was too long, so only a part of it is here.'
        : ''
      : `The link has more than ${mailLinkLimits.recipients} recipients. The others were left out.`,
  };
}

const further = '%[89ab][0-9a-f]';
/** One sign in UTF-8. */
const oneSign = new RegExp(
  `%[0-7][0-9a-f]|%[cd][0-9a-f]${further}|%e[0-9a-f](?:${further}){2}|%f[0-4](?:${further}){3}`,
  'gi',
);

/** What is encoded in no way that has a meaning stays as it is written. */
const decode = (text: string) =>
  text.replace(oneSign, (coded) => {
    try {
      return decodeURIComponent(coded);
    } catch {
      return coded;
    }
  });

const withoutControls = (text: string) => text.replace(/\p{Cc}+/gu, ' ').trim();
