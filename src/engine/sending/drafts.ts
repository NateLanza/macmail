import { EventEmitter } from 'node:events';
import { CallError } from '../../shared/callError.ts';
import type { Draft, DraftChange, DraftFields, DraftSummary } from '../../shared/drafts.ts';
import type { Address } from '../../shared/mail.ts';
import type { OutgoingFile } from '../../shared/outbox.ts';
import type { MessageReference } from '../cache/changes.ts';
import type { Clock } from '../clock.ts';
import type { AccountSettings, FolderWork } from '../sync/accountSync.ts';
import { chooseFrom, emptyFields } from './answer.ts';
import { DraftCopier } from './draftCopier.ts';
import type { CopyState, DraftStore, NewDraft } from './draftStore.ts';

interface Events {
  /** After every change. */
  changed: [DraftChange];
}

/**
 * The drafts, and what a writing window does with them. Whatever a call has changed is on the disk
 * when it returns. Without a network, or for an account that does not run, the same calls work, and
 * the copy on the server is made later. To send a draft is a call of the outbox.
 */
export class Drafts extends EventEmitter<Events> {
  readonly #store: DraftStore;
  readonly #clock: Clock;
  readonly #copiers = new Map<string, DraftCopier>();
  /** A window can still be open that wants to write from one of these. */
  readonly #removed = new Set<string>();

  constructor(store: DraftStore, clock: Clock) {
    super();
    this.#store = store;
    this.#clock = clock;
  }

  /**
   * Makes an empty draft for a window that opens now. If nothing is saved until the window is
   * closed, or until the next start, the draft is thrown away.
   */
  make(account: string): Draft {
    const from = chooseFrom(this.addresses(account), []);
    return this.add({ fields: emptyFields(account, from) });
  }

