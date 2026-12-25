import type { ImapFlow } from 'imapflow';
import type { FolderRole } from '../../shared/mail.ts';
import type { Clock, Timer } from '../clock.ts';
import type { AccountSettings, FolderWork } from '../sync/accountSync.ts';
import { isBusy, isConnected, NotDoneError } from '../sync/connection.ts';
import {
  type DraftCopy,
  deleteDrafts,
  deleteFromTrash,
  type FoundDrafts,
  findDrafts,
  isMarked,
  moveDrafts,
} from '../sync/draftsFolder.ts';
import { fileCopy } from '../sync/sentFolder.ts';
import { copyDraft } from './compose.ts';
import type { CopyState, DraftStore, DraftVersion } from './draftStore.ts';

/** After the last change, and between two copies of a draft that goes on changing. */
const copyAfter = { pause: 30_000, typing: 2 * 60_000 };

/** A draft with more than this in files is copied only when its window is closed. */
const bigFiles = 5_000_000;

/** After something about one draft did not work, or no draft could be dealt with, or a refusal. */
const tryAgainAfter = { one: 5 * 60_000, all: 60_000, refusal: 60 * 60_000 };

/** How far a clock may have been wrong when a copy was made. */
const clockMargin = 24 * 60 * 60_000;

/** Timers of a computer that sleeps stand still, so no single one is long. */
const longestTimer = 60 * 60_000;

const draftFlags = ['\\Draft', '\\Seen'];

interface Options {
  account: Pick<AccountSettings, 'id' | 'kind'>;
  store: DraftStore;
  clock: Clock;
  inDraftsFolder(work: FolderWork): Promise<void>;
  onChanged(ids: readonly number[]): void;
}

interface Folders {
  drafts: string | undefined;
  trash: string | undefined;
  /** Undefined without a folder for drafts. */
  found: FoundDrafts | undefined;
}

/**
 * Keeps one copy of each draft of an account in the account's folder for drafts. Every round looks
 * first at what is there, by the header that names the draft, and then does what is missing. So it
 * can be broken off anywhere and begin again.
 */
export class DraftCopier {
  readonly #options: Options;
  #timer: Timer | undefined;
  #isStopped = false;
  #isWorking = false;
  /**
   * When to look at the folder even if no draft has changed, because someone else may have changed
   * it, or a round did not end. At the start at once, because the app was not there.
   */
  #lookAt: number | undefined = 0;
  #pausedUntil = 0;
  /** What did not work, by mark. It counts only as long as nothing about the draft is different. */
  readonly #failed = new Map<string, { state: string; until: number }>();

  constructor(options: Options) {
    this.#options = options;
    this.wake();
  }

  /** To be called when a draft was changed, or a message that was one. */
  wake(): void {
    this.#timer?.cancel();
    // The end of a round calls this too, and so finds out what happened during it.
    if (this.#isStopped || this.#isWorking) return;
    const { clock, inDraftsFolder } = this.#options;
    const now = clock.now();
    const time = this.#nextTime();
    if (time === undefined) return;
    if (time > now) {
      this.#timer = clock.after(Math.min(time - now, longestTimer), () => this.wake());
      return;
    }
    this.#isWorking = true;
    this.#lookAt = undefined;
    const end = () => {
      this.#isWorking = false;
      this.wake();
    };
    inDraftsFolder((client, pathOf) => this.#work(client, pathOf)).then(end, () => {
      this.#pausedUntil = clock.now() + tryAgainAfter.all;
      this.#lookAt = this.#pausedUntil;
      end();
    });
  }

  /** To be called when the folder for drafts looks different on the server. */
  lookAgain(): void {
    this.#lookAt = 0;
    this.wake();
  }

  stop(): void {
    this.#isStopped = true;
    this.#timer?.cancel();
  }

