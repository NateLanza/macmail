/** What a writing window and the main process say to each other, and the commands of the window. */
import type { MenuCommand } from './commands.ts';
import type { AnswerKind, Draft, DraftFields, Quote } from './drafts.ts';
import type { Address } from './mail.ts';
import type { OutgoingFile } from './outbox.ts';
import type { PastingChoices } from './pasting.ts';
import type { Signatures } from './signatures.ts';

export interface Answer {
  kind: Exclude<AnswerKind, 'again'>;
  quote: Quote;
}

/**
 * What the user can write from: an account, and one of its addresses with the name that recipients
 * see. The first of an account is its usual one.
 */
export interface Sender extends Address {
  /** The id of the account. */
  id: string;
}

/** What the settings say about writing, and can change while a window is open. */
export interface Composing {
  signatures: Signatures;
  checksSpelling: boolean;
}

export interface WritingStart extends Composing {
  draft: Draft;
  /** What the draft answers. Null when its text has been saved, because the quote is then in it. */
  answer: Answer | null;
  accounts: Sender[];
  pasting: PastingChoices;
  /** Whether nothing of a new message is saved yet, so that its signature is still missing. */
  isNew: boolean;
  /** The `mailto:` link that a new message was begun with. */
  link: string | null;
}

/**
 * What a writing window can ask for. No call names a draft: the main process knows which one
 * belongs to the window that asks, so there is no way to reach another.
 */
export interface WritingCalls {
  startWriting(): Promise<WritingStart>;
  /** Everything but the files. It is on the disk when this resolves. */
  saveDraft(fields: DraftFields): Promise<void>;
  /**
   * Resolves with the file's id. `key` is a UUID that names the file: when the draft has one with
   * this key already, nothing is added, and the id is that of the one that is there.
   */
  addDraftFile(file: OutgoingFile, key: string): Promise<number>;
  removeDraftFile(id: number): Promise<void>;
  /** For a draft that is gone: makes another one for this window. Resolves with the files' ids. */
  replaceDraft(fields: DraftFields, files: OutgoingFile[]): Promise<number[]>;
  /** Sends what was saved last, and closes the window once the message is in the outbox. */
  sendDraft(): Promise<void>;
  /** The same, but the message goes at that time. */
  sendDraftLater(at: number): Promise<void>;
  /** Throws the draft away and closes the window. */
  deleteDraft(): Promise<void>;
  /** Up to 8 people whom the user may mean, the likeliest first. */
  suggestPeople(typed: string): Promise<Address[]>;
  /** This address is not suggested any more. */
  forgetPerson(address: string): Promise<void>;
  /** Makes the page paste what is on the clipboard, where the keyboard is. */
  paste(): Promise<void>;
  /** Answers the event `save`. */
  finishSaving(isSaved: boolean): Promise<void>;
  /** Like `accentColor` in the main window. */
  writingAccent(): Promise<string>;
}

export type WritingEvent =
  | { type: 'command'; command: WritingCommand }
  /** Other choices for pasting count from now on. */
  | { type: 'pasting'; pasting: PastingChoices }
  /** The same for these. */
  | ({ type: 'composing' } & Composing)
  /** To be answered with `finishSaving`. When it is closing, nothing can be changed from then on. */
  | { type: 'save'; isClosing: boolean }
  /** The window does not close after all. */
  | { type: 'stay' }
  /** The accounts or their names are different now. */
  | { type: 'accounts'; accounts: Sender[] }
  /** Something else has thrown the draft away. */
  | { type: 'gone' };

export interface WritingEvents {
  onWritingEvent(listener: (event: WritingEvent) => void): () => void;
}

/** `window.macmail` in a writing window. */
export type WritingBridge = WritingCalls & WritingEvents;

export interface WritingCommand {
  name: WritingCommandName;
  /** Which font, size or color. */
  value?: string;
}

/**
 * The menu items of a writing window, in their order. The shortcuts are those of Apple Mail, and
 * where it has none, those that most mail programs share. An item with `values` opens a menu.
 */
