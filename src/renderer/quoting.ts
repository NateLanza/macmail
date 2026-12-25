import type { Quote } from '../shared/drafts.ts';
import type { Address } from '../shared/mail.ts';
import type { Answer } from '../shared/writing.ts';
import { fullDate, oneLine } from './words.ts';

const forwarded = 'Begin forwarded message:';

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

/** Of a message's plain text, what the user wrote: no quotes, and not what stands above them. */
export function ownWords(text: string): string {
  let isInHeaders = false;
  return text
    .split('\n')
    .filter((line) => {
      if (line === forwarded) isInHeaders = true;
      else if (isInHeaders && line && !/^(?:From|Date|Subject|To): /.test(line)) {
        isInHeaders = false;
      }
      return !isInHeaders && !line.startsWith('>') && !/ wrote:$/.test(line);
    })
    .join('\n');
}

/** Whether a text, in English, speaks of something that should be attached. */
export const speaksOfFiles = (text: string) =>
  /\b(?:attach(?:ed|ing|ments?)?|enclos(?:ed|ing|ures?))(?!\p{L})/iu.test(text);
