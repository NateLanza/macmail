import type { FolderRole } from '../../shared/mail.ts';

export interface ListedFolder {
  path: string;
  name: string;
  /** The flags the server listed the folder with. */
  flags: Iterable<string>;
  /** The flags of XLIST, where the server has that and not SPECIAL-USE. */
  xlistFlags?: Iterable<string>;
}

/** RFC 6154. */
const specialUse: Record<string, FolderRole> = {
  '\\all': 'all',
  '\\archive': 'archive',
  '\\drafts': 'drafts',
  '\\flagged': 'flagged',
  '\\junk': 'junk',
  '\\sent': 'sent',
  '\\trash': 'trash',
};

/** XLIST is older than RFC 6154 and has other names for some. */
const xlist: Record<string, FolderRole> = {
  ...specialUse,
  '\\allmail': 'all',
  '\\spam': 'junk',
  '\\starred': 'flagged',
};

const names: Record<string, FolderRole> = {
  'all mail': 'all',
  archive: 'archive',
  archives: 'archive',
  'deleted items': 'trash',
  'deleted messages': 'trash',
  draft: 'drafts',
  drafts: 'drafts',
  'junk e-mail': 'junk',
  'junk email': 'junk',
  'junk mail': 'junk',
  junk: 'junk',
  sent: 'sent',
  'sent items': 'sent',
  'sent mail': 'sent',
  'sent messages': 'sent',
  spam: 'junk',
  starred: 'flagged',
  trash: 'trash',
};

const byFlag = (flags: Iterable<string> | undefined, table: Record<string, FolderRole>) => {
  for (const flag of flags ?? []) {
    const role = table[flag.toLowerCase()];
    if (role) return role;
  }
  return undefined;
};

/**
 * Finds what each folder is for: by the server's special-use flags, then by XLIST, then by
 * well-known names. A role goes to one folder only, and the stronger sign wins.
 */
export function assignRoles(
  folders: readonly ListedFolder[],
  isGmail: boolean,
): Map<string, FolderRole> {
  const found = new Map<string, FolderRole>();
  const taken = new Set<FolderRole>();
  // Of two folders with an equal claim, the one nearer the top: Sent before Projects/Sent.
  const nearest = folders.toSorted((a, b) => a.path.length - b.path.length);
  const pass = (roleOf: (folder: ListedFolder) => FolderRole | undefined) => {
    for (const folder of nearest) {
      const role = roleOf(folder);
      if (!role || taken.has(role) || found.has(folder.path)) continue;
      found.set(folder.path, role);
      taken.add(role);
    }
  };
  // The one name that the standard itself gives a meaning.
  pass(({ path }) => (path.toUpperCase() === 'INBOX' ? 'inbox' : undefined));
  pass(({ flags }) => byFlag(flags, specialUse));
  pass(({ xlistFlags }) => byFlag(xlistFlags, xlist));
  // Gmail flags all of its own folders, so a label there called Archive or Sent is only a label.
  if (!isGmail) pass(({ name }) => names[name.toLowerCase()]);
  return found;
}
