import type { MenuItemConstructorOptions } from 'electron';
import type { MenuCommand } from '../shared/commands.ts';

interface Actions {
  sendCommand(name: string): void;
  resetDemo(): void;
  checkThisMac(): void;
}

/** The menu bar: the standard menus of a Mac, with MacMail's own items in their places. */
export function menuTemplate(
  platform: NodeJS.Platform,
  commands: readonly MenuCommand[],
  actions: Actions,
): MenuItemConstructorOptions[] {
  const isMac = platform === 'darwin';
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  const menus = new Map<string, MenuItemConstructorOptions[]>([
    [
      'File',
      [
        { label: 'Reset Demo Mail', click: actions.resetDemo },
        separator,
        { role: isMac ? 'close' : 'quit' },
      ],
    ],
    [
      'Edit',
      [
        { role: 'undo' },
        { role: 'redo' },
        separator,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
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
  const own = new Map<string, MenuItemConstructorOptions[]>();
  for (const { menu, name, label, shortcut } of commands) {
    const items = own.get(menu) ?? [];
    items.push({
      label,
      ...(shortcut ? { accelerator: shortcut } : {}),
      click: () => actions.sendCommand(name),
    });
    own.set(menu, items);
  }
  for (const [menu, items] of own) {
    const standard = menus.get(menu);
    menus.set(menu, standard ? [...items, separator, ...standard] : items);
  }
  return [
    ...(isMac ? [{ role: 'appMenu' } as const] : []),
    ...[...menus].map(([label, submenu]) => ({ label, submenu })),
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Check This Mac…', click: actions.checkThisMac }] },
  ];
}
