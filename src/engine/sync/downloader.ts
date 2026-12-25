import type { ImapFlow, MailboxObject } from 'imapflow';
import type { AccountKind } from '../../shared/settings.ts';
import type {
  Cache,
  CachedFolder,
  FolderInfo,
  FolderMessage,
  FolderState,
  Place,
} from '../cache/cache.ts';
import type { ChangeList } from '../cache/changes.ts';
import type { Clock } from '../clock.ts';
import type { DownloadBudget } from './budget.ts';
import { assertConnected, isRefusal } from './connection.ts';
import type { FolderLister } from './lister.ts';
import { headerQuery, identityQuery, toFolderMessage, toHeaders } from './messages.ts';
import { listUids, toRange } from './uids.ts';

/** How many messages of each folder come before the older ones of any folder. */
const recentCount = 2000;
const headersPerBatch = 200;
const bytesPerBatch = 2_000_000;
const recentBodies = 30 * 24 * 60 * 60_000;
/** How often flags are compared in a quiet folder of a server that does not number its changes. */
const compareEvery = 10 * 60_000;

/** Messages of a folder whose headers are not in the cache yet, newest first. */
interface Backlog {
  recent: number[];
  older: number[];
}

interface Options {
  account: string;
  kind: AccountKind;
  cache: Cache;
  changes: ChangeList;
  clock: Clock;
  budget: DownloadBudget;
  /** The paths of folders whose messages or counts are now different. */
  onChanged(paths: string[]): void;
  /**
   * Runs between two batches of a long check, on the same connection. Returns whether it changed
   * anything on the server.
   */
  onBreak(client: ImapFlow): Promise<boolean>;
}

/** The folder was created anew since the server described it. The next check sees that. */
class FolderReplacedError extends Error {}

/**
 * Brings the cache of one account in line with its server. It does one thing at a time, on the
 * connection it is given, and never writes to the server.
 */
export class Downloader {
  readonly #options: Options;
  readonly #cache: Cache;
  readonly #backlogs = new Map<number, Backlog>();
  readonly #comparedAt = new Map<number, number>();
  /** Recent messages without a body, newest first. Undefined when it has to be read again. */
  #bodies: Place[] | undefined;
  /** Places where the server had no body to give, so that they are not asked for in a circle. */
  readonly #emptyPlaces = new Set<string>();
  #hasRemoved = true;
  /** The new mail in the Inbox that nobody has asked for yet, by ids. */
  #arrivals: number[] = [];
  /** The newest message in the cache when the last two checks began, the later one first. */
  #began: [number, number];
  /** A change was made on the server since it said what it has. */
  #isOutdated = false;

  constructor(options: Options) {
    this.#options = options;
    this.#cache = options.cache;
    const last = this.#cache.lastMessageId();
    this.#began = [last, last];
  }

  /** How many headers and bodies are still to be downloaded in the background. */
  get remaining(): number {
    let count = this.#missingBodies().length;
    for (const { recent, older } of this.#backlogs.values()) count += recent.length + older.length;
    return count;
  }

  /** What has come into the Inbox since this was last called. */
  takeArrivals(): number[] {
    return this.#arrivals.splice(0);
  }

  /** Brings the folder list up to date and returns the folders' states, by path. */
  async listFolders(lister: FolderLister): Promise<Map<string, FolderState>> {
    const { folders, states } = await lister.list();
    this.#saveFolders(folders);
    return states;
  }

  /** After the server has deleted it. */
  forgetFolder(path: string): void {
    const folders = this.#cache.folders(this.#options.account);
    this.#saveFolders(folders.filter((folder) => folder.path !== path));
  }

  #saveFolders(folders: readonly FolderInfo[]): void {
    const { account, onChanged } = this.#options;
    const changed = this.#cache.saveFolders(account, folders);
    if (changed.length === 0) return;
    this.#hasRemoved = true;
    onChanged(changed);
  }

  /** Bodies are looked for again where the messages are now. */
  forgetPlaces(): void {
    this.#bodies = undefined;
  }

