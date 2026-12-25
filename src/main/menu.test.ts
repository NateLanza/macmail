import type { MenuItem } from 'electron';
import { expect, test, vi } from 'vitest';
import type { MenuCommand } from '../shared/commands.ts';
import { menuTemplate } from './menu.ts';

const commands: MenuCommand[] = [
  { name: 'archive', menu: 'Message', label: 'Archive', shortcut: 'CmdOrCtrl+E' },
  { name: 'find', menu: 'Edit', label: 'Find' },
];

function setUp(platform: NodeJS.Platform, list = commands) {
  const actions = { sendCommand: vi.fn(), resetDemo: vi.fn(), checkThisMac: vi.fn() };
  const menus = menuTemplate(platform, list, actions);
  const items = menus.flatMap(({ submenu }) => (Array.isArray(submenu) ? submenu : []));
  const choose = (label: string) =>
    items
      .find((one) => one.label === label)
      ?.click?.({} as MenuItem, undefined, { triggeredByAccelerator: false });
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

test('a command is in its menu with its shortcut and sends its name', () => {
  const { actions, choose, items } = setUp('darwin');
  expect(items.find(({ label }) => label === 'Archive')?.accelerator).toBe('CmdOrCtrl+E');
  choose('Archive');
  choose('Find');
  expect(actions.sendCommand.mock.calls).toEqual([['archive'], ['find']]);
  choose('Reset Demo Mail');
  choose('Check This Mac…');
  expect(actions.resetDemo).toHaveBeenCalledOnce();
  expect(actions.checkThisMac).toHaveBeenCalledOnce();
});
