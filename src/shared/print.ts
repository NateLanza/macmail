import type { MessageKind } from './bridge.ts';

/** What stands on paper. Everything but `html` is plain text. */
export interface PrintedMessage {
  /** Paper is white, so there is no dark kind. */
  kind: Exclude<MessageKind, 'dark'>;
  /** Cleaned, with the pictures that the window shows. */
  html: string;
  /** Below 1 when the message is wider than the paper. */
  scale: number;
  subject: string;
  /** Such as "From" and who that is, in their order. */
  lines: { label: string; text: string }[];
}

/** The part of a sheet that a message can fill, in CSS pixels: the narrower of A4 and US Letter. */
export const paperWidth = 680;
/** Smaller than this nobody can read it, so the rest of a wider message is cut off. */
export const leastScale = 0.25;
