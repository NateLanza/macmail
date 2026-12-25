/** A menu item that sends its command to the window in front, which does the work. */
export interface MenuCommand {
  /** What the window gets, such as `archive`. */
  name: string;
  /** The menu it is in. A menu that is not one of the standard ones is added after View. */
  menu: string;
  label: string;
  /** In Electron's form, such as `CmdOrCtrl+Shift+A`. */
  shortcut?: string;
}

/** The one place to list them, in the order of the menus. */
export const menuCommands: readonly MenuCommand[] = [];
