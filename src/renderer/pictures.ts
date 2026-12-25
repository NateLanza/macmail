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
