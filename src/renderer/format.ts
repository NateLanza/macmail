/** What the text is like where the cursor is, for the toolbar. */
export interface Format {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  /** Each as in `textChoices`, or another one from a paste. */
  font: string;
  size: string;
  color: string;
  highlight: string;
  align: 'left' | 'center' | 'right';
  list: 'bulleted' | 'numbered' | null;
  isQuote: boolean;
  /** The address of the link that the cursor is in, or an empty text. */
  link: string;
  canUndo: boolean;
  canRedo: boolean;
}

export const plainFormat: Format = {
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  font: '',
  size: '',
  color: '',
  highlight: '',
  align: 'left',
  list: null,
  isQuote: false,
  link: '',
  canUndo: false,
  canRedo: false,
};
