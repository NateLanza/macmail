/**
 * The picture formats that Chromium shows. SVG is left out: it is a document with a language of its
 * own, and no mail needs it.
 */
const types = ['png', 'jpeg', 'jpg', 'pjpeg', 'gif', 'webp', 'avif', 'bmp', 'x-icon'];

const type = `image/(?:${types.join('|')}|vnd\\.microsoft\\.icon)`;
const typePattern = new RegExp(`^${type}$`, 'i');
const addressPattern = new RegExp(`^data:${type}[;,]`, 'i');

export const isPictureType = (contentType: string) => typePattern.test(contentType);

/** Whether an address holds such a picture itself. */
export const isPictureData = (address: string) => addressPattern.test(address);

/** The Content-ID that a `cid:` address stands for. Undefined for every other address. */
export function contentId(address: string): string | undefined {
  const id = /^\s*cid:(.*?)\s*$/is.exec(address)?.[1];
  if (id === undefined) return undefined;
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/** Why a picture of another computer is not there. */
export type PictureProblem =
  /** This version does not contact that computer. */
  | 'refused-by-version'
  /** It leads into the user's own network, or is no web address. */
  | 'refused-address'
  | 'not-a-picture'
  | 'too-large'
  | 'too-slow'
  | 'too-many'
  | 'failed';

export interface LoadedPicture {
  /** As it was asked for. */
  address: string;
  /** As a `data:` address, or why there is none. */
  result: { data: string } | { problem: PictureProblem };
}

export interface PictureAnswer {
  /** Null when the user has to be asked first. */
  pictures: LoadedPicture[] | null;
  /** The address for "Always". Null in Junk, and when the message does not name one sender. */
  sender: string | null;
}

/** How many different pictures of one message are loaded. */
export const mostPictures = 200;

/** The address to load a picture from, in one spelling. Undefined for what is on no web server. */
export function pictureAddress(address: string): string | undefined {
  const text = address.trim().replace(/^[/\\]{2}/, 'https://');
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  // No server hears of it.
  url.hash = '';
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
}

const startsWith = (bytes: Uint8Array, text: string, at = 0) =>
  [...text].every((sign, index) => bytes[at + index] === sign.charCodeAt(0));

/** What kind of picture these bytes begin, whatever anybody calls it. Undefined for all else. */
export function pictureTypeOf(bytes: Uint8Array): string | undefined {
  if (startsWith(bytes, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (startsWith(bytes, '\xff\xd8\xff')) return 'image/jpeg';
  if (startsWith(bytes, 'GIF87a') || startsWith(bytes, 'GIF89a')) return 'image/gif';
  if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)) return 'image/webp';
  // The kinds of a film or picture file, of which some programs name AVIF only as the second.
  const kinds = String.fromCharCode(...bytes.slice(8, 40));
  if (startsWith(bytes, 'ftyp', 4) && /avi[fs]/.test(kinds)) return 'image/avif';
  // Two letters alone could begin any text, so the four empty bytes after the size count too.
  if (startsWith(bytes, 'BM') && startsWith(bytes, '\0\0\0\0', 6)) return 'image/bmp';
  if (startsWith(bytes, '\0\0\x01\0')) return 'image/x-icon';
  return undefined;
}
