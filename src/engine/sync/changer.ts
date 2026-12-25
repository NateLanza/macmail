import type { FetchMessageObject, ImapFlow } from 'imapflow';
import type { ChangeFailedEvent } from '../../shared/mail.ts';
import type { Arrival, ChangeList, WaitingChange } from '../cache/changes.ts';
import { isBin } from '../cache/overlay.ts';
import {
  ask,
  assertConnected,
  isConnected,
  isMailboxFull,
  isRefusal,
  NotDoneError,
  ServerFaultError,
} from './connection.ts';
import { fetchReadable } from './downloader.ts';
import { comparisonQuery, identityQuery, isSame } from './messages.ts';
import { toRange } from './uids.ts';

const reasons = {
  refused: 'The server refused it.',
  full: 'The mailbox is full.',
  gone: 'The message is no longer in that folder.',
  several: 'The folder was numbered anew, and more than one message in it could be the right one.',
} as const;

/** Refusals that are about a folder, so that asking for fewer messages would not help. */
const aboutFolder = ['TRYCREATE', 'NONEXISTENT', 'NOPERM', 'CANNOT'];

/** The folder is there and the server will not open it. */
class FolderRefusedError extends NotDoneError {}

/** There is no room for what was to go into a folder. Unlike a busy server, that does not pass. */
class MailboxFullError extends NotDoneError {}

interface Options {
  account: string;
  changes: ChangeList;
  /** The paths of folders that look different to the user. */
  onChanged(paths: string[]): void;
  onFailed(event: ChangeFailedEvent): void;
}

/** A change and the number its message has now. */
interface Found {
  change: WaitingChange;
  uid: number;
  flags: ReadonlySet<string>;
}

interface Search {
  found: Found[];
  gone: WaitingChange[];
  several: WaitingChange[];
  uidValidity: number;
}

/**
 * Carries out the user's changes on the server. Nothing else in the engine writes to a mail
 * account, except `fileCopy` for copies of the app's own messages, and `draftsFolder.ts`.
 *
 * Of the library's calls, `messageMove` without MOVE and `messageDelete` without UIDPLUS send a
 * plain EXPUNGE, and `mailboxClose` sends CLOSE. Both would also remove what another mail program
 * has marked as deleted, so they are only called where they cannot, or not at all.
 */
export class Changer {
  readonly #options: Options;
  readonly #changes: ChangeList;
  /** What failed since the last report, by what was asked for and why. */
  readonly #failures = new Map<string, ChangeFailedEvent>();

  constructor(options: Options) {
    this.#options = options;
    this.#changes = options.changes;
  }

  /**
   * Makes all changes that wait, oldest first. Returns whether there were any. It throws when the
   * connection is lost or the server is busy, and what is not made then goes on waiting. Some of
   * them can have been made by then.
   */
  async carryOut(client: ImapFlow): Promise<boolean> {
    let ids = this.#changes.next(this.#options.account);
    if (ids.length === 0) return false;
    try {
      for (; ids.length > 0; ids = this.#changes.next(this.#options.account)) {
        await this.#carryOut(client, ids);
      }
    } finally {
      const failures = [...this.#failures.values()];
      this.#failures.clear();
      for (const failure of failures) this.#options.onFailed(failure);
    }
    return true;
  }

  /** All of the changes ask for the same, each for another message. */
  async #carryOut(client: ImapFlow, ids: readonly number[]): Promise<void> {
    const batch = this.#changes.read(ids);
    const [first] = batch;
    if (!first) return;
    try {
      const search = await this.#find(client, first.path, batch);
      this.#drop(search.several, 'several');
      if (search.found.length > 0) await this.#change(client, first, search);
      await this.#settleGone(client, search.gone);
    } catch (error) {
      if (!client.usable) throw error;
      if (!isRefusal(error)) throw error;
      const left = this.#changes.read(ids);
      const { serverResponseCode = '' } = error as { serverResponseCode?: string };
      const isAboutFolder =
        error instanceof FolderRefusedError || aboutFolder.includes(serverResponseCode);
      if (left.length <= 1 || isAboutFolder) {
        this.#drop(left, error instanceof MailboxFullError ? 'full' : 'refused');
        return;
      }
      // One message can be the reason. Halving finds it, and only it is left out.
      const middle = Math.ceil(left.length / 2);
      const leftIds = left.map(({ id }) => id);
      await this.#carryOut(client, leftIds.slice(0, middle));
      await this.#carryOut(client, leftIds.slice(middle));
    }
  }

