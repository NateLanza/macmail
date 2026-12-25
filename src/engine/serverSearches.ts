import type { DatabaseSync } from 'node:sqlite';
import { CallError } from '../shared/callError.ts';
import { allAccounts, type Mailbox, type ServerFindings } from '../shared/lists.ts';
import type { Cache } from './cache/cache.ts';
import { readList } from './cache/lists.ts';
import { searchTerms } from './cache/search.ts';
import type { AccountSync } from './sync/accountSync.ts';
import { searchOnServer } from './sync/serverSearch.ts';

type Query = Mailbox & { text: string };

/** Asks the servers for what the search in the cache cannot find. One search at a time. */
export class ServerSearches {
  readonly #database: DatabaseSync;
  readonly #cache: Cache;
  #running: { isStopped: boolean } | undefined;

  constructor(database: DatabaseSync, cache: Cache) {
    this.#database = database;
    this.#cache = cache;
  }

  /** The answer of a search that is stopped holds what was found until then. */
  stop(): void {
    if (this.#running) this.#running.isStopped = true;
    this.#running = undefined;
  }

  /** Never rejects because of an account: the answer says which of them could not be asked. */
  async search(accounts: ReadonlyMap<string, AccountSync>, query: Query): Promise<ServerFindings> {
    this.stop();
    const running = { isStopped: false };
    this.#running = running;
    const terms = searchTerms(query.text);
    const findings: ServerFindings = { found: [], cut: [], failures: [] };
    if (terms.length === 0) return findings;
    const known = new Set(
      readList(this.#database, {
        ...{ ...query, isByConversation: false, found: [], filters: [], kept: [] },
      }).flat(),
    );
    const isFlagged = isFlaggedMailbox(query);
    const asked = [...accounts].filter(
      ([id]) => query.isEverywhere || query.account === allAccounts || query.account === id,
    );
    await Promise.all(
      asked.map(async ([account, sync]) => {
        const folders = this.#foldersFor(account, query);
        const isStopped = () => running.isStopped;
        const search = { terms, folders, isFlagged, known, isStopped };
        try {
          const { found, isCut, reason } = await sync.promptly(
            ({ client, downloader }) =>
              searchOnServer(client, { cache: this.#cache, downloader, account }, search),
            (reason) => new CallError('not-searched', reason),
          );
          findings.found.push(...found);
          if (isCut) findings.cut.push(account);
          if (reason !== undefined) findings.failures.push({ account, reason });
        } catch (error) {
          const reason = error instanceof CallError ? error.message : 'Something went wrong.';
          findings.failures.push({ account, reason });
        }
      }),
    );
    if (this.#running === running) this.#running = undefined;
    return findings;
  }

  /** The paths to look in. On Gmail everything outside Trash and Junk is in All Mail. */
  #foldersFor(account: string, query: Query): string[] {
    const folders = this.#cache.folders(account).filter(({ selectable }) => selectable);
    const isAnywhere = query.isEverywhere || isFlaggedMailbox(query);
    if (!isAnywhere) {
      const isAsked = ({ path, role }: { path: string; role: string | null }) =>
        query.account === allAccounts ? role === query.folder : path === query.folder;
      return folders.filter(isAsked).map(({ path }) => path);
    }
    const all = folders.find(({ role }) => role === 'all');
    const wanted = all ? [all] : folders.filter(({ role }) => role !== 'trash' && role !== 'junk');
    return wanted.map(({ path }) => path);
  }
}

const isFlaggedMailbox = ({ account, folder, isEverywhere }: Query) =>
  !isEverywhere && account === allAccounts && folder === 'flagged';
