import type { Menu, MenuItemConstructorOptions } from 'electron';
import {
  answers,
  type CommandName,
  isTextEdit,
  type MenuCommand,
  type MenuState,
  menuCommands,
  messageMenu,
} from '../shared/commands.ts';

interface Actions {
  sendCommand(name: string, isByShortcut: boolean): void;
  resetDemo(): void;
  checkThisMac(): void;
  openSettings(): void;
}

const demoItems = { reset: 'reset-demo', separator: 'after-reset-demo' } as const;

/** The menu bar: the standard menus of a Mac, with MacMail's own items in their places. */
export function menuTemplate(
  platform: NodeJS.Platform,
  commands: readonly MenuCommand[],
  actions: Actions,
): MenuItemConstructorOptions[] {
  const isMac = platform === 'darwin';
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  const item = ({ name, label, shortcut }: MenuCommand): MenuItemConstructorOptions => ({
    id: name,
    label,
    ...(shortcut ? { accelerator: shortcut } : {}),
    click: (_, _window, event) => actions.sendCommand(name, event.triggeredByAccelerator === true),
  });
  const standard = (role: NonNullable<MenuCommand['role']>): MenuItemConstructorOptions => {
    const command = commands.find((one) => one.role === role);
    return command ? item(command) : { role };
  };
  const settingsItem: MenuItemConstructorOptions = {
    label: 'Settings…',
    accelerator: 'CmdOrCtrl+,',
    click: actions.openSettings,
  };
  const menus = new Map<string, MenuItemConstructorOptions[]>([
    [
      'File',
      [
        { id: demoItems.reset, label: 'Reset Demo Mail', click: actions.resetDemo },
        { id: demoItems.separator, type: 'separator' },
        ...(isMac ? [] : [settingsItem, separator]),
        { role: isMac ? 'close' : 'quit' },
      ],
    ],
    [
      'Edit',
      [
        standard('undo'),
        standard('redo'),
        separator,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { id: 'match-style', role: 'pasteAndMatchStyle' },
        standard('delete'),
        standard('selectAll'),
      ],
    ],
    [
      'View',
      [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        separator,
        { role: 'togglefullscreen' },
      ],
    ],
  ]);
  const own = Map.groupBy(
    commands.filter(({ role }) => !role),
    ({ menu }) => menu,
  );
  for (const [menu, ofMenu] of own) {
    const items = ofMenu.map(item);
    const others = menus.get(menu);
    // In the Edit menu of a Mac, searching comes last.
    if (menu === 'Edit' && others) menus.set(menu, [...others, separator, ...items]);
    else menus.set(menu, others ? [...items, separator, ...others] : items);
  }
  return [
    ...(isMac ? [appMenu(settingsItem)] : []),
    ...[...menus].map(([label, submenu]) => ({ label, submenu })),
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Check This Mac…', click: actions.checkThisMac }] },
  ];
}

/** The app's own menu on a Mac. Electron makes it by itself only without the settings. */
function appMenu(settings: MenuItemConstructorOptions): MenuItemConstructorOptions {
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  return {
    role: 'appMenu',
    submenu: [
      { role: 'about' },
      separator,
      settings,
      separator,
      { role: 'services' },
      separator,
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      separator,
      { role: 'quit' },
    ],
  };
}

/** Resetting the demo is offered only while the demo is shown. */
export function showDemoItems(menu: Menu | null, isDemo: boolean): void {
  for (const id of Object.values(demoItems)) {
    const item = menu?.getMenuItemById(id);
    if (item) item.visible = isDemo;
  }
}

const labelOf = ({ name, label, otherLabel }: MenuCommand, { other }: MenuState) =>
  otherLabel && (other as string[]).includes(name) ? otherLabel : label;

/** Fits the menu bar to what the main window can do now. */
export function showMenuState(menu: Menu | null, state: MenuState): void {
  for (const command of menuCommands) {
    const item = menu?.getMenuItemById(command.name);
    if (!item) continue;
    // The self-test's window has text too, and there a list of mail has no say.
    item.enabled = isTextEdit(command.name) || state.enabled.includes(command.name);
    item.label = labelOf(command, state);
  }
}

/** Deleting forever is only for Trash and Junk, and a draft is edited and not answered. */
const isForSome = (name: CommandName) =>
  ['delete-forever', 'edit-draft', ...answers].includes(name);

/** The menu that opens on a message. */
export function messageMenuTemplate(
  state: MenuState,
  choose: (name: CommandName) => void,
): MenuItemConstructorOptions[] {
  return messageMenu.flatMap((name) => {
    const command = menuCommands.find((one) => one.name === name);
    const isEnabled = state.enabled.includes(name);
    // What is never for this kind of message is not even mentioned.
    if (!command || (isForSome(name) && !isEnabled)) return [];
    return { label: labelOf(command, state), enabled: isEnabled, click: () => choose(name) };
  });
}