  /**
   * One look at everything: folders, flags, deletions and new messages. Returns false when it
   * stopped because a change was made meanwhile. Then the folders' states from its beginning are
   * out of date, and it has to start again. What it has downloaded is kept.
   */
  async check(client: ImapFlow, lister: FolderLister): Promise<boolean> {
    const { account, changes, onChanged } = this.#options;
    this.#isOutdated = false;
    this.#began = [this.#cache.lastMessageId(), this.#began[0]];
    const done = changes.done(account);
    const states = await this.listFolders(lister);
    const cached = this.#cache.folders(account);
    this.#forgetFolders(new Set(cached.map(({ id }) => id)));
    // The Inbox first, because new mail is what someone waits for.
    const ordered = cached.toSorted(
      (a, b) => Number(b.role === 'inbox') - Number(a.role === 'inbox'),
    );
    for (const folder of ordered) {
      const state = states.get(folder.path);
      if (!folder.selectable || !state || !this.#needsLook(folder, state)) continue;
      try {
        if (await this.#look(client, folder, state)) onChanged([folder.path]);
      } catch (error) {
        // One folder that cannot be read must not keep the others from being checked.
        const isLocal = isRefusal(error) || error instanceof FolderReplacedError;
        if (!isLocal || !client.usable) throw error;
      }
      this.#countBytes(client);
      await this.#break(client);
      if (this.#isOutdated) return false;
    }
    if (done.length > 0) {
      const different = changes.forget(account, done);
      if (different.length > 0) onChanged(different);
      this.#hasRemoved = true;
    }
    if (this.#hasRemoved) {
      this.#cache.dropHomeless(account);
      this.#hasRemoved = false;
      this.#bodies = undefined;
    }
    return true;
  }

  async #break(client: ImapFlow): Promise<void> {
    if (await this.#options.onBreak(client)) this.#isOutdated = true;
  }

  /** Downloads the next part of what is missing. Returns how many headers or bodies it was. */
  async downloadBatch(client: ImapFlow): Promise<number> {
    try {
      return (
        (await this.#downloadHeaders(client, 'recent')) ||
        (await this.#downloadHeaders(client, 'older')) ||
        (await this.#downloadBodies(client))
      );
    } finally {
      this.#countBytes(client);
    }
  }

  /** Downloads the headers of these messages now, ahead of their turn. */
  async downloadThese(client: ImapFlow, path: string, uids: readonly number[]): Promise<void> {
    const folder = this.#cache.folders(this.#options.account).find((one) => one.path === path);
    if (!folder || uids.length === 0) return;
    try {
      const mailbox = await client.mailboxOpen(path, { readOnly: true });
      const uidValidity = folder.state?.uidValidity ?? Number(mailbox.uidValidity);
      await this.#saveHeaders(client, folder.id, path, uidValidity, uids);
      this.#options.onChanged([path]);
    } finally {
      this.#countBytes(client);
    }
  }

  /** Downloads one body now, whatever the limit. Undefined when the message is not there. */
  async downloadBody(client: ImapFlow, messageId: number): Promise<Uint8Array | undefined> {
    try {
      for (const place of this.#cache.places(messageId)) {
        await this.#skipIfRefused(client, () => this.#fetchBodies(client, [place]));
        const body = this.#cache.body(messageId);
        if (body) {
          this.#bodies = this.#bodies?.filter((one) => one.messageId !== messageId);
          return body;
        }
      }
      return undefined;
    } finally {
      this.#countBytes(client);
    }
  }

  #needsLook(folder: CachedFolder, now: FolderState): boolean {
    const before = folder.state;
    if (
      !before ||
      before.uidValidity !== now.uidValidity ||
      before.uidNext !== now.uidNext ||
      before.highestModseq !== now.highestModseq ||
      before.total !== now.total ||
      before.unread !== now.unread
    ) {
      return true;
    }
    if (!this.#backlogs.has(folder.id)) {
      // An earlier run of the app can have stopped in the middle of the download.
      if (this.#cache.uids(folder.id).length !== now.total) return true;
      this.#backlogs.set(folder.id, { recent: [], older: [] });
    }
    return now.highestModseq === null && this.#isCompareDue(folder);
  }

  /** A server without CONDSTORE shows a changed flag only when all of them are compared. */
  #isCompareDue(folder: CachedFolder): boolean {
    const last = this.#comparedAt.get(folder.id) ?? Number.NEGATIVE_INFINITY;
    return folder.role === 'inbox' || this.#options.clock.now() - last >= compareEvery;
  }

  /** Opens a folder and brings its messages up to date. Returns whether anything was different. */
  async #look(client: ImapFlow, folder: CachedFolder, now: FolderState): Promise<boolean> {
    const mailbox = await client.mailboxOpen(folder.path, { readOnly: true });
    if (Number(mailbox.uidValidity) !== now.uidValidity) throw new FolderReplacedError();
    const before = folder.state;
    if (before && before.uidValidity !== now.uidValidity) {
      await this.#rebuild(client, folder, now, mailbox.exists);
      return true;
    }

    let isChanged = before?.total !== now.total || before.unread !== now.unread;
    if (before && (await this.#updateFlags(client, folder, before, mailbox))) isChanged = true;

    const isSetSuspect =
      before?.uidNext !== now.uidNext ||
      before.total !== now.total ||
      !this.#backlogs.has(folder.id);
    if (isSetSuspect) {
      const known = new Set(this.#cache.uids(folder.id));
      const uids = (await listUids(client, mailbox.exists)).sort((a, b) => b - a);
      const present = new Set(uids);
      const gone = [...known].filter((uid) => !present.has(uid));
      if (gone.length > 0) {
        this.#cache.removeUids(folder.id, gone);
        this.#hasRemoved = true;
        isChanged = true;
      }
      const isNew = (uid: number) => before !== null && uid >= before.uidNext;
      const missing = (part: number[]) => part.filter((uid) => !known.has(uid) && !isNew(uid));
      const arrivals = uids.filter((uid) => !known.has(uid) && isNew(uid));
      for (const batch of batches(arrivals)) {
        await this.#saveHeaders(client, folder.id, folder.path, now.uidValidity, batch);
        isChanged = true;
        if (folder.role === 'inbox') {
          const ids = [...this.#cache.messagesAt(folder.id, batch).values()].map(({ id }) => id);
          this.#arrivals.push(...this.#cache.comeIn(ids, ...this.#began));
        }
        await this.#break(client);
        // Without saving the state, so that the next check looks here again.
        if (this.#isOutdated) return isChanged;
      }
      this.#backlogs.set(folder.id, {
        recent: missing(uids.slice(0, recentCount)),
        older: missing(uids.slice(recentCount)),
      });
    }
    // What the server said before the folder was opened: a change in between is seen again.
    this.#cache.saveState(folder.id, now);
    this.#comparedAt.set(folder.id, this.#options.clock.now());
    return isChanged;
  }

  async #updateFlags(
    client: ImapFlow,
    folder: CachedFolder,
    before: FolderState,
    mailbox: MailboxObject,
  ): Promise<boolean> {
    if (mailbox.exists === 0) return false;
    const query = { uid: true, flags: true };
    const isNumbered = before.highestModseq !== null && mailbox.highestModseq !== undefined;
    const changes = isNumbered
      ? await client.fetchAll('1:*', query, {
          uid: true,
          changedSince: BigInt(before.highestModseq ?? 0),
        })
      : await client.fetchAll('1:*', query, { uid: true });
    return this.#cache.saveFlags(
      folder.id,
      changes.map(({ uid, flags }) => ({ uid, flags: flags ?? [] })),
    );
  }

  /** The folder's numbers mean nothing any more. Its old rows stay until all new ones are here. */
  async #rebuild(
    client: ImapFlow,
    folder: CachedFolder,
    now: FolderState,
    exists: number,
  ): Promise<void> {
    let messages: FolderMessage[] = [];
    let state = now;
    for (const batch of batches(await listUids(client, exists))) {
      messages.push(...(await this.#fetchHeaders(client, folder.path, now.uidValidity, batch)));
      await this.#break(client);
    }
    if (this.#isOutdated) {
      // What the user moved away meanwhile must not come back for a moment.
      const mailbox = await openFolder(client, folder.path, now.uidValidity);
      const present = new Set(await listUids(client, mailbox.exists));
      messages = messages.filter(({ uid }) => present.has(uid));
      const unread = messages.filter(({ flags }) => !new Set(flags).has('\\Seen')).length;
      state = { ...now, total: messages.length, unread };
      // The flags are from before the change, too.
      this.#comparedAt.delete(folder.id);
    }
    this.#cache.replaceFolder(this.#options.account, folder.id, messages, state);
    this.#backlogs.set(folder.id, { recent: [], older: [] });
    this.#hasRemoved = true;
  }

  async #downloadHeaders(client: ImapFlow, part: keyof Backlog): Promise<number> {
    for (const folder of this.#cache.folders(this.#options.account)) {
      const backlog = this.#backlogs.get(folder.id);
      if (!backlog || backlog[part].length === 0 || !folder.state) continue;
      const batch = backlog[part].slice(0, headersPerBatch);
      await this.#skipIfRefused(client, () =>
        this.#saveHeaders(client, folder.id, folder.path, folder.state?.uidValidity ?? 0, batch),
      );
      // Those that did not come were deleted meanwhile, or the server refused the folder.
      backlog[part] = backlog[part].slice(batch.length);
      this.#options.onChanged([folder.path]);
      return batch.length;
    }
    return 0;
  }

  async #saveHeaders(
    client: ImapFlow,
    folderId: number,
    path: string,
    uidValidity: number,
    uids: readonly number[],
  ): Promise<void> {
    const messages = await this.#fetchHeaders(client, path, uidValidity, uids);
    this.#cache.addMessages(this.#options.account, folderId, messages);
    this.#bodies = undefined;
  }

  async #fetchHeaders(
    client: ImapFlow,
    path: string,
    uidValidity: number,
    uids: readonly number[],
  ): Promise<FolderMessage[]> {
    await openFolder(client, path, uidValidity);
    const messages: FolderMessage[] = [];
    await fetchReadable(client, uids, async (part) => {
      messages.push(...(await this.#fetchBatch(client, part)));
    });
    return messages;
  }

  async #fetchBatch(client: ImapFlow, uids: readonly number[]): Promise<FolderMessage[]> {
    const withHeaders = async (wanted: readonly number[]) => {
      if (wanted.length === 0) return [];
      const fetched = await client.fetchAll(toRange(wanted), headerQuery, { uid: true });
      return fetched.map((message) => ({
        ...toFolderMessage(message),
        gmailId: this.#gmailId(message.emailId),
        threadId: this.#gmailId(message.threadId),
        headers: toHeaders(message),
      }));
    };
    if (this.#options.kind !== 'gmail') return withHeaders(uids);

    // The same message is in several folders, and its headers are needed once.
    const found = (await client.fetchAll(toRange(uids), identityQuery, { uid: true })).map(
      (message) => ({ ...toFolderMessage(message), gmailId: this.#gmailId(message.emailId) }),
    );
    const ids = found.flatMap(({ gmailId }) => gmailId ?? []);
    const known = this.#cache.knownGmailIds(this.#options.account, ids);
    const isKnown = ({ gmailId }: FolderMessage) => gmailId !== null && known.has(gmailId);
    const unknown = found.filter((message) => !isKnown(message)).map(({ uid }) => uid);
    return [...found.filter(isKnown), ...(await withHeaders(unknown))];
  }

  #gmailId(emailId: string | undefined): string | null {
    return this.#options.kind === 'gmail' ? (emailId ?? null) : null;
  }

  #missingBodies(): Place[] {
    const { account, clock } = this.#options;
    this.#bodies ??= this.#cache
      .missingBodies(account, clock.now() - recentBodies)
      .filter((place) => !this.#emptyPlaces.has(placeKey(place)));
    return this.#bodies;
  }

  async #downloadBodies(client: ImapFlow): Promise<number> {
    const bodies = this.#missingBodies();
    const [first] = bodies;
    if (!first) return 0;
    const batch: Place[] = [];
    let bytes = 0;
    for (const place of bodies) {
      if (place.folderId !== first.folderId) continue;
      bytes += place.size;
      if (batch.length > 0 && bytes > bytesPerBatch) break;
      batch.push(place);
    }
    await this.#skipIfRefused(client, () => this.#fetchBodies(client, batch));
    for (const place of batch) {
      if (!this.#cache.body(place.messageId)) this.#emptyPlaces.add(placeKey(place));
    }
    const isDone = new Set(batch);
    this.#bodies = bodies.filter((place) => !isDone.has(place));
    return batch.length;
  }

  /** All of the places are in one folder. */
  async #fetchBodies(client: ImapFlow, places: readonly Place[]): Promise<void> {
    const folder = this.#cache
      .folders(this.#options.account)
      .find(({ id }) => id === places[0]?.folderId);
    if (!folder?.state) return;
    await openFolder(client, folder.path, folder.state.uidValidity);
    const wanted = new Map(places.map((place) => [place.uid, place]));
    await fetchReadable(client, [...wanted.keys()], async (part) => {
      // Some can have come before the server refused the rest.
      const uids = part.filter((uid) => wanted.has(uid));
      if (uids.length === 0) return;
      const query = { uid: true, source: true };
      for await (const message of client.fetch(toRange(uids), query, { uid: true })) {
        const { uid, source, emailId } = message;
        const place = wanted.get(uid);
        if (!place || !source || this.#gmailId(emailId) !== place.gmailId) continue;
        // Saved one by one, so that a lost connection costs one body and not all.
        this.#cache.saveBody(place.messageId, source);
        wanted.delete(uid);
      }
    });
  }

  async #skipIfRefused(client: ImapFlow, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      const isLocal = isRefusal(error) || error instanceof FolderReplacedError;
      if (!isLocal || !client.usable) throw error;
    }
  }

  #forgetFolders(existing: ReadonlySet<number>): void {
    for (const id of this.#backlogs.keys()) {
      if (!existing.has(id)) this.#backlogs.delete(id);
    }
  }

  #countBytes(client: ImapFlow): void {
    this.#options.budget.count(client.stats(true).received);
  }
}

/** With the message, because a folder that is numbered anew uses its numbers again. */
const placeKey = ({ messageId, folderId, uid }: Place) => `${messageId}:${folderId}:${uid}`;

function* batches(uids: readonly number[]): Generator<number[]> {
  for (let start = 0; start < uids.length; start += headersPerBatch) {
    yield uids.slice(start, start + headersPerBatch);
  }
}

/**
 * Gmail refuses a whole request for one message that it cannot read. Halving the request finds that
 * message, and only it is left out.
 */
export async function fetchReadable(
  client: ImapFlow,
  uids: readonly number[],
  read: (uids: readonly number[]) => Promise<void>,
): Promise<void> {
  try {
    await read(uids);
    assertConnected(client);
  } catch (error) {
    if (!isRefusal(error) || !client.usable) throw error;
    const middle = Math.floor(uids.length / 2);
    if (middle === 0) return;
    await fetchReadable(client, uids.slice(0, middle), read);
    await fetchReadable(client, uids.slice(middle), read);
  }
}

/**
 * Opens a folder for reading only, unless it is open that way already. UIDs count only if it is
 * the same folder as before.
 */
async function openFolder(
  client: ImapFlow,
  path: string,
  uidValidity: number,
): Promise<MailboxObject> {
  const open = client.mailbox;
  const mailbox =
    open && open.path === path && open.readOnly !== false
      ? open
      : await client.mailboxOpen(path, { readOnly: true });
  if (Number(mailbox.uidValidity) !== uidValidity) throw new FolderReplacedError();
  return mailbox;
}
