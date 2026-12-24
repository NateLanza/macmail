import type { ImapFlow, ListResponse, StatusObject } from 'imapflow';
import type { FolderInfo, FolderState } from '../cache/cache.ts';
import { ServerFaultError } from './connection.ts';
import { assignRoles } from './roles.ts';

export interface Listing {
  folders: FolderInfo[];
  /** By path. A folder whose state the server would not give is missing. */
  states: Map<string, FolderState>;
}

const statusQuery = {
  messages: true,
  uidNext: true,
  uidValidity: true,
  unseen: true,
  highestModseq: true,
};

/** Asks one connection for its folders and their states, in one command where that is possible. */
export class FolderLister {
  readonly #client: ImapFlow;
  readonly #isGmail: boolean;
  #xlistFlags: Map<string, Set<string>> | undefined;

  constructor(client: ImapFlow, isGmail: boolean) {
    this.#client = client;
    this.#isGmail = isGmail;
  }

  async list(): Promise<Listing> {
    const usesXlist =
      this.#xlistFlags !== undefined ||
      (this.#client.capabilities.has('XLIST') && !this.#client.capabilities.has('SPECIAL-USE'));
    if (usesXlist) this.#xlistFlags ??= await this.#askXlist();
    const entries = await this.#client.list({ statusQuery });
    if (this.#xlistFlags && entries.some(({ path }) => !this.#xlistFlags?.has(path))) {
      this.#xlistFlags = await this.#askXlist();
    }
    // Every account has an Inbox. A list without one is a fault, and believing it would empty the
    // cache.
    if (!entries.some(({ path }) => path === 'INBOX')) {
      throw new ServerFaultError('The server gave no folder list.');
    }

    const roles = assignRoles(
      entries.map((entry) => {
        const xlistFlags = this.#xlistFlags?.get(entry.path);
        return xlistFlags ? { ...entry, xlistFlags } : entry;
      }),
      this.#isGmail,
    );
    const states = new Map<string, FolderState>();
    for (const { path, status } of entries) {
      const state = status && readState(status);
      if (state) states.set(path, state);
    }
    return {
      folders: entries.map((entry) => describe(entry, roles.get(entry.path) ?? null)),
      states,
    };
  }

  /**
   * imapflow uses XLIST for every list when the server has it, and XLIST cannot carry the folders'
   * states. So it is asked once for the roles, and then hidden from imapflow.
   */
  async #askXlist(): Promise<Map<string, Set<string>>> {
    const { capabilities } = this.#client;
    capabilities.set('XLIST', true);
    try {
      const entries = await this.#client.list({ listOnly: true });
      return new Map(entries.map(({ path, flags }) => [path, flags]));
    } finally {
      capabilities.delete('XLIST');
    }
  }
}

const describe = (entry: ListResponse, role: FolderInfo['role']): FolderInfo => ({
  path: entry.path,
  name: entry.name,
  delimiter: entry.delimiter ?? '',
  role,
  // Flags have no letter case, and some servers write \NoSelect.
  selectable: ![...entry.flags].some((flag) => flag.toLowerCase() === '\\noselect'),
});

function readState(status: StatusObject): FolderState | undefined {
  const { messages, uidNext, uidValidity, unseen, highestModseq } = status;
  if (messages === undefined || !uidNext || !uidValidity) return undefined;
  return {
    uidValidity: Number(uidValidity),
    uidNext,
    highestModseq: highestModseq ? highestModseq.toString() : null,
    total: messages,
    unread: unseen ?? 0,
  };
}
