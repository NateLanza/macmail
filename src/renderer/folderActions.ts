import type { Bridge } from '../shared/bridge.ts';
import type { CallFailure } from '../shared/callError.ts';
import type { CommandName, MenuState } from '../shared/commands.ts';
import { isBelow, isFixed, nameProblem, parentPath, pathIn } from '../shared/folderRules.ts';
import { allAccounts, type FolderContents } from '../shared/lists.ts';
import type { MailAction, MailFolder } from '../shared/mail.ts';
import { folderKey } from './folders.ts';
import type { Layout } from './layout.ts';
import { inside } from './words.ts';

type Folders = Readonly<Record<string, readonly MailFolder[]>>;

export type FolderDialog =
  | {
      kind: 'name-folder';
      /** The folder that gets another name, or undefined for a new one. */
      renamed: MailFolder | undefined;
      account: string;
      /** The path of the folder that it is in, or an empty text at the top. */
      parent: string;
      isBusy: boolean;
      error: string;
    }
  | {
      kind: 'delete-folder';
      account: string;
      folder: MailFolder;
      /** Undefined until the server has said it. */
      contents: FolderContents | undefined;
      isBusy: boolean;
      answer(isYes: boolean): void;
    }
  | {
      kind: 'empty-folder';
      role: 'trash' | 'junk';
      /** The account, or undefined for all. */
      account: string | undefined;
      count: number;
      answer(isYes: boolean): void;
    };

/** What the commands for folders are about: an account, or one of its folders. */
export interface FolderTarget {
  account: string;
  folder: MailFolder | undefined;
}

const folderCommands = [
  'new-folder',
  'rename-folder',
  'delete-folder',
  'empty-trash',
  'empty-junk',
] as const satisfies readonly CommandName[];
type FolderCommand = (typeof folderCommands)[number];

export const isFolderCommand = (name: CommandName): name is FolderCommand =>
  (folderCommands as readonly CommandName[]).includes(name);

/** What can be done with a folder, or in an account. */
export function folderMenuState(folders: Folders, { account, folder }: FolderTarget): MenuState {
  const enabled: CommandName[] = ['new-folder'];
  const { role } = folder ?? {};
  const isOwn = folder && !isFixed(folder, folders[account] ?? []);
  if (isOwn) enabled.push('rename-folder', 'delete-folder');
  if (role === 'trash') enabled.push('empty-trash');
  if (role === 'junk') enabled.push('empty-junk');
  return { enabled, other: [] };
}

/** The folders that a new one can be put into. */
export const holders = (folders: readonly MailFolder[]) =>
  folders.filter((folder) => folder.delimiter !== '' && !isFixed(folder, folders));

/** The parts of the window's state that are used here. */
interface State {
  folders: Folders;
  layout: Layout;
}

interface Options {
  macmail: Pick<
    Bridge,
    'createFolder' | 'renameFolder' | 'lookIntoFolder' | 'deleteFolder' | 'list'
  >;
  store: { getState(): State };
  show(dialog: FolderDialog | undefined): void;
  /** Whether that question is still the one that is shown. */
  isShown(kind: FolderDialog['kind']): boolean;
  tell(failure: CallFailure): void;
  say(text: string | undefined): void;
  loadFolders(account: string): Promise<void>;
  setLayout(change: Partial<Layout>): void;
  /** Whether the list is that of the folder. */
  isListed(account: string, path: string): boolean;
  openFolder(account: string, path: string): void;
  /** Files messages without asking again. */
  file(
    action: MailAction,
    places: { account: string; folder: string; ids: number[] }[],
  ): Promise<void>;
}

