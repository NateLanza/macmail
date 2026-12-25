import type { MailFolder } from './mail.ts';
import { inside } from './text.ts';

type Folder = Pick<MailFolder, 'path' | 'delimiter' | 'role'>;

const longestName = 200;

/** Whether a folder is somewhere below another. */
export const isBelow = (path: string, { path: above, delimiter }: Omit<Folder, 'role'>) =>
  delimiter !== '' && path.startsWith(above + delimiter);

export const pathIn = (parent: Pick<Folder, 'path' | 'delimiter'> | undefined, name: string) =>
  parent ? parent.path + parent.delimiter + name : name;

/** The path without its last part, or an empty text for a folder at the top. */
export function parentPath({ path, delimiter }: Omit<Folder, 'role'>): string {
  return delimiter === '' ? '' : path.slice(0, Math.max(0, path.lastIndexOf(delimiter)));
}

/**
 * Whether the app or the server needs a folder where it is, under its name: the special ones, those
 * that hold one, and on Gmail all that is where All Mail is, such as Important.
 */
export function isFixed(folder: Folder, folders: readonly Folder[]): boolean {
  const all = folders.find(({ role }) => role === 'all');
  const [gmailOwn] = all?.delimiter ? all.path.split(all.delimiter) : [];
  const [top] = folder.delimiter ? folder.path.split(folder.delimiter) : [folder.path];
  return (
    folder.role !== null ||
    folder.path.toUpperCase() === 'INBOX' ||
    (gmailOwn !== undefined && gmailOwn !== all?.path && top === gmailOwn) ||
    folders.some(({ role, path }) => role !== null && isBelow(path, folder))
  );
}

/** What is wrong with a name for a folder in that place, as a sentence, or undefined. */
export function nameProblem(
  name: string,
  path: string,
  folders: readonly Folder[],
): string | undefined {
  const delimiter = folders.find((folder) => folder.delimiter !== '')?.delimiter ?? '/';
  if (name.trim() === '') return 'Type a name for the folder.';
  if (name.length > longestName) return 'The name is too long.';
  if (name.includes(delimiter)) return `The name must not have “${delimiter}” in it.`;
  // The first two stand for any name when folders are listed.
  if (/[*%\\"\p{Cc}]/u.test(name)) return 'The name must not have *, %, " or \\ in it.';
  // Some servers take no notice of upper and lower case.
  const isTaken = folders.some((folder) => folder.path.toLowerCase() === path.toLowerCase());
  return isTaken ? `There is a folder “${inside(name)}” already.` : undefined;
}
