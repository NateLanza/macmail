import type { Menu, MenuItem, MenuItemConstructorOptions } from 'electron';
import { expect, test, vi } from 'vitest';
import { menuCommands } from '../shared/commands.ts';
import { textChoices, writingCommands } from '../shared/writing.ts';
import { menuTemplate } from './menu.ts';
import { showWritingItems, withWritingItems } from './writingMenu.ts';

function setUp() {
  const choose = vi.fn();
  const none = () => {};
  const actions = {
    ...{ sendCommand: none, resetDemo: none, checkThisMac: none, openSettings: none },
  };
  const menus = withWritingItems(menuTemplate('darwin', menuCommands, actions), choose);
  const itemsOf = (label: string) =>
    (menus.find((menu) => menu.label === label)?.submenu ?? []) as MenuItemConstructorOptions[];
  return { choose, itemsOf, menus };
}

const press = (item: MenuItemConstructorOptions | undefined) =>
  item?.click?.({} as MenuItem, undefined, {});

test('every command of a writing window is in the menu bar, hidden until one is in front', () => {
  const { itemsOf, menus } = setUp();
  for (const { name, menu, label } of writingCommands) {
    const item = itemsOf(menu).find(({ id }) => id === `writing-${name}`);
    expect(item, name).toMatchObject({ label, visible: false });
  }
  expect(menus.map(({ label, role }) => label ?? role)).toEqual([
    'appMenu',
    'File',
    'Edit',
    'View',
    'Mailbox',
    'Message',
    'Format',
    'windowMenu',
    'help',
  ]);
  const edit = itemsOf('Edit');
  const at = edit.findIndex(({ role }) => role === 'pasteAndMatchStyle');
  expect(edit.slice(at + 1, at + 3).map(({ label }) => label)).toEqual([
    'Paste as Plain Text',
    'Paste with Formatting',
  ]);
});

test('an item says which command it is, and one of a font or color which', () => {
  const { choose, itemsOf } = setUp();
  const format = itemsOf('Format');
  press(format.find(({ label }) => label === 'Bold'));
  const fonts = format.find(({ label }) => label === 'Font')?.submenu;
  const items = Array.isArray(fonts) ? fonts : [];
  expect(items.map(({ label }) => label)).toEqual(textChoices.fonts.map(({ label }) => label));
  press(items.find(({ label }) => label === 'Georgia'));
  expect(choose.mock.calls).toEqual([
    [{ name: 'bold' }],
    [{ name: 'font', value: 'Georgia, serif' }],
  ]);
});

test('no two items with the same shortcut are seen at a time', () => {
  const { menus } = setUp();
  const items = new Map<string, MenuItemConstructorOptions>();
  const all = menus.flatMap((menu) => [menu, ...((menu.submenu ?? []) as (typeof menu)[])]);
  for (const item of all) if (item.id) items.set(item.id, item);
  const menu = { getMenuItemById: (id: string) => items.get(id) ?? null } as unknown as Menu;
  const isSeen = (id: string) => items.get(id)?.visible;
  showWritingItems(menu, true);
  expect([isSeen('writing-bold'), isSeen('writing-Format'), isSeen('match-style')]).toEqual([
    true,
    true,
    false,
  ]);
  showWritingItems(menu, false);
  expect([isSeen('writing-bold'), isSeen('writing-Format'), isSeen('match-style')]).toEqual([
    false,
    false,
    true,
  ]);
  for (const item of items.values()) {
    if (item.id?.startsWith('writing-') && item.accelerator) {
      expect([item.registerAccelerator, item.acceleratorWorksWhenHidden]).toEqual([false, false]);
    }
  }
});
