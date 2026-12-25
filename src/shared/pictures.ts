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