  async #change(client: ImapFlow, first: WaitingChange, search: Search): Promise<void> {
    const { kind, path, target } = first;
    if (target === null) {
      if (kind === 'delete') await this.#delete(client, search.found);
      else await this.#changeFlag(client, first, search.found);
      return;
    }
    const roles = this.#changes.roles(this.#options.account);
    const isLabelled = isGmail(first);
    // All Mail is not a label, so nothing can be moved out of it but into Trash and Junk.
    const isLabelOnly =
      kind === 'copy' || (isLabelled && path === roles.get('all') && !isBin(target, roles));
    if (isLabelOnly) await this.#label(client, target, search.found);
    else if (client.capabilities.has('MOVE')) await this.#move(client, target, search);
    else await this.#copyAndDelete(client, path, target, search);
  }

  async #changeFlag(client: ImapFlow, first: WaitingChange, found: Found[]): Promise<void> {
    const { kind, flag } = first;
    const isWanted = kind === 'add-flag';
    const flags = [flag ?? ''];
    const different = found.filter((one) => one.flags.has(flag ?? '') !== isWanted);
    const asked = this.#changes.markTried(different);
    if (asked.length > 0) {
      const range = rangeOf(asked);
      await ask(client, () =>
        isWanted
          ? client.messageFlagsAdd(range, flags, { uid: true })
          : client.messageFlagsRemove(range, flags, { uid: true }),
      );
    }
    this.#finish(found.map(({ change }) => change));
  }

  async #delete(client: ImapFlow, found: Found[]): Promise<void> {
    const asked = this.#changes.markTried(found);
    if (asked.length === 0) return;
    await removeOpen(client, asked);
    const isMarkedOnly = !client.capabilities.has('UIDPLUS');
    this.#finish(
      asked.map(({ change }) => change),
      new Map(),
      isMarkedOnly,
    );
  }

  /** Gmail only. A label that is there already stays as it is, so asking twice does no harm. */
  async #label(client: ImapFlow, target: string, found: Found[]): Promise<void> {
    const asked = this.#changes.markTried(found);
    if (asked.length === 0) return;
    const { uidMap, uidValidity } = await file(client, () =>
      ask(client, () => client.messageCopy(rangeOf(asked), target, { uid: true })),
    );
    this.#finish(
      asked.map(({ change }) => change),
      toArrivals(asked, uidMap, uidValidity),
    );
  }

  async #move(client: ImapFlow, target: string, { found, uidValidity }: Search): Promise<void> {
    const asked = this.#changes.markTried(found);
    const [first] = asked;
    if (!first) return;
    const moved = await file(client, () =>
      ask(client, () => client.messageMove(rangeOf(asked), target, { uid: true })),
    );
    const arrivals = toArrivals(asked, moved.uidMap, moved.uidValidity);
    const isKnown = ({ change }: Found) => arrivals.has(change.id);
    this.#finish(
      asked.filter(isKnown).map(({ change }) => change),
      arrivals,
    );
    const unknown = asked.filter((one) => !isKnown(one));
    if (unknown.length === 0) return;
    // The library also calls it a success when the server moved nothing, because one of the
    // messages had just been removed.
    await open(client, first.change.path, true, uidValidity);
    const left = await identify(client, unknown.map(toUid), isGmail(first.change));
    await this.#settleGone(
      client,
      unknown.filter(({ uid }) => !left.has(uid)).map(({ change }) => change),
    );
    if (left.size > 0) throw new NotDoneError();
  }

  /**
   * For a server without MOVE. The copies are looked for before the originals are taken away, and
   * after a lost connection before a copy is asked for again.
   */
  async #copyAndDelete(
    client: ImapFlow,
    path: string,
    target: string,
    { found, uidValidity }: Search,
  ): Promise<void> {
    let asked = found;
    let copiedFrom = found[0]?.change.copiedFrom ?? null;
    const isAskedBefore = copiedFrom !== null;
    if (copiedFrom === null) {
      const status = await ask(client, () => client.status(target, { uidNext: true }));
      copiedFrom = status.uidNext ?? 1;
      asked = this.#changes.markTried(found, copiedFrom);
      if (asked.length === 0) return;
      try {
        await file(client, () =>
          ask(client, () => client.messageCopy(rangeOf(asked), target, { uid: true })),
        );
      } catch (error) {
        if (isRefusal(error)) this.#changes.markTried(asked);
        throw error;
      }
    }

    const copies = await this.#findCopies(client, target, asked, copiedFrom);
    const copied = asked.filter(({ change }) => copies.has(change.id));
    const missing = asked.filter(({ change }) => !copies.has(change.id));
    if (copied.length > 0) {
      try {
        if (await open(client, path, true, uidValidity)) {
          await file(client, () => removeOpen(client, copied));
        }
      } catch (error) {
        if (isRefusal(error) && client.usable) {
          await this.#takeBack(client, path, target, copied, copies);
          this.#changes.markTried(copied);
        }
        throw error;
      }
      this.#finish(
        copied.map(({ change }) => change),
        copies,
        !client.capabilities.has('UIDPLUS'),
      );
    }
    if (missing.length === 0) return;
    // The connection was lost before the server heard of it: from the beginning, then.
    this.#changes.markTried(missing);
    if (!isAskedBefore) throw new NotDoneError();
  }

  /** The originals could not be taken away, so the copies have to go. */
  async #takeBack(
    client: ImapFlow,
    path: string,
    target: string,
    copied: readonly Found[],
    copies: ReadonlyMap<number, Arrival>,
  ): Promise<void> {
    await unlessRefused(client, async () => {
      await open(client, path, true);
      // Only where the original is sure to stay: two messages are better than none.
      const originals = await identify(client, copied.map(toUid), isGmail(copied[0]?.change));
      const unneeded = copied.flatMap(({ change, uid }) => {
        const original = originals.get(uid);
        const copy = copies.get(change.id);
        return original && !isMarked(original.flags) && copy
          ? { change, uid: copy.uid, flags: new Set<string>() }
          : [];
      });
      if (unneeded.length === 0) return;
      await open(client, target, true);
      await file(client, () => removeOpen(client, unneeded));
      this.#changes.forgetCopies(this.#options.account, target, unneeded.map(toUid));
    });
  }

  /** The copies made since the target's next number was `from`, each for one change. */
  async #findCopies(
    client: ImapFlow,
    target: string,
    found: readonly Found[],
    from: number,
  ): Promise<Map<number, Arrival>> {
    const copies = new Map<number, Arrival>();
    const mailbox = await open(client, target, false);
    if (!mailbox || mailbox.exists === 0) return copies;
    const arrived = await client.fetchAll(`${from}:*`, comparisonQuery, { uid: true });
    assertConnected(client);
    // A range that begins after the last message still gives the last message.
    const free = new Set(arrived.filter(({ uid }) => uid >= from));
    for (const { change } of found) {
      const copy = [...free].find((one) => isSame(change, one, false));
      if (!copy) continue;
      free.delete(copy);
      copies.set(change.id, { uid: copy.uid, uidValidity: mailbox.uidValidity });
    }
    return copies;
  }

  /**
   * The messages are not where the changes were to find them. When the server had been asked
   * before, or another mail program did the same, that is what was wanted.
   */
  async #settleGone(client: ImapFlow, gone: readonly WaitingChange[]): Promise<void> {
    const [first] = gone;
    if (!first) return;
    if (first.target === null) {
      const isDeleted = ({ kind, isTried }: WaitingChange) => kind === 'delete' && isTried;
      this.#finish(gone.filter(isDeleted));
      this.#drop(
        gone.filter((change) => !isDeleted(change)),
        'gone',
      );
      return;
    }
    const { account } = this.#options;
    const { target } = first;
    const arrivals = new Map<number, Arrival>();
    const arrived: WaitingChange[] = [];
    const mailbox = await unlessRefused(client, () => open(client, target, false));
    const taken = new Set<number>();
    for (const change of gone) {
      if (!mailbox || mailbox.exists === 0) break;
      const hits = (await search(client, change, false)).filter(({ flags }) => !isMarked(flags));
      if (hits.length === 0) continue;
      arrived.push(change);
      const { uidValidity } = mailbox;
      // The newest that is not known as another message. If all are, the next check sorts it out.
      const uid = hits
        .map(toUid)
        .sort((a, b) => b - a)
        .find((one) => {
          const arrival = { uid: one, uidValidity };
          return (
            !taken.has(one) && !this.#changes.isOther(account, target, arrival, change.messageId)
          );
        });
      if (uid === undefined) continue;
      taken.add(uid);
      arrivals.set(change.id, { uid, uidValidity });
    }
    this.#finish(arrived, arrivals);
    this.#drop(
      gone.filter((change) => !arrived.includes(change)),
      'gone',
    );
  }

  /**
   * Opens the folder for writing and finds the messages of the changes in it. A number counts only
   * when the message that has it is the right one. Otherwise the message is looked for.
   */
  async #find(client: ImapFlow, path: string, batch: readonly WaitingChange[]): Promise<Search> {
    const result: Search = { found: [], gone: [], several: [], uidValidity: 0 };
    const mailbox = await open(client, path, true);
    if (!mailbox || mailbox.exists === 0) return { ...result, gone: [...batch] };
    const { uidValidity } = mailbox;
    result.uidValidity = uidValidity;
    const numbered = batch.flatMap((change) =>
      change.uid !== null && change.uidValidity === uidValidity ? change.uid : [],
    );
    const byUid = await identify(client, numbered, isGmail(batch[0]));
    for (const change of batch) {
      const numbersCount = change.uidValidity === uidValidity;
      const expected = numbersCount ? byUid.get(change.uid ?? 0) : undefined;
      let hits: FetchMessageObject[];
      if (expected && isSame(change, expected, false)) {
        hits = [expected];
      } else {
        hits = (await search(client, change, true)).filter(({ uid }) => {
          const place = { uid, uidValidity };
          return !this.#changes.isOther(this.#options.account, path, place, change.messageId);
        });
      }
      // Marked by another mail program means deleted, but it can also be our own half-made change.
      const mayBeMarked = change.kind === 'delete' || change.copiedFrom !== null;
      hits = hits.filter(({ flags }) => mayBeMarked || !isMarked(flags));
      const [hit] = hits;
      if (!hit) result.gone.push(change);
      else if (hits.length > 1) result.several.push(change);
      else result.found.push({ change, uid: hit.uid, flags: hit.flags ?? new Set() });
    }
    return result;
  }

  #finish(
    changes: readonly WaitingChange[],
    arrivals?: ReadonlyMap<number, Arrival>,
    leavesDeleted?: boolean,
  ): void {
    if (changes.length === 0) return;
    const { account } = this.#options;
    this.#show(this.#changes.finish(account, changes, arrivals, leavesDeleted));
  }

  #drop(changes: readonly WaitingChange[], reason: keyof typeof reasons): void {
    if (changes.length === 0) return;
    const { account } = this.#options;
    const { dropped, paths } = this.#changes.drop(account, changes);
    for (const { action, messageId } of dropped) {
      // The user did not ask for it, and the app finds out by itself what became of it.
      if (action === 'errand') continue;
      const key = `${action} ${reason}`;
      const failure = this.#failures.get(key) ?? {
        account,
        action,
        messages: [],
        reason: reasons[reason],
      };
      // One undo can ask for several things about a message.
      if (!failure.messages.includes(messageId)) failure.messages.push(messageId);
      this.#failures.set(key, failure);
    }
    this.#show(paths);
  }

  #show(paths: string[]): void {
    if (paths.length > 0) this.#options.onChanged(paths);
  }
}

