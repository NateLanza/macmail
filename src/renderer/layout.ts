import type { MenuState } from '../shared/commands.ts';

/** What the window remembers of itself. It holds no mail, only sizes and which folders are open. */
export interface Layout {
  /** Widths in pixels, as the user set them. A small window shows less. */
  sidebar: number;
  list: number;
  isSidebarShown: boolean;
  /** How large the text of messages is, in percent, with their pictures. One of `zooms`. */
  zoom: number;
  /** The folders whose own folders can be seen, by `folderKey`. */
  openFolders: string[];
}

export const usualLayout: Layout = {
  sidebar: 216,
  list: 344,
  isSidebarShown: true,
  zoom: 100,
  openFolders: [],
};

const least = { sidebar: 160, list: 230, message: 290 } as const;
const most = { sidebar: 400, list: 640 } as const;

const between = (low: number, value: number, high: number) =>
  Math.round(Math.max(low, Math.min(value, high)));

/** The widths that fit into a window. The message gives way first, then the list. */
export function paneWidths(
  { sidebar, list, isSidebarShown }: Layout,
  window: number,
): { sidebar: number; list: number } {
  const room = window - least.message;
  const side = isSidebarShown
    ? between(least.sidebar, sidebar, Math.min(most.sidebar, room - least.list))
    : 0;
  return { sidebar: side, list: between(least.list, list, Math.min(most.list, room - side)) };
}

const key = 'layout';

export function readLayout(storage: Pick<Storage, 'getItem'>): Layout {
  try {
    const saved = JSON.parse(storage.getItem(key) ?? '{}') as Partial<Layout>;
    const { sidebar, list, isSidebarShown, zoom, openFolders } = {
      ...usualLayout,
      ...saved,
    };
    if (!Number.isFinite(sidebar) || !Number.isFinite(list)) return usualLayout;
    return {
      sidebar,
      list,
      isSidebarShown: isSidebarShown !== false,
      zoom: zooms.includes(zoom) ? zoom : usualLayout.zoom,
      openFolders: Array.isArray(openFolders) ? openFolders.map(String) : [],
    };
  } catch {
    return usualLayout;
  }
}

export const saveLayout = (storage: Pick<Storage, 'setItem'>, layout: Layout) =>
  storage.setItem(key, JSON.stringify(layout));

const zooms = [50, 75, 100, 125, 150, 175, 200, 250, 300];

/** The text sizes that the three menu items lead to. Undefined where one would change nothing. */
export function zoomsFrom(zoom: number) {
  const at = zooms.indexOf(zoom);
  return {
    bigger: zooms[at + 1],
    smaller: zooms[at - 1],
    'normal-size': zoom === usualLayout.zoom ? undefined : usualLayout.zoom,
  };
}

export type ZoomCommand = keyof ReturnType<typeof zoomsFrom>;

export const zoomCommands = (zoom: number): MenuState['enabled'] =>
  Object.entries(zoomsFrom(zoom)).flatMap(([name, to]) => (to ? (name as ZoomCommand) : []));
