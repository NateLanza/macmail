import type { ImapFlow, SearchObject } from 'imapflow';
import { mostFromServer } from '../../shared/lists.ts';
import type { Cache, CachedFolder } from '../cache/cache.ts';
import type { SearchTerm } from '../cache/search.ts';
import { open } from './changer.ts';
import { ask, describeFailure, isConnected, isRefusal } from './connection.ts';
import type { Downloader } from './downloader.ts';
import { toRange } from './uids.ts';

export interface ServerSearch {
  /** All of them have to be in a message. */
  terms: readonly SearchTerm[];
  /** The paths of the folders to look in. */
  folders: readonly string[];
  /** Only flagged messages. */
  isFlagged: boolean;
  /** The messages that the search here has found already. */
  known: ReadonlySet<number>;
  /** Asked before each command. */
  isStopped(): boolean;
}

export interface Findings {
  found: number[];
  /** There were more. */
  isCut: boolean;
  /** Why a folder could not be asked, when that is so. */
  reason: string | undefined;
}

interface Candidate {
  folder: CachedFolder;
  uid: number;
  date: number;
}

/** The library quotes the words, or sends them apart from the command. */
function toQuery({ field, text }: SearchTerm): SearchObject {
  if (field === 'to') return { or: [{ to: text }, { cc: text }, { bcc: text }] };
  if (field === null) return { text };
  return { [field]: text };
}

/**
 * Asks the server for messages that the cache does not have, or of which it does not have the text.
 * Folders that are wholly here are left out. What is found is in the cache afterwards.
 */
export async function searchOnServer(
  client: ImapFlow,
  { cache, downloader, account }: { cache: Cache; downloader: Downloader; account: string },
  search: ServerSearch,
): Promise<Findings> {
  const candidates: Candidate[] = [];
  let isCut = false;
  let reason: string | undefined;
  for (const folder of cache.folders(account)) {
    if (!search.folders.includes(folder.path) || cache.isWhole(folder)) continue;
    if (search.isStopped()) break;
    try {
      const all = await findIn(client, folder.path, search);
      const here = cache.messagesAt(folder.id, all);
      const unknown = all.filter((uid) => !search.known.has(here.get(uid)?.id ?? 0));
      if (unknown.length > mostFromServer) isCut = true;
      // Higher numbers came later. The dates are asked for only of these.
      const newest = unknown.sort((a, b) => b - a).slice(0, mostFromServer);
      const missing = newest.filter((uid) => !here.has(uid));
      const dates = await datesOf(client, missing);
      for (const uid of newest) {
        candidates.push({ folder, uid, date: here.get(uid)?.date ?? dates.get(uid) ?? 0 });
      }
    } catch (error) {
      // One folder that the server refuses does not keep the others from being searched.
      if (!isConnected(client) || !isRefusal(error)) throw error;
      reason = describeFailure(error);
    }
  }
  candidates.sort((a, b) => b.date - a.date);
  if (candidates.length > mostFromServer) isCut = true;
  const wanted = Map.groupBy(candidates.slice(0, mostFromServer), ({ folder }) => folder);
  const found = new Set<number>();
  for (const [folder, some] of wanted) {
    if (search.isStopped()) break;
    const uids = some.map(({ uid }) => uid);
    const here = cache.messagesAt(folder.id, uids);
    const missing = uids.filter((uid) => !here.has(uid));
    await downloader.downloadThese(client, folder.path, missing);
    for (const { id } of cache.messagesAt(folder.id, uids).values()) {
      if (!search.known.has(id)) found.add(id);
    }
  }
  return { found: [...found], isCut, reason };
}

/** One command for each word, and the messages that all of them have found. */
async function findIn(
  client: ImapFlow,
  path: string,
  { terms, isFlagged, isStopped }: ServerSearch,
): Promise<number[]> {
  const mailbox = await open(client, path, false);
  if (!mailbox || mailbox.exists === 0) return [];
  let uids: number[] | undefined;
  for (const term of terms) {
    if (isStopped()) return [];
    const query = { ...toQuery(term), deleted: false, ...(isFlagged && { flagged: true }) };
    const answer = await ask(client, () => client.search(query, { uid: true, strict: true }));
    const found = new Set(Array.isArray(answer) ? answer : []);
    uids = uids ? uids.filter((uid) => found.has(uid)) : [...found];
    if (uids.length === 0) break;
  }
  return uids ?? [];
}

async function datesOf(client: ImapFlow, uids: readonly number[]): Promise<Map<number, number>> {
  if (uids.length === 0) return new Map();
  const query = { uid: true, internalDate: true };
  const messages = await client.fetchAll(toRange(uids), query, { uid: true });
  return new Map(
    messages.map(({ uid, internalDate }) => [uid, new Date(internalDate ?? 0).getTime()]),
  );
}
