import { z } from 'zod';

/** The kinds of formatting that pasted text can keep. Everything else always goes. */
export interface PastingChoices {
  links: boolean;
  bulletedLists: boolean;
  /** Off, the items are lines that begin with their number. */
  numberedLists: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  headings: boolean;
  quotes: boolean;
  /** Off, a row is a line with tabs between its cells. */
  tables: boolean;
  /** Pictures inside copied text. A picture that is copied alone is content, and not a choice. */
  pictures: boolean;
  textColor: boolean;
  highlight: boolean;
  font: boolean;
  fontSize: boolean;
  /** The height of the lines, and the space between paragraphs. */
  spacing: boolean;
  alignment: boolean;
}

export const defaultPasting: Readonly<PastingChoices> = {
  links: true,
  bulletedLists: true,
  numberedLists: false,
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  headings: false,
  quotes: false,
  tables: false,
  pictures: false,
  textColor: false,
  highlight: false,
  font: false,
  fontSize: false,
  spacing: false,
  alignment: false,
};

const choice = (kind: keyof PastingChoices) => z.boolean().default(defaultPasting[kind]);

/** For settings that were saved: a choice that is missing gets its default. */
export const pastingChoices = z.object({
  links: choice('links'),
  bulletedLists: choice('bulletedLists'),
  numberedLists: choice('numberedLists'),
  bold: choice('bold'),
  italic: choice('italic'),
  underline: choice('underline'),
  strikethrough: choice('strikethrough'),
  headings: choice('headings'),
  quotes: choice('quotes'),
  tables: choice('tables'),
  pictures: choice('pictures'),
  textColor: choice('textColor'),
  highlight: choice('highlight'),
  font: choice('font'),
  fontSize: choice('fontSize'),
  spacing: choice('spacing'),
  alignment: choice('alignment'),
}) satisfies z.ZodType<PastingChoices>;
