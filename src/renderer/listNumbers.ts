/** The ways to count that a list can have, by the `type` that HTML has for them. */
export type NumberStyle = '1' | 'a' | 'A' | 'i' | 'I';

export interface ListMarker {
  number: number;
  style: NumberStyle;
}

/** What CSS calls them. Every other kind of number is written as a decimal one. */
const styleNames = new Map<string, NumberStyle>([
  ['lower-alpha', 'a'],
  ['lower-latin', 'a'],
  ['upper-alpha', 'A'],
  ['upper-latin', 'A'],
  ['lower-roman', 'i'],
  ['upper-roman', 'I'],
]);
const bullets = new Set(['disc', 'circle', 'square', 'disclosure-open', 'disclosure-closed']);

export const numberStyle = (listStyle: string): NumberStyle => styleNames.get(listStyle) ?? '1';

/** Whether a `list-style-type` counts. Undefined for `none`, a text and everything unknown. */
export function isNumbering(listStyle: string): boolean | undefined {
  if (bullets.has(listStyle)) return false;
  return listStyle.startsWith('decimal') || styleNames.has(listStyle) || undefined;
}

const romans = [
  ['m', 1000],
  ['cm', 900],
  ['d', 500],
  ['cd', 400],
  ['c', 100],
  ['xc', 90],
  ['l', 50],
  ['xl', 40],
  ['x', 10],
  ['ix', 9],
  ['v', 5],
  ['iv', 4],
  ['i', 1],
] as const;

/** Like a browser, it falls back to decimal numbers for what letters or numerals cannot say. */
export function writeNumber(number: number, style: NumberStyle): string {
  if (style === '1' || number < 1) return String(number);
  const text = style === 'a' || style === 'A' ? toLetters(number) : toRoman(number);
  return style === 'A' || style === 'I' ? text.toUpperCase() : text;
}

function toLetters(number: number): string {
  let text = '';
  for (let left = number; left > 0; left = Math.floor((left - 1) / 26)) {
    text = String.fromCharCode(97 + ((left - 1) % 26)) + text;
  }
  return text;
}

function toRoman(number: number): string {
  if (number > 3_999) return String(number);
  let left = number;
  let text = '';
  for (const [sign, value] of romans) {
    for (; left >= value; left -= value) text += sign;
  }
  return text;
}

/**
 * Reads the marker that Word writes in front of an item, such as `3.`, `(b)`, `iv)` or `1.2.`.
 * Undefined for a bullet, which can be any sign and even the letter `o`. Some letters are Roman
 * numerals too: `style` says how the items before this one were counted.
 */
export function readMarker(marker: string, style?: NumberStyle): ListMarker | undefined {
  // The last part of a number such as 1.2. is the item's own.
  const found = /^\(?(?:\w{1,9}\.)*(?:(\d{1,9})|([a-z]{1,9})(?=[.):]))[.):-]*$/i.exec(
    marker.trim(),
  );
  if (!found) return undefined;
  const [, digits, letters = ''] = found;
  if (digits) return { number: Number(digits), style: '1' };

  const isUpper = letters === letters.toUpperCase();
  const lower = letters.toLowerCase();
  // After z, Word goes on with aa, bb, cc.
  const isLetter = /^(.)\1*$/.test(lower);
  const roman = fromRoman(lower);
  const wasRoman = style?.toLowerCase() === 'i';
  // A list that is copied from its middle on can begin with any letter.
  if (roman && (wasRoman || !isLetter || (style === undefined && /^[ivx]/.test(lower)))) {
    return { number: roman, style: isUpper ? 'I' : 'i' };
  }
  if (!isLetter) return undefined;
  const number = 26 * (lower.length - 1) + lower.charCodeAt(0) - 96;
  return { number, style: isUpper ? 'A' : 'a' };
}

/** Undefined for what is not written the way Roman numerals are. */
function fromRoman(text: string): number | undefined {
  let number = 0;
  let left = text;
  for (const [sign, value] of romans) {
    for (; left.startsWith(sign); left = left.slice(sign.length)) number += value;
  }
  return toRoman(number) === text ? number : undefined;
}
