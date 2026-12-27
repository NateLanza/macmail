import type { Menu, MenuItemConstructorOptions } from 'electron';
import {
  answers,
  type CommandName,
  folderMenu,
  isTextEdit,
  type MenuCommand,
  type MenuState,
  menuCommands,
  messageMenu,
} from '../shared/commands.ts';
import { type DemoServerMode, demoServerModes } from '../shared/outbox.ts';

interface Actions {
  sendCommand(name: string, isByShortcut: boolean): void;
  resetDemo(): void;
  checkThisMac(): void;
  openSettings(): void;
}

const demoItems = {
  reset: 'reset-demo',
  servers: 'demo-mode',
  separator: 'after-reset-demo',
} as const;

/** The item with the other shortcut of a command, which is never seen. */
const hiddenId = (name: string) => `${name}-hidden`;

const demoModes = Object.keys(demoServerModes) as DemoServerMode[];
const idOfMode = (mode: DemoServerMode) => `${demoItems.servers}-${mode}`;

/** The submenu that makes the servers of the demo fail. */
export const demoServersItem = (
  choose: (mode: DemoServerMode) => void,
): MenuItemConstructorOptions => ({
  id: demoItems.servers,
  label: 'Demo Servers',
  submenu: demoModes.map((mode) => ({
    id: idOfMode(mode),
    label: demoServerModes[mode],
    type: 'radio',
    click: () => choose(mode),
  })),
});

export function showDemoServers(menu: Menu | null, mode: DemoServerMode | null): void {
  const item = mode && menu?.getMenuItemById(idOfMode(mode));
  // The others of the group are turned off by this.
  if (item) item.checked = true;
}

/**
 * The menu bar: the standard menus of a Mac, with MacMail's own items in their places. `demo` comes
 * after resetting the demo.
 */
export function menuTemplate(
  platform: NodeJS.Platform,
  commands: readonly MenuCommand[],
  actions: Actions,
  demo: MenuItemConstructorOptions[] = [],
): MenuItemConstructorOptions[] {
  const isMac = platform === 'darwin';
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  const item = (command: MenuCommand): MenuItemConstructorOptions => {
    const { name, label, shortcut, isCheck } = command;
    return {
      id: name,
      label,
      ...(shortcut ? { accelerator: shortcut } : {}),
      ...(isCheck ? { type: 'checkbox' } : {}),
      click: (menuItem, _window, event) => {
        // The window says whether it is on. The system has changed the mark already.
        if (isCheck) menuItem.checked = !menuItem.checked;
        actions.sendCommand(name, event.triggeredByAccelerator === true);
      },
    };
  };
  const items = (command: MenuCommand): MenuItemConstructorOptions[] => {
    const { name, hiddenShortcut } = command;
    if (!hiddenShortcut) return [item(command)];
    const hidden = {
      ...{ id: hiddenId(name), accelerator: hiddenShortcut },
      ...{ visible: false, acceleratorWorksWhenHidden: true },
    };
    return [item(command), { ...item(command), ...hidden }];
  };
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
        ...demo,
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
    ['View', [{ role: 'togglefullscreen' }]],
  ]);
  const own = Map.groupBy(
    commands.filter(({ role }) => !role),
    ({ menu }) => menu,
  );
  for (const [menu, ofMenu] of own) {
    const some = ofMenu.flatMap(items);
    const others = menus.get(menu);
    // In the Edit menu of a Mac, searching comes last.
    if (menu === 'Edit' && others) menus.set(menu, [...others, separator, ...some]);
    else menus.set(menu, others ? [...some, separator, ...others] : some);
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

/** What is about the demo is offered only while the demo is shown. */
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
    const hidden = menu?.getMenuItemById(hiddenId(command.name));
    if (hidden) hidden.enabled = state.enabled.includes(command.name);
    // The self-test's window has text too, and there a list of mail has no say.
    item.enabled = isTextEdit(command.name) || state.enabled.includes(command.name);
    item.label = labelOf(command, state);
    if ((command as MenuCommand).isCheck) item.checked = state.other.includes(command.name);
  }
}

const deletingAll: readonly CommandName[] = ['empty-trash', 'empty-junk'];

/** Emptying a folder is only offered where the settings allow deleting forever. */
export const withoutDeleting = (state: MenuState): MenuState => ({
  ...state,
  enabled: state.enabled.filter((name) => !deletingAll.includes(name)),
});

/**
 * Deleting forever is only for Trash and Junk, a draft is edited and not answered, only what this
 * app sent has a history of sending, and the headers, the source and the light background are those
 * of an open message. Elsewhere they are not even mentioned.
 */
const rare: readonly CommandName[] = [
  'delete-forever',
  'edit-draft',
  'sending-history',
  'headers',
  'source',
  'light-background',
  ...answers,
  ...deletingAll,
];

/** The menu that opens on a message. */
export const messageMenuTemplate = (state: MenuState, choose: (name: CommandName) => void) =>
  smallMenu(messageMenu, state, choose);

/** The menu that opens on a folder. */
export const folderMenuTemplate = (state: MenuState, choose: (name: CommandName) => void) =>
  smallMenu(folderMenu, state, choose);

function smallMenu(
  names: readonly CommandName[],
  state: MenuState,
  choose: (name: CommandName) => void,
): MenuItemConstructorOptions[] {
  return names.flatMap((name) => {
    const command = menuCommands.find((one) => one.name === name);
    const isEnabled = state.enabled.includes(name);
    if (!command || (rare.includes(name) && !isEnabled)) return [];
    return { label: labelOf(command, state), enabled: isEnabled, click: () => choose(name) };
  });
}
