/** A menu item that sends its command to the window in front, which does the work. */
export interface MenuCommand {
  /** What the window gets, such as `archive`. */
  name: string;
  /** The menu it is in. A menu that is not one of the standard ones is added after View. */
  menu: string;
  label: string;
  /** The label while the item does the opposite, such as for a message that is read. */
  otherLabel?: string;
  /**
   * In Electron's form, such as `CmdOrCtrl+Shift+A`. `Meta` is the Command key on a Mac, and a key
   * that does no harm elsewhere.
   */
  shortcut?: string;
  /** The standard item whose place it takes, for one that a list of mail answers in its own way. */
  role?: 'undo' | 'redo' | 'delete' | 'selectAll';
}

/** The one place to list them, in the order of the menus. The shortcuts are those of Apple Mail. */
export const menuCommands = [
  { name: 'new', menu: 'File', label: 'New Message', shortcut: 'CmdOrCtrl+N' },
  { name: 'undo', menu: 'Edit', label: 'Undo', shortcut: 'CmdOrCtrl+Z', role: 'undo' },
  { name: 'redo', menu: 'Edit', label: 'Redo', shortcut: 'CmdOrCtrl+Shift+Z', role: 'redo' },
  {
    name: 'delete',
    menu: 'Edit',
    label: 'Delete',
    shortcut: 'CmdOrCtrl+Backspace',
    role: 'delete',
  },
  {
    name: 'select-all',
    menu: 'Edit',
    label: 'Select All',
    shortcut: 'CmdOrCtrl+A',
    role: 'selectAll',
  },
  { name: 'search', menu: 'Edit', label: 'Search Mail', shortcut: 'Alt+CmdOrCtrl+F' },
  {
    name: 'sidebar',
    menu: 'View',
    label: 'Hide Sidebar',
    otherLabel: 'Show Sidebar',
    shortcut: 'Ctrl+Meta+S',
  },
  {
    name: 'headers',
    menu: 'View',
    label: 'All Headers',
    otherLabel: 'Default Headers',
    shortcut: 'CmdOrCtrl+Shift+H',
  },
  {
    name: 'source',
    menu: 'View',
    label: 'Raw Source',
    otherLabel: 'Hide Raw Source',
    shortcut: 'Alt+CmdOrCtrl+U',
  },
  { name: 'check', menu: 'Mailbox', label: 'Get New Mail', shortcut: 'CmdOrCtrl+Shift+N' },
  { name: 'inbox', menu: 'Mailbox', label: 'Go to Inbox', shortcut: 'CmdOrCtrl+1' },
  { name: 'outbox', menu: 'Mailbox', label: 'Go to Outbox' },
  { name: 'reply', menu: 'Message', label: 'Reply', shortcut: 'CmdOrCtrl+R' },
  { name: 'reply-all', menu: 'Message', label: 'Reply All', shortcut: 'CmdOrCtrl+Shift+R' },
  { name: 'forward', menu: 'Message', label: 'Forward', shortcut: 'CmdOrCtrl+Shift+F' },
  { name: 'again', menu: 'Message', label: 'Send Again', shortcut: 'CmdOrCtrl+Shift+D' },
  { name: 'edit-draft', menu: 'Message', label: 'Edit Draft' },
  {
    name: 'read',
    menu: 'Message',
    label: 'Mark as Read',
    otherLabel: 'Mark as Unread',
    shortcut: 'CmdOrCtrl+Shift+U',
  },
  {
    name: 'flag',
    menu: 'Message',
    label: 'Flag',
    otherLabel: 'Remove Flag',
    shortcut: 'CmdOrCtrl+Shift+L',
  },
  {
    name: 'junk',
    menu: 'Message',
    label: 'Move to Junk',
    otherLabel: 'Not Junk',
    shortcut: 'CmdOrCtrl+Shift+J',
  },
  { name: 'archive', menu: 'Message', label: 'Archive', shortcut: 'Ctrl+Meta+A' },
  { name: 'move', menu: 'Message', label: 'Move To…', shortcut: 'CmdOrCtrl+Shift+M' },
  { name: 'delete-forever', menu: 'Message', label: 'Delete Forever…' },
  { name: 'undo-send', menu: 'Message', label: 'Undo Send' },
  { name: 'sending-history', menu: 'Message', label: 'Sending History' },
] as const satisfies readonly MenuCommand[];

export type CommandName = (typeof menuCommands)[number]['name'];

const macSigns = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', CmdOrCtrl: '⌘', Meta: '⌘' } as const;

/** A shortcut the way the system writes it in its menus, such as ⇧⌘N. */
export function shortcutLabel(shortcut: string, isMac: boolean): string {
  if (!isMac) return shortcut.replace('CmdOrCtrl', 'Ctrl');
  const parts = shortcut.split('+');
  const key = parts.pop() ?? '';
  // Always in this order, whatever the order in the list above.
  const held = Object.entries(macSigns).filter(([part]) => parts.includes(part));
  return held.map(([, sign]) => sign).join('') + key;
}

export function shortcutText(name: CommandName, isMac: boolean): string {
  const commands: readonly MenuCommand[] = menuCommands;
  return shortcutLabel(commands.find((one) => one.name === name)?.shortcut ?? '', isMac);
}

/** What the menu bar sends to the window. */
export interface ChosenCommand {
  name: CommandName;
  /** False for one that was chosen in the menu. */
  isByShortcut: boolean;
}

export const commandNames = menuCommands.map(({ name }) => name);

/** The commands that open a writing window for the message that is selected. */
export const answers = ['reply', 'reply-all', 'forward', 'again'] as const;

/** The menu that opens on a message in the list. */
export const messageMenu = [
  'edit-draft',
  'reply',
  'reply-all',
  'forward',
  'again',
  'read',
  'flag',
  'archive',
  'junk',
  'move',
  'delete',
  'delete-forever',
  'sending-history',
] as const satisfies readonly CommandName[];

/** What the window tells the main process, so that a menu offers only what can be done. */
export interface MenuState {
  enabled: CommandName[];
  /** Those that show their other label. */
  other: CommandName[];
}

/** What the Edit menu does in a text field, and in the text of a message. */
export const textEdits = ['undo', 'redo', 'delete', 'select-all'] as const;
export type TextEdit = (typeof textEdits)[number];

export const isTextEdit = (name: CommandName): name is TextEdit =>
  (textEdits as readonly CommandName[]).includes(name);
