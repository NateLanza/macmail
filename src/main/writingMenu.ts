import type { Menu, MenuItemConstructorOptions } from 'electron';
import {
  textChoices,
  type WritingCommand,
  type WritingItem,
  writingCommands,
} from '../shared/writing.ts';

const idOf = (name: string) => `writing-${name}`;
/** The menu that only a writing window has. */
const formatMenu = 'Format';
const separatorId = (menu: string) => idOf(`${menu}-separator`);

/**
 * Adds to the menu bar what is for a writing window. All of it is hidden until such a window is in
 * front. The page of the window hears its shortcuts before the menu does. So the menu only shows
 * them where it could not tell two items with the same shortcut apart.
 */
export function withWritingItems(
  menus: readonly MenuItemConstructorOptions[],
  choose: (command: WritingCommand) => void,
): MenuItemConstructorOptions[] {
  const toItem = (item: WritingItem): MenuItemConstructorOptions[] => {
    const { name, label, shortcut, values, isFirst } = item as (typeof writingCommands)[number] &
      WritingItem;
    return [
      ...(isFirst ? [{ type: 'separator' as const }] : []),
      {
        id: idOf(name),
        label,
        visible: false,
        ...(shortcut
          ? {
              accelerator: shortcut,
              registerAccelerator: false,
              acceleratorWorksWhenHidden: false,
            }
          : {}),
        ...(values
          ? {
              submenu: textChoices[values].map(({ label, value }) => ({
                label,
                click: () => choose({ name, value }),
              })),
            }
          : { click: () => choose({ name }) }),
      },
    ];
  };
  const byMenu = Map.groupBy(writingCommands as readonly WritingItem[], ({ menu }) => menu);
  const withItems = menus.map((menu): MenuItemConstructorOptions => {
    const items = byMenu.get(menu.label ?? '')?.flatMap(toItem);
    if (!items || !Array.isArray(menu.submenu)) return menu;
    if (menu.label === 'Edit') {
      const at = menu.submenu.findIndex(({ role }) => role === 'pasteAndMatchStyle') + 1;
      return { ...menu, submenu: menu.submenu.toSpliced(at, 0, ...items) };
    }
    const separator = { id: separatorId(menu.label ?? ''), type: 'separator', visible: false };
    return {
      ...menu,
      submenu: [...items, separator as MenuItemConstructorOptions, ...menu.submenu],
    };
  });
  const format: MenuItemConstructorOptions = {
    id: idOf(formatMenu),
    label: formatMenu,
    visible: false,
    submenu: byMenu.get(formatMenu)?.flatMap(toItem) ?? [],
  };
  const at = withItems.findIndex(({ role }) => role === 'windowMenu');
  return withItems.toSpliced(at, 0, format);
}

export function showWritingItems(menu: Menu | null, isWriting: boolean): void {
  const ids = [
    ...writingCommands.map(({ name }) => idOf(name)),
    ...writingCommands.map(({ menu }) => separatorId(menu)),
    idOf(formatMenu),
  ];
  for (const id of ids) {
    const item = menu?.getMenuItemById(id);
    if (item) item.visible = isWriting;
  }
  // The standard item with the same shortcut as "Paste as Plain Text".
  const matching = menu?.getMenuItemById('match-style');
  if (matching) matching.visible = !isWriting;
}
