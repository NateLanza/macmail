import type { Menu, MenuItem } from 'electron';
import { expect, test, vi } from 'vitest';
import {
  type CommandName,
  type MenuCommand,
  type MenuState,
  menuCommands,
} from '../shared/commands.ts';
import {
  folderMenuTemplate,
  menuTemplate,
  messageMenuTemplate,
  showDemoItems,
  showMenuState,
  withoutDeleting,
} from './menu.ts';

const commands: MenuCommand[] = [
  { name: 'archive', menu: 'Message', label: 'Archive', shortcut: 'CmdOrCtrl+E' },
  { name: 'find', menu: 'Edit', label: 'Find' },
];

function setUp(platform: NodeJS.Platform, list = commands) {
  const actions = {
    sendCommand: vi.fn(),
    resetDemo: vi.fn(),
    checkThisMac: vi.fn(),
    openSettings: vi.fn(),
  };
  const menus = menuTemplate(platform, list, actions);
  const items = menus.flatMap(({ submenu }) => (Array.isArray(submenu) ? submenu : []));
  const choose = (label: string, triggeredByAccelerator = false) =>
    items
      .find((one) => one.label === label)
      ?.click?.({} as MenuItem, undefined, { triggeredByAccelerator });
  return { actions, choose, items, names: menus.map(({ label, role }) => label ?? role) };
}

test('has the standard menus, and those of the commands after View', () => {
  expect(setUp('darwin', []).names).toEqual([
    'appMenu',
    'File',
    'Edit',
    'View',
    'windowMenu',
    'help',
  ]);
  expect(setUp('linux').names).toEqual(['File', 'Edit', 'View', 'Message', 'windowMenu', 'help']);
});

test('a command is in its menu with its shortcut, and sends its name and how it was chosen', () => {
  const { actions, choose, items } = setUp('darwin');
  expect(items.find(({ label }) => label === 'Archive')?.accelerator).toBe('CmdOrCtrl+E');
  choose('Archive');
  choose('Find', true);
  expect(actions.sendCommand.mock.calls).toEqual([
    ['archive', false],
    ['find', true],
  ]);
  choose('Reset Demo Mail');
  choose('Check This Mac…');
  expect(actions.resetDemo).toHaveBeenCalledOnce();
  expect(actions.checkThisMac).toHaveBeenCalledOnce();
});

test('the commands of the Edit menu take the places of the standard items', () => {
  const edit = menuTemplate('darwin', menuCommands, {
    sendCommand: vi.fn(),
    resetDemo: vi.fn(),
    checkThisMac: vi.fn(),
    openSettings: vi.fn(),
  }).find(({ label }) => label === 'Edit')?.submenu;
  const items = Array.isArray(edit) ? edit : [];
  expect(items.map(({ label, role, type }) => label ?? role ?? type)).toEqual([
    'Undo',
    'Redo',
    'separator',
    'cut',
    'copy',
    'paste',
    'pasteAndMatchStyle',
    'Delete',
    'Select All',
    'separator',
    'Search Mail',
  ]);
});

test('the settings are in the menu of the app on a Mac, and in the File menu elsewhere', () => {
  // The first menu is that of the app on a Mac.
  for (const platform of ['darwin', 'linux'] as const) {
    const openSettings = vi.fn();
    const actions = { sendCommand: vi.fn(), resetDemo: vi.fn(), checkThisMac: vi.fn() };
    const submenu = menuTemplate(platform, [], { ...actions, openSettings })[0]?.submenu;
    const items = Array.isArray(submenu) ? submenu : [];
    const item = items.find(({ label }) => label === 'Settings…');
    expect(item?.accelerator).toBe('CmdOrCtrl+,');
    item?.click?.({} as MenuItem, undefined, {});
    expect(openSettings).toHaveBeenCalledOnce();
  }
});

test('resetting the demo is offered only in the demo', () => {
  const reset = { visible: true };
  const separator = { visible: true };
  const other = { visible: true };
  const items: Record<string, { visible: boolean }> = {
    'reset-demo': reset,
    'after-reset-demo': separator,
    archive: other,
  };
  const ids = setUp('darwin').items.flatMap(({ id }) => id ?? []);
  expect(ids).toEqual(expect.arrayContaining(Object.keys(items)));
  const menu = { getMenuItemById: (id: string) => items[id] ?? null } as unknown as Menu;
  showDemoItems(menu, false);
  expect([reset, separator, other]).toEqual([
    { visible: false },
    { visible: false },
    { visible: true },
  ]);
  showDemoItems(menu, true);
  expect(reset.visible).toBe(true);
});

test('no two commands have the same name or shortcut', () => {
  const commands: readonly MenuCommand[] = menuCommands;
  const shortcuts = commands.flatMap(({ shortcut }) => shortcut ?? []);
  expect(new Set(shortcuts).size).toBe(shortcuts.length);
  expect(new Set(commands.map(({ name }) => name)).size).toBe(commands.length);
});