  /** Undefined when there is nothing to do until something changes. */
  #nextTime(): number | undefined {
    const { store, account, clock } = this.#options;
    let rows: CopyState[];
    try {
      rows = store.copies(account.id);
    } catch {
      return clock.now() + tryAgainAfter.all;
    }
    const times = rows.map((row) => this.#dueAt(row));
    if (this.#lookAt !== undefined && rows.some((row) => row.copyVersion > 0)) {
      times.push(this.#lookAt);
    }
    const time = Math.min(...times);
    return time === Number.POSITIVE_INFINITY ? undefined : Math.max(time, this.#pausedUntil);
  }

  #dueAt(row: CopyState): number {
    const failed = this.#failed.get(row.mark);
    const earliest = failed?.state === stateOf(row) ? failed.until : 0;
    return Math.max(earliest, timeFor(row));
  }

  /** One round. It can run again from the beginning when the connection is lost. */
  async #work(
    client: ImapFlow,
    pathOf: (role: FolderRole) => string | undefined,
  ): Promise<boolean> {
    const { store, account } = this.#options;
    const rows = store.copies(account.id).filter(({ task }) => task !== 'wait');
    if (rows.length === 0) return false;
    const drafts = pathOf('drafts');
    const found = drafts === undefined ? undefined : await this.#look(client, drafts, rows);
    const folders = { drafts, trash: pathOf('trash'), found };
    let isNew = false;
    for (const row of rows) {
      try {
        if (await this.#settle(client, row, folders)) isNew = true;
      } catch (error) {
        if (!isConnected(client) || isBusy(error)) throw error;
        // Whatever it is about, it is about this one, and the others go on.
        this.#postpone(row, tryAgainAfter.one);
        this.#lookAt ??= this.#options.clock.now() + tryAgainAfter.one;
      }
    }
    return isNew;
  }

  /** Before a copy counts as gone, the whole folder has been looked through. */
  async #look(client: ImapFlow, path: string, rows: readonly CopyState[]): Promise<FoundDrafts> {
    const since = Math.min(...rows.map(({ madeAt }) => madeAt)) - clockMargin;
    const found = await findDrafts(client, path, since);
    const isMissing = rows.some(
      (row) =>
        row.copyVersion > 0 &&
        !found.copies.some((copy) => copy.mark === row.mark && !isMarked(copy)),
    );
    return found.isWhole || !isMissing ? found : findDrafts(client, path, 0);
  }

  /** Does for one draft what is due. Returns whether anything on the server is different. */
  async #settle(client: ImapFlow, row: CopyState, folders: Folders): Promise<boolean> {
    const { store, clock } = this.#options;
    const { found } = folders;
    // One that was marked as deleted and not removed goes with the next that has to.
    const canRemove = client.capabilities.has('UIDPLUS');
    const copies = (found?.copies ?? [])
      .filter((copy) => copy.mark === row.mark && (canRemove || !isMarked(copy)))
      .sort((a, b) => b.version - a.version || b.uid - a.uid);
    const isDue = this.#dueAt(row) <= clock.now();
    if (row.task === 'keep') return this.#keep(client, row, folders, copies, isDue);
    if (!isDue) return false;
    const isTrashed = row.task === 'trash' && (await this.#trash(client, row, folders, copies));
    if (row.task === 'delete') await this.#delete(client, row, folders, copies);
    // One that the server did not show could be left.
    if (found && !found.isComplete) throw new NotDoneError();
    store.copiesAreDone(row.mark);
    return isTrashed || copies.length > 0;
  }

