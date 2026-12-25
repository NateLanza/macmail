import { CallError } from '../shared/callError.ts';
import { isBelow } from '../shared/folderRules.ts';
import type { FolderContents } from '../shared/lists.ts';
import type { Actions } from './actions.ts';
import type { Cache, CachedFolder } from './cache/cache.ts';
import type { ChangeList } from './cache/changes.ts';
import type { AccountSync, Connected } from './sync/accountSync.ts';
import {
  assertCanDelete,
  createOnServer,
  deleteOnServer,
  lookInto,
  renameOnServer,
} from './sync/folderWork.ts';

interface Options {
  cache: Cache;
  changes: ChangeList;
  actions: Actions;
  /** Throws when the account is not running. */
  sync(account: string): AccountSync;
  onChanged(account: string, paths: string[]): void;
}

/** The server has done it. When the connection is lost now, the next check finds what is new. */
const untilNextCheck = () => {};

/** Makes, renames and deletes folders. All of it needs a connection, and nothing is made later. */
export class Folders {
  readonly #options: Options;

  constructor(options: Options) {
    this.#options = options;
  }

  /** Resolves with the folder's path when it is in the cache. One that exists already is fine. */
  async create(account: string, path: string): Promise<string> {
    return this.#options.sync(account).promptly(
      async ({ client, listFolders }) => {
        const { path: made, refusal } = await createOnServer(client, path);
        // Not every server says that a folder exists already, but the list shows it.
        await listFolders();
        const isThere = this.#folders(account).some((folder) => folder.path === made);
        if (!isThere) throw new CallError('folder-not-created', refusal);
        return made;
      },
      (reason) => new CallError('folder-not-created', `The folder could not be created. ${reason}`),
    );
  }

  /** Resolves with the new path. */
  async rename(account: string, path: string, newPath: string): Promise<string> {
    const { cache, actions, onChanged } = this.#options;
    const refuse = (reason: string) =>
      new CallError('folder-not-renamed', `The folder could not be renamed. ${reason}`);
    return this.#options.sync(account).promptly(async ({ client, listFolders }) => {
      this.#assertNothingWaits(account, path, refuse);
      const made = await renameOnServer(client, this.#folders(account), path, newPath);
      cache.renameFolder(account, path, made);
      // An undo would look for the folder under its old name.
      actions.forget(account);
      await listFolders().catch(untilNextCheck);
      onChanged(account, [path, made]);
      return made;
    }, refuse);
  }

  /** What there is to say before the user is asked. Rejects when it cannot be deleted anyway. */
  async look(account: string, path: string): Promise<FolderContents> {
    return this.#beforeDeleting(account, path, async ({ client }, folder) => {
      assertCanDelete(this.#folders(account), path);
      return lookInto(client, folder);
    });
  }

  /** Deletes the folder if it has no other messages than those the user was told about. */
  async delete(account: string, path: string, before: FolderContents): Promise<void> {
    const { actions } = this.#options;
    return this.#beforeDeleting(account, path, async ({ client, downloader, listFolders }) => {
      const { kind } = this.#options.sync(account).account;
      const folders = this.#folders(account);
      actions.forget(account);
      await deleteOnServer(client, { folders, isGmail: kind === 'gmail' }, path, before);
      downloader.forgetFolder(path);
      await listFolders().catch(untilNextCheck);
    });
  }

  #beforeDeleting<T>(
    account: string,
    path: string,
    work: (connected: Connected, folder: CachedFolder) => Promise<T>,
  ): Promise<T> {
    const refuse = (reason: string) =>
      new CallError('folder-not-deleted', `The folder could not be deleted. ${reason}`);
    return this.#options.sync(account).promptly(async (connected) => {
      this.#assertNothingWaits(account, path, refuse);
      // Another mail program can have put a folder into it since the last check.
      await connected.listFolders();
      const folder = this.#folders(account).find((one) => one.path === path);
      if (!folder) throw new CallError('no-such-folder', 'There is no such folder.');
      return work(connected, folder);
    }, refuse);
  }

  #folders(account: string): CachedFolder[] {
    return this.#options.cache.folders(account);
  }

  /**
   * What the user did with messages before is carried out before this, because a waiting change
   * finds its folder by the path. Here are only those that could not be made now.
   */
  #assertNothingWaits(account: string, path: string, refuse: (reason: string) => CallError): void {
    const folders = this.#folders(account);
    const folder = folders.find((one) => one.path === path);
    if (!folder) throw new CallError('no-such-folder', 'There is no such folder.');
    const paths = folders.map((one) => one.path).filter((one) => isBelow(one, folder));
    if (this.#options.changes.isWaitingIn(account, [path, ...paths])) {
      throw refuse('Changes to its messages are still waiting for the server.');
    }
  }
}