  /** The same for one with something in it already. */
  add(draft: NewDraft): Draft {
    this.#assertNotRemoved(draft.fields.account);
    return this.open(saving('draft', () => this.#store.add(draft, this.#clock.now())));
  }

  /**
   * To be called at the start. Throws away what nobody has changed, apart from these, which have a
   * window: this process can be another one while the windows stay.
   */
  forgetUnchanged(open: readonly number[]): void {
    try {
      this.#store.forgetUnchanged(open);
    } catch {
      // The disk can be full. Mail works without this, and the next start tries it again.
    }
  }

  /** Without a window. Undefined when it is gone. */
  read(id: number): Draft | undefined {
    return this.#store.read(id);
  }

  /** For a window that shows it from now on. */
  open(id: number): Draft {
    if (!saving('draft', () => this.#store.open(id))) throw gone();
    const draft = this.#store.read(id);
    if (!draft) throw gone();
    this.tell([id]);
    const { fields, files } = draft;
    return { id, fields, files };
  }

  /** All but the files. */
  save(id: number, fields: DraftFields): void {
    this.#assertNotRemoved(fields.account);
    this.#change(id, () => this.#store.save(id, fields, this.#clock.now()));
  }

  /** Returns the file's id. One with this key is there once at most, however often it is added. */
  addFile(id: number, file: OutgoingFile, key: string | null = null): number {
    let fileId: number | undefined;
    this.#change(id, () => {
      fileId = this.#store.addFile(id, file, key, this.#clock.now());
      return fileId !== undefined;
    });
    return Number(fileId);
  }

  /** When it is not there any more, nothing happens. The answer of the first time can be lost. */
  removeFile(id: number, fileId: number): void {
    this.#change(id, () => this.#store.removeFile(id, fileId, this.#clock.now()));
  }

  list(): DraftSummary[] {
    return this.#store.list();
  }

  /** How many of an account the server does not have as they are now. An empty one is no loss. */
  uncopied(account: string): number {
    return this.#store.copies(account).filter(isOnlyHere).length;
  }

  /** Its window was closed. Nothing happens when the draft was sent or discarded before. */
  close(id: number): void {
    const account = this.#store.summary(id)?.account;
    if (saving('draft', () => this.#store.close(id))) this.tell([id], account);
  }

  /** A copy of it goes to Trash, as soon as the server can be reached. */
  discard(id: number): void {
    const account = this.#store.summary(id)?.account;
    if (!saving('draft', () => this.#store.discard(id))) throw gone();
    this.tell([id], account);
  }

  /** No copy of it goes to Trash. Only for what the user has not written. */
  deleteForever(id: number): void {
    const account = this.#store.summary(id)?.account;
    if (!saving('draft', () => this.#store.deleteForever(id))) throw gone();
    this.tell([id], account);
  }

  /** The rest is for the engine. To be called when drafts have changed, also those that are gone. */
  tell(ids: readonly number[], account = ''): void {
    for (const id of ids) {
      const draft = this.#store.summary(id) ?? null;
      const change = { account: draft?.account ?? account, id, draft };
      this.emit('changed', change);
    }
    // All of them, because a draft can have left a copy in another account.
    for (const copier of this.#copiers.values()) copier.wake();
  }

  /**
   * The draft that a message in the mail folder is the copy of, or that was made from it.
   * Undefined when there is none. Throws when it was sent or discarded in the meantime.
   */
  find(account: string, message: MessageReference, mark: string | undefined): number | undefined {
    const found =
      (mark === undefined ? undefined : this.#store.findByMark(mark)) ??
      this.#store.findBySource(account, message);
    if (found && !found.isDraft) {
      throw new CallError('too-late', 'The draft was sent or thrown away already.');
    }
    return found?.id;
  }

  /** What the user writes from with an account, the usual address first. */
  addresses(account: string): Address[] {
    return this.#store.addresses(account);
  }

  saveAddresses(account: string, addresses: readonly Address[]): void {
    try {
      this.#store.saveAddresses(account, addresses);
    } catch {
      // What is written then goes by what was saved before.
    }
  }

  startAccount(
    account: AccountSettings,
    inDraftsFolder: (work: FolderWork) => Promise<void>,
  ): void {
    const { id, user, addresses = [{ name: '', address: user }] } = account;
    this.#removed.delete(id);
    this.saveAddresses(id, addresses);
    const copier = new DraftCopier({
      account,
      store: this.#store,
      clock: this.#clock,
      inDraftsFolder,
      onChanged: (ids) => this.tell(ids, account.id),
    });
    this.#copiers.set(account.id, copier);
  }

  stopAccount(id: string): void {
    this.#copiers.get(id)?.stop();
    this.#copiers.delete(id);
  }

  /** For one that was removed. The store says what is deleted. */
  forgetAccount(id: string): void {
    const drafts = this.list().filter(({ account }) => account === id);
    this.#store.forgetAccount(id);
    this.#removed.add(id);
    // One can still have a window.
    this.tell(
      drafts.map((draft) => draft.id),
      id,
    );
  }

  /** A message that was a draft has got further, so its copy may have to go. */
  wake(account: string): void {
    this.#copiers.get(account)?.wake();
  }

  /** Someone has changed the account's folder for drafts. */
  lookAgain(account: string): void {
    this.#copiers.get(account)?.lookAgain();
  }

  #assertNotRemoved(account: string): void {
    if (this.#removed.has(account)) {
      throw new CallError('no-such-account', 'There is no such account.');
    }
  }

  #change(id: number, write: () => boolean): void {
    if (!saving('draft', write)) throw gone();
    this.tell([id]);
  }
}

const isOnlyHere = ({ task, version, copyVersion }: CopyState) =>
  task === 'keep' && version !== copyVersion;

/** These two are for the outbox too. */
export function saving<T>(what: 'draft' | 'message', write: () => T): T {
  try {
    return write();
  } catch {
    throw new CallError('not-saved', `The ${what} could not be saved on this Mac.`);
  }
}

export const gone = () => new CallError('message-gone', 'The draft is not there any more.');