/** Makes, renames, deletes and empties folders, with the questions that belong to it. */
export function createFolderActions(options: Options) {
  const { macmail, store, show, isShown, tell, say, loadFolders, setLayout } = options;
  const foldersOf = (account: string) => store.getState().folders[account] ?? [];

  function carryOut(name: FolderCommand, { account, folder }: FolderTarget): void {
    const [first = ''] = Object.keys(store.getState().folders);
    if (name === 'empty-trash') void empty('trash', account);
    else if (name === 'empty-junk') void empty('junk', account);
    else if (name === 'new-folder') {
      const parent = folder && holders(foldersOf(account)).includes(folder) ? folder.path : '';
      const where = account === allAccounts ? first : account;
      show({ ...named, renamed: undefined, account: where, parent });
    } else if (folder && !isFixed(folder, foldersOf(account))) {
      if (name === 'delete-folder') void deleteFolder(account, folder);
      else show({ ...named, renamed: folder, account, parent: parentPath(folder) });
    }
  }

  const named = { kind: 'name-folder', isBusy: false, error: '' } as const;

  /** The answer of the dialog for a name. */
  async function giveName(
    {
      renamed,
      account,
      parent,
    }: Pick<Extract<FolderDialog, { kind: 'name-folder' }>, 'renamed' | 'account' | 'parent'>,
    typed: string,
  ): Promise<void> {
    const folders = foldersOf(account);
    const name = typed.trim();
    const above = folders.find(({ path }) => path === parent);
    const path = parent ? pathIn(above ?? { path: parent, delimiter: '/' }, name) : name;
    const dialog = { ...named, renamed, account, parent };
    if (path === renamed?.path) {
      show(undefined);
      return;
    }
    const others = folders.filter((folder) => folder.path !== renamed?.path);
    const error = nameProblem(name, path, others);
    if (error !== undefined) {
      show({ ...dialog, error });
      return;
    }
    show({ ...dialog, isBusy: true });
    try {
      if (renamed) {
        const isListed = options.isListed(account, renamed.path);
        const made = await macmail.renameFolder(account, renamed.path, path);
        keepOpen(account, renamed, made);
        await loadFolders(account);
        // The list has gone to the Inboxes, because the old path is not there any more.
        if (isListed) options.openFolder(account, made);
        say(`Renamed ${inside(renamed.name)} to ${inside(name)}`);
      } else {
        await macmail.createFolder(account, path);
        await loadFolders(account);
        openAbove(account, parent);
        say(`Created ${inside(name)}`);
      }
      if (isShown('name-folder')) show(undefined);
    } catch (failure) {
      const { message } = failure as CallFailure;
      if (isShown('name-folder')) show({ ...dialog, error: message });
      else tell(failure as CallFailure);
    }
  }

  /** The sidebar shows the folders in a renamed one as before. */
  function keepOpen(account: string, renamed: MailFolder, made: string): void {
    const { openFolders } = store.getState().layout;
    const [before, after] = [folderKey(account, renamed.path), folderKey(account, made)];
    const moved = openFolders.map((key) => {
      const isMoved = key === before || isBelow(key, { ...renamed, path: before });
      return isMoved ? after + key.slice(before.length) : key;
    });
    setLayout({ openFolders: moved });
  }

  /** So that the new folder can be seen. */
  function openAbove(account: string, parent: string): void {
    const { openFolders } = store.getState().layout;
    const key = folderKey(account, parent);
    if (parent && !openFolders.includes(key)) setLayout({ openFolders: [...openFolders, key] });
  }

  async function deleteFolder(account: string, folder: MailFolder): Promise<void> {
    const { path, name } = folder;
    const ask = (contents: FolderContents | undefined) =>
      new Promise<boolean>((answer) => {
        const isBusy = contents === undefined;
        show({ kind: 'delete-folder', account, folder, contents, isBusy, answer });
      });
    let isCancelled = false;
    // While the server is asked, the answer can only be no.
    void ask(undefined).then(() => {
      isCancelled = true;
      show(undefined);
    });
    try {
      const contents = await macmail.lookIntoFolder(account, path);
      if (isCancelled) return;
      const isYes = await ask(contents);
      show(undefined);
      if (!isYes) return;
      say(`Deleting ${inside(name)}…`);
      await macmail.deleteFolder(account, path, contents);
      await loadFolders(account);
      say(`Deleted the folder ${inside(name)}`);
    } catch (failure) {
      if (isCancelled) return;
      if (isShown('delete-folder')) show(undefined);
      say(undefined);
      tell(failure as CallFailure);
    }
  }

  /** Deletes the messages that are in the folder when the question is asked, and none after. */
  async function empty(role: 'trash' | 'junk', account: string): Promise<void> {
    const { folders } = store.getState();
    const isAll = account === allAccounts;
    const ids = isAll ? Object.keys(folders) : [account];
    try {
      const places = await Promise.all(
        ids.flatMap((id) =>
          foldersOf(id)
            .filter((folder) => folder.role === role)
            .map(async ({ path }) => ({ account: id, folder: path, ids: await idsIn(id, path) })),
        ),
      );
      const count = places.reduce((sum, { ids }) => sum + ids.length, 0);
      if (count === 0) {
        say(role === 'trash' ? 'Trash is empty.' : 'Junk is empty.');
        return;
      }
      const isYes = await new Promise<boolean>((answer) => {
        show({ kind: 'empty-folder', role, account: isAll ? undefined : account, count, answer });
      });
      show(undefined);
      const filled = places.filter(({ ids }) => ids.length > 0);
      if (isYes) await options.file({ type: 'delete-forever' }, filled);
    } catch (failure) {
      tell(failure as CallFailure);
    }
  }

  async function idsIn(account: string, folder: string): Promise<number[]> {
    const list = await macmail.list({
      ...{ account, folder, text: null, isEverywhere: false, found: [], kept: [], filters: [] },
      isByConversation: false,
    });
    return list.flat();
  }

  return { carryOut, giveName };
}