export const writingCommands = [
  { name: 'attach', menu: 'File', label: 'Attach Files…', shortcut: 'CmdOrCtrl+Shift+A' },
  { name: 'delete-draft', menu: 'File', label: 'Delete Draft…' },
  {
    name: 'paste-plain',
    menu: 'Edit',
    label: 'Paste as Plain Text',
    shortcut: 'Alt+CmdOrCtrl+Shift+V',
  },
  { name: 'paste-formatted', menu: 'Edit', label: 'Paste with Formatting' },
  { name: 'cc', menu: 'View', label: 'Cc Field' },
  { name: 'bcc', menu: 'View', label: 'Bcc Field', shortcut: 'Alt+CmdOrCtrl+B' },
  { name: 'send', menu: 'Message', label: 'Send', shortcut: 'CmdOrCtrl+Shift+D' },
  { name: 'send-later', menu: 'Message', label: 'Send Later…' },
  { name: 'font', menu: 'Format', label: 'Font', values: 'fonts' },
  { name: 'size', menu: 'Format', label: 'Size', values: 'sizes' },
  { name: 'color', menu: 'Format', label: 'Text Color', values: 'colors' },
  { name: 'highlight', menu: 'Format', label: 'Highlight', values: 'highlights' },
  { name: 'bold', menu: 'Format', label: 'Bold', shortcut: 'CmdOrCtrl+B', isFirst: true },
  { name: 'italic', menu: 'Format', label: 'Italic', shortcut: 'CmdOrCtrl+I' },
  { name: 'underline', menu: 'Format', label: 'Underline', shortcut: 'CmdOrCtrl+U' },
  {
    name: 'strikethrough',
    menu: 'Format',
    label: 'Strikethrough',
    shortcut: 'CmdOrCtrl+Shift+X',
  },
  {
    name: 'align-left',
    menu: 'Format',
    label: 'Align Left',
    shortcut: 'CmdOrCtrl+Shift+[',
    isFirst: true,
  },
  { name: 'align-center', menu: 'Format', label: 'Center', shortcut: 'CmdOrCtrl+Shift+\\' },
  { name: 'align-right', menu: 'Format', label: 'Align Right', shortcut: 'CmdOrCtrl+Shift+]' },
  {
    name: 'bulleted',
    menu: 'Format',
    label: 'Bulleted List',
    shortcut: 'CmdOrCtrl+Shift+8',
    isFirst: true,
  },
  { name: 'numbered', menu: 'Format', label: 'Numbered List', shortcut: 'CmdOrCtrl+Shift+7' },
  { name: 'indent', menu: 'Format', label: 'Increase Indent', shortcut: 'CmdOrCtrl+]' },
  { name: 'outdent', menu: 'Format', label: 'Decrease Indent', shortcut: 'CmdOrCtrl+[' },
  { name: 'quote', menu: 'Format', label: 'Quote', shortcut: "CmdOrCtrl+'" },
  { name: 'link', menu: 'Format', label: 'Link…', shortcut: 'CmdOrCtrl+K', isFirst: true },
  { name: 'picture', menu: 'Format', label: 'Insert Picture…' },
  {
    name: 'clear',
    menu: 'Format',
    label: 'Clear Formatting',
    shortcut: 'CmdOrCtrl+\\',
    isFirst: true,
  },
] as const satisfies readonly WritingItem[];

export type WritingCommandName =
  | (typeof writingCommands)[number]['name']
  /** Those of the main window that are for the text here. */
  | 'undo'
  | 'redo';

export interface WritingItem extends Omit<MenuCommand, 'otherLabel' | 'role'> {
  values?: keyof typeof textChoices;
  /** Whether a line stands above it. */
  isFirst?: boolean;
}

/** One entry of the menu of a font, a size or a color. The first of each is what text usually has. */
interface TextChoice {
  label: string;
  /** What the style says. Empty when nothing has to be said. */
  value: string;
}

const size = (pixels: number): TextChoice => ({ label: `${pixels}`, value: `${pixels}px` });
const choice = (label: string, value: string): TextChoice => ({ label, value });

/** The fonts are those that most computers have, each with others that look alike. */
export const textChoices = {
  fonts: [
    choice('Helvetica', ''),
    choice('Arial', 'Arial, Helvetica, sans-serif'),
    choice('Verdana', 'Verdana, Geneva, sans-serif'),
    choice('Trebuchet MS', '"Trebuchet MS", Helvetica, sans-serif'),
    choice('Georgia', 'Georgia, serif'),
    choice('Times New Roman', '"Times New Roman", Times, serif'),
    choice('Courier New', '"Courier New", Courier, monospace'),
  ],
  sizes: [choice('14', ''), ...[10, 12, 16, 18, 24, 32].map(size)],
  colors: [
    choice('Black', ''),
    choice('Gray', '#6b6b70'),
    choice('Red', '#c4180c'),
    choice('Orange', '#b45a00'),
    choice('Green', '#1c7a2e'),
    choice('Blue', '#0b57c4'),
    choice('Purple', '#7a35b8'),
  ],
  highlights: [
    choice('None', ''),
    choice('Yellow', '#fff27a'),
    choice('Green', '#c3f0b0'),
    choice('Blue', '#bfe2ff'),
    choice('Pink', '#ffc9dd'),
    choice('Gray', '#e3e3e6'),
  ],
} as const satisfies Record<string, readonly TextChoice[]>;

/** What stands on the one element around the user's text. */
export const usualFont = { family: 'Helvetica, Arial, sans-serif', size: '14px' } as const;
