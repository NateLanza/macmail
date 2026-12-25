import type { Quote } from '../shared/drafts.ts';
import type { Address } from '../shared/mail.ts';
import type { Answer } from '../shared/writing.ts';
import { fullDate, oneLine } from './words.ts';

const forwarded = 'Begin forwarded message:';
/** What stands in a plain text above a signature. Mail programs know it, with the space. */
export const signatureLine = '-- ';

/** What stands above a quote: who wrote it and when, or for a forward the main headers. */
export function introduction(
  { kind, quote }: Pick<Answer, 'kind'> & { quote: Omit<Quote, 'html' | 'text'> },
  locale?: string,
): string[] {
  const { from, date, subject, to } = quote;
  const name = from && oneLine(from.name.trim() || from.address);
  const when = date === null ? '' : fullDate(date, locale);
  if (kind === 'forward') {
    return [
      forwarded,
      '',
      ...(from ? [`From: ${withAddress(from)}`] : []),
      ...(when ? [`Date: ${when}`] : []),
      `Subject: ${oneLine(subject)}`,
      ...(to.length > 0 ? [`To: ${to.map(withAddress).join(', ')}`] : []),
      '',
    ];
  }
  if (!name) return [when ? `On ${when}, someone wrote:` : 'Someone wrote:'];
  return [when ? `On ${when}, ${name} wrote:` : `${name} wrote:`];
}

function withAddress({ name, address }: Address): string {
  const shown = oneLine(name.trim());
  return shown && shown !== address ? `${shown} <${oneLine(address)}>` : oneLine(address);
}

/** Whether a line of the text is the first of an introduction, with the quote below it. */
export const isIntroduction = (line: string) => line === forwarded || / wrote:$/.test(line);

/**
 * Of a message's plain text, what the user wrote: no quotes, not what stands above them, and no
 * signature.
 */
export function ownWords(text: string): string {
  let isInHeaders = false;
  let isInSignature = false;
  return text
    .split('\n')
    .filter((line) => {
      if (line === signatureLine) isInSignature = true;
      else if (line.startsWith('>') || isIntroduction(line)) isInSignature = false;
      if (line === forwarded) isInHeaders = true;
      else if (isInHeaders && line && !/^(?:From|Date|Subject|To): /.test(line)) {
        isInHeaders = false;
      }
      return !isInSignature && !isInHeaders && !line.startsWith('>') && !/ wrote:$/.test(line);
    })
    .join('\n');
}

/** Whether a text, in English, speaks of something that should be attached. */
export const speaksOfFiles = (text: string) =>
  /\b(?:attach(?:ed|ing|ments?)?|enclos(?:ed|ing|ures?))(?!\p{L})/iu.test(text);
