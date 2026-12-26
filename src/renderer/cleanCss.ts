import { contentId, isPictureData, pictureAddress } from '../shared/pictures.ts';

export interface CleanedCss {
  css: string;
  /** How many addresses of other computers were taken out. */
  remote: number;
}

/**
 * How deep brackets can be inside others. Styles of people have less than ten. The browser follows
 * each with a step of its own, and with some thousands of them it stops the whole window.
 */
const deepest = 100;
const ends: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/**
 * The parts of a style text that matter here. Everything else is a part of one character. A text can
 * be a picture of many megabytes, so it is read without a choice at each character, for which the
 * browser would have to remember the way back. Only escapes are such a choice, and with some
 * millions of them in one part this throws.
 */
const parts = new RegExp(
  [
    String.raw`(?<comment>/\*.*?(?:\*/|$)|<!--|-->)`,
    String.raw`(?<text>"[^"\\\n]*(?:\\.[^"\\\n]*)*"?|'[^'\\\n]*(?:\\.[^'\\\n]*)*'?)`,
    // A name, such as a property, a keyword, `@import` or the beginning of `url(`.
    String.raw`(?<name>[@#]?(?:[\w\-\u0080-\uffff]+|\\[\da-f]{1,6}\s?|\\[^\n\da-f])+(?<bracket>\()?)`,
    '.',
  ].join('|'),
  'isy',
);
const urlEnd =
  /\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|([^\\)]*(?:\\.[^\\)]*)*))[^)]*\)?/sy;

/** Functions that load what a plain text inside them names. */
const loaders = new Set(['image-set(', '-webkit-image-set(', 'image(', 'src(', 'cross-fade(']);

/**
 * Takes out of a style everything that would be loaded from elsewhere, and puts the pictures of
 * the message in their places, by their content ids or their web addresses. `addresses` is given
 * those of the pictures that can be loaded, as `pictureAddress` writes them. It reads the style
 * once from the beginning to the end. The frame's policy would not load anything either, so a
 * trick that gets past this shows nothing. A style that nobody can read to its end is left out.
 */
export function cleanCss(
  style: string,
  pictures: ReadonlyMap<string, string> = new Map(),
  addresses = new Set<string>(),
): CleanedCss {
  try {
    const found = new Set<string>();
    const cleaned = cleanWhole(style, pictures, found);
    // Of a style that is left out, no picture is worth loading.
    if (cleaned.css) for (const address of found) addresses.add(address);
    return cleaned;
  } catch {
    return { css: '', remote: 0 };
  }
}

function cleanWhole(
  style: string,
  pictures: ReadonlyMap<string, string>,
  addresses: Set<string>,
): CleanedCss {
  let css = '';
  let remote = 0;
  /** Inside what names a font, or in a rule before its bracket, no address is that of a picture. */
  let isNoPicture: { until: string } | undefined;
  let at = 0;
  /** While something is left out: what has been read of it, and how deep in brackets it is. */
  let left: { isImport: boolean; text: string; depth: number } | undefined;
  /** The ends of the brackets that are open. */
  const open: string[] = [];
  let isTooDeep = false;

  while (at < style.length) {
    parts.lastIndex = at;
    const found = parts.exec(style);
    const part = found?.[0] ?? '';
    const name = found?.groups?.name ? decodeEscapes(part).toLowerCase() : '';
    at = parts.lastIndex;

    let kept = part;
    if (found?.groups?.comment !== undefined) {
      kept = ' ';
    } else if (name === 'url(') {
      urlEnd.lastIndex = at;
      const [, double, single, plain = ''] = urlEnd.exec(style) ?? [];
      at = urlEnd.lastIndex;
      const address = decodeEscapes(double ?? single ?? plain.replace(/^["']/, '')).trim();
      const web = isRemote(address) && !isNoPicture ? pictureAddress(address) : undefined;
      const picture = pictures.get(contentId(address) ?? web ?? '');
      if (left) {
        left.text += ` ${address}`;
        continue;
      }
      if (isRemote(address) && !picture) {
        remote += 1;
        if (web !== undefined) addresses.add(web);
      }
      // A name in quotes cannot end early: these addresses have no quote in them.
      const shown = picture ?? (isPictureData(address) ? encodeQuotes(address) : undefined);
      kept = shown ? `url("${shown}")` : 'none';
    } else if (name === 'prefers-color-scheme') {
      // The message is on white, or its light colors are turned around, so its dark ones must not come.
      kept = 'no-color-scheme';
    }

    if (name.startsWith('@')) isNoPicture = { until: name === '@font-face' ? '}' : '{;' };
    else if (isNoPicture?.until.includes(part)) isNoPicture = undefined;

    const bracket = found?.groups?.bracket ?? part;
    if (left) {
      left.text += decodeEscapes(part);
      if (bracket === '(') left.depth += 1;
      if (part === ')') left.depth -= 1;
      if (left.isImport ? part !== ';' : left.depth > 0) continue;
      if (namesRemote(left.text)) remote += 1;
      css += left.isImport ? ' ' : 'none';
      left = undefined;
    } else if (name === '@import' || loaders.has(name)) {
      left = { isImport: name === '@import', text: '', depth: 1 };
    } else {
      css += kept;
      if (name === 'url(') continue;
      const end = ends[bracket];
      if (end) open.push(end);
      else if (part === open.at(-1)) open.pop();
      isTooDeep ||= open.length > deepest;
    }
  }
  if (left && namesRemote(left.text)) remote += 1;
  return { css: isTooDeep ? '' : css, remote };
}

/**
 * For a style that the browser has read and written again. Its text has escapes written out, so
 * `\3c/style>` becomes the end of the style sheet. Here each `<` that could begin a tag is an escape
 * again. The one in `@media (width < 600px)` stays.
 */
export const withoutTags = (css: string) =>
  css.replace(/\\.|<(?=[\w/!?])/gs, (part) => (part.endsWith('<') ? '\\3c ' : part));

/** Whether an address leads to another computer. Browsers take `\` for `/` and skip line breaks. */
export const isRemote = (address: string) =>
  /^\s*(?:https?:|[/\\]{2})/i.test(address.replace(/[\t\r\n]/g, ''));

/** The same for a text with several addresses in it. */
export const namesRemote = (text: string) => /(?:^|[\s"',])(?:https?:|[/\\]{2})/i.test(text);

const encodeQuotes = (address: string) => address.replace(/["\\\n\r\f]/g, encodeURIComponent);

export function decodeEscapes(text: string): string {
  return text.replace(/\\(?:([\da-f]{1,6})\s?|(.))/gis, (_, code?: string, character = '') => {
    if (!code) return character === '\n' ? '' : character;
    const point = Number.parseInt(code, 16);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '\ufffd';
  });
}