interface Mailbox {
  exists: number;
  uidValidity: number;
}

const isGmail = (change: WaitingChange | undefined) => typeof change?.gmailId === 'string';
const isMarked = (flags: ReadonlySet<string> | undefined) => flags?.has('\\Deleted') === true;
const toUid = ({ uid }: { uid: number }) => uid;
const rangeOf = (found: readonly { uid: number }[]) => toRange(found.map(toUid));

/** Undefined when there is no such folder. */
export async function open(
  client: ImapFlow,
  path: string,
  forWriting: boolean,
  uidValidity?: number,
): Promise<Mailbox | undefined> {
  try {
    const mailbox = await client.mailboxOpen(path, { readOnly: !forWriting });
    assertConnected(client);
    const now = Number(mailbox.uidValidity);
    if (uidValidity !== undefined && now !== uidValidity) {
      throw new ServerFaultError('The server numbered a folder anew in the middle of a change.');
    }
    return { exists: mailbox.exists, uidValidity: now };
  } catch (error) {
    if (!isRefusal(error) || !client.usable) throw error;
    if ((error as { mailboxMissing?: boolean }).mailboxMissing) return undefined;
    throw new FolderRefusedError();
  }
}

/** Reads from the open folder what tells messages apart, by number. */
async function identify(
  client: ImapFlow,
  uids: readonly number[],
  isGmail: boolean,
): Promise<Map<number, FetchMessageObject>> {
  const messages = new Map<number, FetchMessageObject>();
  if (uids.length === 0) return messages;
  const query = isGmail ? identityQuery : comparisonQuery;
  await fetchReadable(client, uids, async (part) => {
    for (const message of await client.fetchAll(toRange(part), query, { uid: true })) {
      messages.set(message.uid, message);
    }
  });
  return messages;
}

