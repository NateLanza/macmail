import { isPictureData, isPictureType } from '../shared/pictures.ts';

/** An address in HTML cannot have these signs as they are. All others are for old mail programs. */
const inAddress = (id: string) =>
  id.replace(/[\s%"'<>()\\&]/g, (sign) => `%${sign.charCodeAt(0).toString(16).padStart(2, '0')}`);

/**
 * The pictures in the text. While it is edited they have addresses of this window, so that the
 * text stays short, and in the message they have their Content-IDs.
 */
export class Pictures {
  /** By Content-ID. */
  readonly #addresses = new Map<string, string>();

  add(id: string, content: Uint8Array, type: string): string {
    const known = this.#addresses.get(id);
    if (known) return known;
    const address = URL.createObjectURL(new Blob([new Uint8Array(content)], { type }));
    this.#addresses.set(id, address);
    return address;
  }

  /** What `cleanHtml` wants to know. */
  get addresses(): ReadonlyMap<string, string> {
    return this.#addresses;
  }

  /** For the message: the HTML with Content-IDs, and those of the pictures that are in it. */
  write(html: string): { html: string; used: Set<string> } {
    const used = new Set<string>();
    let written = html;
    for (const [id, address] of this.#addresses) {
      if (!written.includes(address)) continue;
      used.add(id);
      written = written.replaceAll(address, `cid:${inAddress(id)}`);
    }
    return { html: written, used };
  }
}

/** A name for a new picture. Mail programs want it to look like an address. */
export const newContentId = () => `${crypto.randomUUID()}@macmail`;

/** Undefined for what is no picture that can be shown. */
export async function sizeOfPicture(
  picture: Blob,
): Promise<{ width: number; height: number } | undefined> {
  try {
    const bitmap = await createImageBitmap(picture);
    const { width, height } = bitmap;
    bitmap.close();
    return { width, height };
  } catch {
    return undefined;
  }
}

/** The picture in an address of its own, for a text that keeps its pictures inside. */
export async function readPicture(file: File) {
  const size = isPictureType(file.type) ? await sizeOfPicture(file) : undefined;
  if (!size) return undefined;
  const reader = new FileReader();
  const address = await new Promise<string>((resolve) => {
    reader.addEventListener('loadend', () => resolve(String(reader.result ?? '')));
    reader.readAsDataURL(file);
  });
  return isPictureData(address) ? { address, ...size } : undefined;
}

export function askForFiles(isForPicture: boolean, take: (files: File[]) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  if (isForPicture) input.accept = 'image/*';
  input.hidden = true;
  input.addEventListener('change', () => {
    take([...(input.files ?? [])]);
    input.remove();
  });
  input.addEventListener('cancel', () => input.remove());
  document.body.append(input);
  input.click();
}
