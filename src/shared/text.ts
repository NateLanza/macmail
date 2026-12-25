/** For words of other people in a line or a sentence of ours. */
import type { Address } from './mail.ts';

/** A long text would take time to lay out and is cut off in a line anyway. */
export const oneLine = (text: string) => text.slice(0, 500).replace(/[\s\p{Cc}]+/gu, ' ');

export const subjectOf = (subject: string) => (subject.trim() ? oneLine(subject) : '(No Subject)');

export const nameOf = ({ name, address }: Address) => oneLine(name.trim() || address);

/**
 * For a name inside a sentence of ours. Signs that change the writing direction end with the name,
 * so that they do not turn the rest of the sentence around.
 */
export const inside = (name: string) =>
  /[\u0590-\u08ff\u200e\u200f\u202a-\u202e\u2066-\u2069\ufb1d-\ufefc]/.test(name)
    ? `\u2068${oneLine(name)}\u2069`
    : oneLine(name);

/** Such as "Kim, Sam and 2 more". */
export function namesOf(people: readonly Address[], most = 2): string {
  // A list is never one name longer than it says.
  const shown = people.length === most + 1 ? people : people.slice(0, most);
  const names = shown.map((person) => inside(short(nameOf(person), 60)));
  const more = people.length - shown.length;
  if (more > 0) return `${names.join(', ')} and ${more} more`;
  const last = names.pop() ?? '';
  return names.length > 0 ? `${names.join(', ')} and ${last}` : last;
}

/** On one line, and with a sign where something was cut off. */
export function short(text: string, most: number): string {
  const line = oneLine(text).trim();
  return line.length > most ? `${line.slice(0, most).trimEnd()}…` : line;
}