/** Looks in the open folder for the message of a change by its identity alone. */
async function search(
  client: ImapFlow,
  change: WaitingChange,
  byDate: boolean,
): Promise<FetchMessageObject[]> {
  const { gmailId, headerId, size } = change;
  let query = {};
  if (gmailId !== null) query = { emailId: gmailId };
  else if (headerId !== null) query = { header: { 'message-id': headerId } };
  else query = { larger: size - 1, smaller: size + 1 };
  const uids = await ask(client, () => client.search(query, { uid: true, strict: true }));
  const messages = await identify(client, Array.isArray(uids) ? uids : [], gmailId !== null);
  return [...messages.values()].filter((message) => isSame(change, message, byDate));
}

/** For what a change writes to bring messages into another folder. */
async function file<T>(client: ImapFlow, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isMailboxFull(error) && isConnected(client)) throw new MailboxFullError();
    throw error;
  }
}

/**
 * Takes messages out of the open folder, exactly these. A server without UIDPLUS cannot do that,
 * so there they are only marked. When the server says no, for now or for good, they are not left
 * marked either.
 */
export async function removeOpen(
  client: ImapFlow,
  found: readonly Pick<Found, 'uid' | 'flags'>[],
): Promise<void> {
  const range = rangeOf(found);
  try {
    await ask(client, () =>
      client.capabilities.has('UIDPLUS')
        ? client.messageDelete(range, { uid: true })
        : client.messageFlagsAdd(range, ['\\Deleted'], { uid: true }),
    );
  } catch (error) {
    if (isConnected(client)) await unmarkOpen(client, found);
    throw error;
  }
}

/** Takes the mark off again. What was marked before stays marked. */
async function unmarkOpen(
  client: ImapFlow,
  found: readonly Pick<Found, 'uid' | 'flags'>[],
): Promise<void> {
  const ours = found.filter(({ flags }) => !isMarked(flags));
  if (ours.length === 0) return;
  await unlessRefused(client, () =>
    ask(client, () => client.messageFlagsRemove(rangeOf(ours), ['\\Deleted'], { uid: true })),
  );
}

async function unlessRefused<T>(client: ImapFlow, work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    if (!isRefusal(error) || !client.usable) throw error;
    return undefined;
  }
}

function toArrivals(
  asked: readonly Found[],
  uidMap: ReadonlyMap<number, number> | undefined,
  uidValidity: bigint | undefined,
): Map<number, Arrival> {
  const arrivals = new Map<number, Arrival>();
  if (uidValidity === undefined) return arrivals;
  for (const { change, uid } of asked) {
    const arrived = uidMap?.get(uid);
    if (arrived) arrivals.set(change.id, { uid: arrived, uidValidity: Number(uidValidity) });
  }
  return arrivals;
}
