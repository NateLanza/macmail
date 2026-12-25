import { isAddress } from '../shared/address.ts';
import type { Address } from '../shared/mail.ts';

/**
 * Reads what was typed or pasted: one address or many, with commas, semicolons or lines between
 * them, each alone or as `Name <address>`. What is no address stays as it was typed, so that the
 * user can put it right.
 */
export function readRecipients(text: string): Address[] {
  return split(text).flatMap((part) => {
    const one = readOne(part);
    if (isAddress(one.address)) return [one];
    // Addresses with nothing but spaces between them.
    const words = part.split(/\s+/);
    if (words.length > 1 && words.every(isAddress)) {
      return words.map((address) => ({ name: '', address }));
    }
    return [one];
  });
}

/** At the commas and lines that are in no quotes and no angle brackets. */
function split(text: string): string[] {
  const parts: string[] = [''];
  let isInQuotes = false;
  let isInBrackets = false;
  for (const sign of text) {
    const isLine = sign === '\n' || sign === '\r';
    if (isLine) {
      isInQuotes = false;
      isInBrackets = false;
    } else if (sign === '"' && !parts.at(-1)?.endsWith('\\')) isInQuotes = !isInQuotes;
    else if (sign === '<' && !isInQuotes) isInBrackets = true;
    else if (sign === '>' && !isInQuotes) isInBrackets = false;
    if (isLine || (!isInQuotes && !isInBrackets && /[,;]/.test(sign))) parts.push('');
    else parts[parts.length - 1] += sign;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

function readOne(part: string): Address {
  const [, before = '', inside] = /^(.*?)<\s*([^<>]*?)\s*>$/s.exec(part) ?? [];
  if (inside === undefined) return { name: '', address: part.replace(/^mailto:/i, '') };
  const address = inside.replace(/^mailto:/i, '');
  if (!isAddress(address)) return { name: '', address: part };
  const name = before
    .trim()
    .replace(/^"(.*)"$/s, '$1')
    .replace(/\\(.)/g, '$1');
  return { name: name === address ? '' : name, address };
}

/** The same as text, for editing it again. */
export function recipientText({ name, address }: Address): string {
  if (!name) return address;
  const isPlain = !/[",;<>\\@()[\]:]/.test(name);
  return `${isPlain ? name : `"${name.replace(/["\\]/g, '\\$&')}"`} <${address}>`;
}

export const isUnfinished = ({ address }: Address) => !isAddress(address);