  async #keep(
    client: ImapFlow,
    row: CopyState,
    folders: Folders,
    copies: readonly DraftCopy[],
    isDue: boolean,
  ): Promise<boolean> {
    const { store, clock, onChanged } = this.#options;
    const { mark } = row;
    const { drafts, found } = folders;
    if (drafts === undefined || !found) {
      if (isDue) this.#postpone(row, tryAgainAfter.one);
      return false;
    }
    const newest = copies.find((copy) => !isMarked(copy));
    const { uidValidity } = found;
    if (newest) {
      const isKnown =
        newest.version === row.copyVersion &&
        newest.uid === row.copyUid &&
        uidValidity === row.copyUidValidity;
      if (!isKnown) store.noteCopy(mark, { ...newest, uidValidity }, clock.now());
    } else if (row.copyVersion > 0 && found.isComplete) {
      // It counts only when the server showed all that it has.
      const isDropped = store.copyIsGone(mark, clock.now());
      onChanged([row.id]);
      if (isDropped) return false;
    }
    let isNew = false;
    let superseded = copies.filter((copy) => copy !== newest);
    const isCurrent = newest !== undefined && newest.version === row.version;
    const draft = isDue && !isCurrent ? store.readForCopy(mark) : undefined;
    if (draft) {
      const { uid = null, uidValidity: given } = await this.#put(client, drafts, draft, row);
      store.noteCopy(
        mark,
        { version: draft.version, uid, uidValidity: given === undefined ? null : Number(given) },
        clock.now(),
      );
      superseded = [...copies];
      isNew = true;
    }
    if (isNew || newest) onChanged([row.id]);
    await this.#delete(client, row, folders, superseded);
    return isNew || superseded.length > 0;
  }

  async #put(client: ImapFlow, path: string, draft: DraftVersion, row: CopyState) {
    const { clock } = this.#options;
    const source = await copyDraft(draft, row.mark);
    const filed = await fileCopy(client, path, source, draftFlags, clock.now());
    if (!filed) {
      // Such as for its size. Another version may be smaller, and is tried at its own time.
      this.#postpone(row, tryAgainAfter.refusal);
      throw new NotDoneError();
    }
    return filed;
  }

  /** Brings one copy to Trash and deletes the others. Returns whether there is one. */
  async #trash(
    client: ImapFlow,
    row: CopyState,
    folders: Folders,
    copies: readonly DraftCopy[],
  ): Promise<boolean> {
    const { store, clock } = this.#options;
    const { drafts, trash, found } = folders;
    // Without a Trash folder nothing is deleted, and what is in the other folder stays there.
    if (trash === undefined) return false;
    const newest = copies.find((copy) => !isMarked(copy));
    const draft = store.readForCopy(row.mark);
    let kept = newest && (!draft || newest.version === draft.version) ? newest : undefined;
    if (!kept && draft) {
      const since = draft.changedAt - clockMargin;
      const { copies: trashed } = await findDrafts(client, trash, since);
      const isThere = trashed.some(
        (copy) => copy.mark === row.mark && copy.version === draft.version && !isMarked(copy),
      );
      if (!isThere) {
        const source = await copyDraft(draft, row.mark);
        // When the server does not take it, an older copy is better than none.
        if (!(await fileCopy(client, trash, source, draftFlags, clock.now()))) kept = newest;
      }
    }
    if (kept && drafts !== undefined && found) {
      await moveDrafts(client, drafts, found.uidValidity, [kept], trash);
    }
    await this.#delete(
      client,
      row,
      folders,
      copies.filter((copy) => copy !== kept),
    );
    return true;
  }

  /**
   * Deletes copies for good. In Gmail a message that is deleted from the folder for drafts stays in
   * All Mail, so there they go to Trash first. Which ones is written down before.
   */
  async #delete(
    client: ImapFlow,
    row: CopyState,
    { drafts, trash, found }: Folders,
    copies: readonly DraftCopy[],
  ): Promise<void> {
    const { account, store } = this.#options;
    if (drafts === undefined || !found) return;
    if (account.kind !== 'gmail' || trash === undefined) {
      await deleteDrafts(client, drafts, found.uidValidity, copies);
      return;
    }
    const leaving = new Set([...row.leaving, ...copies.flatMap(({ gmailId }) => gmailId ?? [])]);
    if (leaving.size === 0) return;
    store.noteLeaving(row.mark, [...leaving]);
    await moveDrafts(client, drafts, found.uidValidity, copies, trash);
    await deleteFromTrash(client, trash, row.mark, [...leaving]);
    store.noteLeaving(row.mark, []);
  }

  #postpone(row: CopyState, milliseconds: number): void {
    const failed = this.#failed.get(row.mark);
    const state = stateOf(row);
    const until = this.#options.clock.now() + milliseconds;
    // The wait after a refusal is not made shorter by the failure that it leads to.
    if (failed?.state === state && failed.until > until) return;
    this.#failed.set(row.mark, { state, until });
  }
}

const stateOf = ({ task, version }: CopyState) => `${task} ${version}`;

/** When something is to be done for a draft, if nothing changes until then. */
function timeFor(row: CopyState): number {
  const { task, version, copyVersion, isOpen, bytes, changedAt, behindSince, copiedAt } = row;
  if (task === 'wait') return Number.POSITIVE_INFINITY;
  if (task !== 'keep') return 0;
  if (version === 0 || version === copyVersion) return Number.POSITIVE_INFINITY;
  if (!isOpen) return 0;
  if (bytes > bigFiles) return Number.POSITIVE_INFINITY;
  return Math.max(
    (copiedAt ?? 0) + (copiedAt === null ? 0 : copyAfter.typing),
    Math.min(changedAt + copyAfter.pause, (behindSince ?? changedAt) + copyAfter.typing),
  );
}
