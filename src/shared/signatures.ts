/** Signatures, as the settings keep them and as a writing window puts them into a message. */

export interface Signature {
  id: string;
  /** Only the user sees it. */
  name: string;
  /** As a message has it, but with its pictures inside. */
  html: string;
}

/** Which one a message begins with, by its id. Missing when it begins with none. */
export interface SignatureChoice {
  new?: string;
  /** For answers, and for messages that are passed on. */
  answer?: string;
}

export interface Signatures {
  list: Signature[];
  /** By the address in From, in small letters. */
  chosen: Record<string, SignatureChoice>;
}

export const noSignatures: Readonly<Signatures> = { list: [], chosen: {} };

/** Stands in place of an id for a signature in which the user has changed something. */
export const editedSignature = 'edited';

export const signatureLimits = {
  count: 50,
  name: 100,
  /** Characters of HTML. Every message has all of it, so there is room for a small picture only. */
  html: 150_000,
} as const;

/** The class of the element around a signature in a message. It is found again by this. */
export const signatureClass = 'macmail-signature';

/** The id of the signature that a message from this address begins with, or an empty text. */
export function signatureFor(
  { list, chosen }: Signatures,
  address: string,
  use: keyof SignatureChoice,
): string {
  const id = chosen[address.toLowerCase()]?.[use];
  return list.some((one) => one.id === id) ? (id ?? '') : '';
}

/** Without a signature, and without the choices that named it. */
export function withoutSignature({ list, chosen }: Signatures, id: string): Signatures {
  const left = Object.entries(chosen).map(
    ([address, choice]) =>
      [
        address,
        Object.fromEntries(Object.entries(choice).filter(([, one]) => one !== id)),
      ] as const,
  );
  return {
    list: list.filter((one) => one.id !== id),
    chosen: Object.fromEntries(left.filter(([, choice]) => Object.keys(choice).length > 0)),
  };
}
