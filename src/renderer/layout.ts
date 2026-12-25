/** What the window remembers of itself. It holds no mail, only sizes and which folders are open. */
export interface Layout {
  /** Widths in pixels, as the user set them. A small window shows less. */
  sidebar: number;
  list: number;
  isSidebarShown: boolean;
  /** In every list, the messages of a conversation are one row. */
  isByConversation: boolean;
  /** The folders whose own folders can be seen, by `folderKey`. */
  openFolders: string[];
}

export const usualLayout: Layout = {
  sidebar: 216,
  list: 344,
  isSidebarShown: true,
  isByConversation: true,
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
    const { sidebar, list, isSidebarShown, isByConversation, openFolders } = {
      ...usualLayout,
      ...saved,
    };
    if (!Number.isFinite(sidebar) || !Number.isFinite(list)) return usualLayout;
    return {
      sidebar,
      list,
      isSidebarShown: isSidebarShown !== false,
      isByConversation: isByConversation !== false,
      openFolders: Array.isArray(openFolders) ? openFolders.map(String) : [],
    };
  } catch {
    return usualLayout;
  }
}

export const saveLayout = (storage: Pick<Storage, 'setItem'>, layout: Layout) =>
  storage.setItem(key, JSON.stringify(layout));