const state: MenuState = { enabled: ['archive', 'read'], other: ['read'] };

test('the menu bar offers what the window can do, and text can always be edited', () => {
  const items = new Map(menuCommands.map(({ name }) => [name, { enabled: true, label: '' }]));
  const menu = { getMenuItemById: (id: CommandName) => items.get(id) ?? null };
  showMenuState(menu as unknown as Menu, state);
  const on = [...items].filter(([, { enabled }]) => enabled).map(([name]) => name);
  expect(on).toEqual(['undo', 'redo', 'delete', 'select-all', 'read', 'archive']);
  expect(items.get('read')?.label).toBe('Mark as Unread');
  expect(items.get('flag')?.label).toBe('Flag');
  showMenuState(null, state);
});

test('the menu of a message has its commands, and deleting forever only where that is possible', () => {
  const choose = vi.fn();
  const items = messageMenuTemplate(state, choose);
  expect(items.map(({ label, enabled }) => `${label} ${enabled}`)).toEqual([
    'Mark as Unread true',
    'Flag false',
    'Archive true',
    'Move to Junk false',
    'Move To… false',
    'Delete false',
  ]);
  items[2]?.click?.({} as MenuItem, undefined, { triggeredByAccelerator: false });
  expect(choose).toHaveBeenCalledWith('archive');
  const inTrash = messageMenuTemplate({ enabled: ['delete-forever'], other: [] }, choose);
  expect(inTrash.at(-1)?.label).toBe('Delete Forever…');
});

test('the menu of a message has its history only when there is one', () => {
  const labels = (enabled: CommandName[]) =>
    messageMenuTemplate({ enabled, other: [] }, vi.fn()).map(({ label }) => label);
  expect(labels(['read'])).not.toContain('Sending History');
  expect(labels(['read', 'sending-history'])).toContain('Sending History');
});

test('the menu of a message has the light background only where it does something', () => {
  const labels = (enabled: CommandName[], other: CommandName[] = []) =>
    messageMenuTemplate({ enabled, other }, vi.fn()).map(({ label }) => label);
  expect(labels(['source']).join()).not.toContain('Background');
  expect(labels(['source', 'light-background']).slice(-2)).toEqual([
    'Raw Source',
    'Show on Light Background',
  ]);
  expect(labels(['light-background'], ['light-background']).at(-1)).toBe('Show on Dark Background');
});

test('an item with a check mark shows what the window says, and not that it was chosen', () => {
  const check: MenuCommand = { name: 'organize', menu: 'View', label: 'Organize', isCheck: true };
  const { items, actions } = setUp('darwin', [check]);
  const item = items.find(({ label }) => label === 'Organize');
  expect(item?.type).toBe('checkbox');
  // The system has turned it on before it says that it was chosen.
  const chosen = { checked: true } as MenuItem;
  item?.click?.(chosen, undefined, {});
  expect(chosen.checked).toBe(false);
  expect(actions.sendCommand).toHaveBeenCalledWith('organize', false);

  const shown = { enabled: false, label: '', checked: false };
  const menu = { getMenuItemById: (id: string) => (id === 'organize' ? shown : null) };
  showMenuState(menu as unknown as Menu, { enabled: ['organize'], other: ['organize'] });
  expect(shown).toMatchObject({ enabled: true, checked: true });
  showMenuState(menu as unknown as Menu, { enabled: ['organize'], other: [] });
  expect(shown.checked).toBe(false);
});

test('the menu of a folder names emptying only for Trash and Junk, and where it is allowed', () => {
  const labels = (state: MenuState) =>
    folderMenuTemplate(state, vi.fn()).map(({ label, enabled }) => `${label} ${enabled}`);
  const inTrash: MenuState = { enabled: ['new-folder', 'empty-trash'], other: [] };
  const others = ['New Folder… true', 'Rename Folder… false', 'Delete Folder… false'];
  expect(labels(inTrash)).toEqual([...others, 'Empty Trash… true']);
  expect(labels(withoutDeleting(inTrash))).toEqual(others);
});

test('a command with a second shortcut has an item for it that nobody sees', () => {
  const { actions, items } = setUp('darwin', [
    {
      ...{ name: 'bigger', menu: 'View', label: 'Make Text Bigger' },
      ...{ shortcut: 'CmdOrCtrl+Plus', hiddenShortcut: 'CmdOrCtrl+=' },
    },
  ]);
  const both = items.filter(({ accelerator }) => /Plus|=/.test(String(accelerator)));
  expect(both.map(({ accelerator, visible = true }) => [accelerator, visible])).toEqual([
    ['CmdOrCtrl+Plus', true],
    ['CmdOrCtrl+=', false],
  ]);
  both[1]?.click?.({} as MenuItem, undefined, { triggeredByAccelerator: true });
  expect(actions.sendCommand).toHaveBeenCalledWith('bigger', true);
});
