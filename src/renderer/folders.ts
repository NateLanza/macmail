import type { Account, FolderRole, MailFolder } from '../shared/mail.ts';

/** The order of the special folders, and what Apple Mail calls them. */
const roleNames = {
  inbox: 'Inbox',
  flagged: 'Flagged',
  drafts: 'Drafts',
  sent: 'Sent',
  archive: 'Archive',
  all: 'All Mail',
  junk: 'Junk',
  trash: 'Trash',
} as const satisfies Record<FolderRole, string>;

const roleOrder = Object.keys(roleNames) as FolderRole[];

export const folderName = ({ role, name }: Pick<MailFolder, 'role' | 'name'>) =>
  role ? roleNames[role] : name;

/** The number beside a folder. Zero shows as nothing. */
export function folderCount({ role, total, unread }: MailFolder): number {
  if (role === 'sent' || role === 'trash') return 0;
  return role === 'drafts' ? total : unread;
}

export interface FolderNode {
  folder: MailFolder;
  children: FolderNode[];
}

/**
 * The special folders in their order, and then the user's own as a tree. A folder below a special
 * one, as some servers put all of them below the Inbox, stands at the top.
 */
export function folderTree(folders: readonly MailFolder[]): FolderNode[] {
  const special = roleOrder.flatMap((role) => folders.filter((folder) => folder.role === role));
  const own = new Map<string, FolderNode>();
  for (const folder of folders) if (!folder.role) own.set(folder.path, { folder, children: [] });
  const top: FolderNode[] = [];
  for (const node of own.values()) {
    const { path, delimiter } = node.folder;
    const parts = delimiter ? path.split(delimiter) : [path];
    let parent: FolderNode | undefined;
    while (!parent && parts.length > 1) {
      parts.pop();
      parent = own.get(parts.join(delimiter));
    }
    (parent?.children ?? top).push(node);
  }
  const sort = (nodes: FolderNode[]) => {
    nodes.sort((a, b) =>
      a.folder.name.localeCompare(b.folder.name, undefined, { numeric: true, sensitivity: 'base' }),
    );
    for (const { children } of nodes) sort(children);
  };
  sort(top);
  // A folder that holds neither mail nor folders, such as one whose folders are all special.
  const isUseful = ({ folder, children }: FolderNode) => folder.selectable || children.length > 0;
  return [...special.map((folder) => ({ folder, children: [] })), ...top.filter(isUseful)];
}

export const folderKey = (account: string, path: string) => `${account}\n${path}`;

export interface SidebarRow {
  account: string;
  node: FolderNode;
  key: string;
  parent: string | undefined;
}

/** What can be seen of the trees, from top to bottom, for the arrow keys. */
export function visibleRows(
  accounts: readonly Account[],
  folders: Readonly<Record<string, readonly MailFolder[]>>,
  open: ReadonlySet<string>,
): SidebarRow[] {
  const rows: SidebarRow[] = [];
  const add = (account: string, nodes: readonly FolderNode[], parent?: string) => {
    for (const node of nodes) {
      const key = folderKey(account, node.folder.path);
      rows.push({ account, node, key, parent });
      if (open.has(key)) add(account, node.children, key);
    }
  };
  for (const { id } of accounts) add(id, folderTree(folders[id] ?? []));
  return rows;
}

/**
 * The folder to file a message from that was found by a search. A label or the Inbox comes before
 * the places where Gmail has everything, because leaving those means something else.
 */
export function placeOf(paths: readonly string[], folders: readonly MailFolder[]): string {
  const rank = (path: string) => {
    const role = folders.find((folder) => folder.path === path)?.role;
    if (role === 'inbox') return 0;
    if (role === 'flagged') return 2;
    return role === 'all' ? 3 : 1;
  };
  return paths.toSorted((a, b) => rank(a) - rank(b))[0] ?? '';
}

/** Where a found message is, in words. All Mail is only named when it is nowhere else. */
export function placeNames(paths: readonly string[], folders: readonly MailFolder[]): string {
  const holding = folders.filter(({ path }) => paths.includes(path));
  const telling = holding.filter(({ role }) => role !== 'all' && role !== 'flagged');
  return (telling.length > 0 ? telling : holding).map(folderName).join(', ');
}

export interface FolderChoice {
  folder: MailFolder;
  name: string;
  /** The folders it is in, for one that is not at the top. */
  above: string;
}

/** Where messages can go, in the order of the sidebar. Every word typed has to be in the path. */
export function folderChoices(
  folders: readonly MailFolder[],
  from: string | undefined,
  typed: string,
): FolderChoice[] {
  const words = typed.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const choices: FolderChoice[] = [];
  const add = (nodes: readonly FolderNode[], above: readonly string[]) => {
    for (const { folder, children } of nodes) {
      const name = folderName(folder);
      const whole = [...above, name, folder.name].join(' ').toLocaleLowerCase();
      const isWanted = words.every((word) => whole.includes(word));
      if (folder.selectable && folder.path !== from && isWanted) {
        choices.push({ folder, name, above: above.join(' › ') });
      }
      add(children, [...above, name]);
    }
  };
  add(folderTree(folders), []);
  return choices;
}
