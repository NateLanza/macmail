/** What macOS allows for one name, in bytes. */
const mostBytes = 255;
/** A longer ending is taken for a part of the name. */
const longestExtension = 32;

const bytes = (text: string) => new TextEncoder().encode(text).length;

/**
 * A name from a message, made safe to show and to save under: it stays in its folder, is not
 * hidden, and looks like what it is. With a number, the name for a second file of the same name.
 */
export function safeFileName(sent: string, number?: number): string {
  const name = sent
    .toWellFormed()
    // What nobody sees, and what turns the direction of writing.
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
    // Line breaks and tabs are control characters too, and stand between words.
    .replace(/[\s\u2800]+/gu, ' ')
    .replace(/\p{Cc}/gu, '')
    // The Finder shows a colon as a slash, and the other way round.
    .replace(/[/\\:]/g, '-')
    .replace(/^[\s.-]+|\s+$/g, '');
  const dot = name.lastIndexOf('.');
  const hasExtension = dot > 0 && bytes(name.slice(dot)) <= longestExtension;
  const extension = hasExtension ? name.slice(dot) : '';
  const stem = (hasExtension ? name.slice(0, dot) : name) || 'Attachment';
  const end = (number === undefined ? '' : ` ${number}`) + extension;
  return shorten(stem, mostBytes - bytes(end)) + end;
}

/** Never cuts a character in two. */
function shorten(text: string, most: number): string {
  let length = 0;
  let short = '';
  for (const character of text) {
    length += bytes(character);
    if (length > most) return short.trimEnd();
    short += character;
  }
  return text;
}
