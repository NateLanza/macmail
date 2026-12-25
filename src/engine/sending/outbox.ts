import { EventEmitter } from 'node:events';
import { CallError } from '../../shared/callError.ts';
import type { FolderRole } from '../../shared/mail.ts';
import {
  type OutboxAction,
  type OutboxChange,
  type OutboxHistory,
  type OutboxMessage,
  type OutboxState,
  type OutgoingMessage,
  sentShownFor,
} from '../../shared/outbox.ts';
import type { Clock } from '../clock.ts';
import type { AccountSettings, FolderWork } from '../sync/accountSync.ts';
import { type BounceReport, readBounceReport } from './bounceReport.ts';
import { finishMessage } from './compose.ts';
import { Correspondents } from './correspondents.ts';
import { DraftStore, type Errand } from './draftStore.ts';
import { Drafts, gone, saving } from './drafts.ts';
import { openOutbox } from './schema.ts';
import { AccountSender } from './sender.ts';
import { OutboxStore } from './store.ts';

interface Events {
  /** After every change. */
  changed: [OutboxChange];
  /** Once for a message that could not be sent for 15 minutes. Trying goes on. */
  late: [OutboxMessage];
  /** Once each time that a message comes to need attention. */
  'needs-attention': [OutboxMessage];
  /** Once each time that only the user can say whether a message arrived. */
  'needs-answer': [OutboxMessage];
  /** Once for each report that says something new: a message did not reach somebody. */
  bounced: [OutboxMessage];
  /** Once for all that went later than the user had chosen, because the app was not there. */
  missed: [OutboxMessage[]];
}

const unsent: readonly OutboxState[] = ['waiting', 'sending', 'retrying'];

/** The messages to send, and what the user can do with them. */
export class Outbox extends EventEmitter<Events> {
  readonly drafts: Drafts;
  readonly correspondents: Correspondents;
  readonly #store: OutboxStore;
  readonly #draftStore: DraftStore;
  readonly #clock: Clock;
  readonly #senders = new Map<string, AccountSender>();
  readonly #running = new Set<string>();
  #isPaused = false;

  constructor(path: string, clock: Clock) {
    super();
    this.#clock = clock;
    const database = openOutbox(path, clock.now());
    this.#store = new OutboxStore(database);
    this.#draftStore = new DraftStore(database);
    this.#store.recover(clock.now());
    this.drafts = new Drafts(this.#draftStore, clock);
    this.correspondents = new Correspondents(database);
  }

  /**
   * Resolves with the message's id once the message is on the disk. From then on it is sent,
   * whatever happens to the app, but not before `goAt`. If it rejects, nothing of it is saved.
   */
  async send(message: OutgoingMessage, goAt = this.#clock.now()): Promise<number> {
    this.#assertSending(message.account);
    const finished = await finishMessage(message);
    // The account can have been stopped or removed meanwhile.
    this.#assertSending(message.account);
    const id = saving('message', () => this.#store.add(message, finished, this.#clock.now(), goAt));
    this.#announce([id]);
    this.#senders.get(message.account)?.wake();
    return id;
  }

  /**
   * The same for a draft, as it was last saved. At every moment there is either the draft or the
   * message. If it rejects, the draft is as it was. With `isPlanned` the user has chosen the time.
   */
  async sendDraft(draftId: number, goAt = this.#clock.now(), isPlanned = false): Promise<number> {
    for (;;) {
      const draft = this.#draftStore.read(draftId);
      if (!draft) throw gone();
      const { account } = draft.fields;
      this.#assertSending(account);
      const finished = await finishMessage({ ...draft.fields, files: draft.files });
      // The same as in `send`.
      this.#assertSending(account);
      const id = saving('message', () =>
        this.#store.addDraft(draft, finished, this.#clock.now(), goAt, isPlanned),
      );
      // Something was saved meanwhile, and it belongs in the message.
      if (id === undefined) continue;
      this.drafts.tell([draftId], account);
      this.#announce([id]);
      this.#senders.get(account)?.wake();
      return id;
    }
  }

  /** What is not sent, or not to everybody, oldest first. */
  list(): OutboxMessage[] {
    return this.#store.list([...unsent, 'unclear', 'needs-attention']);
  }

  /** The same, and what was sent in the last 30 days or came back and was not looked at. */
  view(): OutboxMessage[] {
    return [...this.list(), ...this.#store.sentSince(this.#clock.now() - sentShownFor)];
  }

  /** Undefined when there is no such message. */
  history(id: number): OutboxHistory | undefined {
    return this.#store.history(id);
  }

  /** By a Message-ID with its angle brackets, such as that of a message in Sent. */
  historyOf(messageId: string): OutboxHistory | undefined {
    const id = this.#store.find(messageId);
    return id === undefined ? undefined : this.#store.history(id);
  }

  /** The same for many, by their Message-IDs, without the attempts. */
  sentAs(messageIds: readonly string[]): Map<string, OutboxMessage> {
    return this.#store.sentAs(messageIds);
  }

  /**
   * For undo and for editing: takes the message out of the outbox and makes a draft of it, for
   * those who do not have it yet. Returns the draft's id. Its window counts as open.
   */
  takeBack(id: number): number {
    const account = this.#store.read(id)?.account;
    const draft = saving('message', () => this.#store.takeBack(id, this.#clock.now()));
    if (draft === undefined) throw tooLate();
    this.#announce([id], account);
    this.drafts.tell([draft]);
    return draft;
  }

  /** Those who were refused are asked for again. */
  sendNow(id: number): void {
    this.#change(id, this.#store.sendNow(id, this.#clock.now()), true);
  }

  /** Another time for a message that waits. */
  sendLater(id: number, goAt: number): void {
    this.#change(id, this.#store.sendLater(id, goAt));
  }

  /** For an unclear message: the user wants it sent once more. */
  sendAgain(id: number): void {
    this.#change(id, this.#store.sendAgain(id, this.#clock.now()), true);
  }

  /** For an unclear message: it did arrive. */
  markAsSent(id: number): void {
    this.#change(id, this.#store.markAsSent(id, this.#clock.now()));
  }

  /** Its history stays, and what it said is deleted. */
  giveUp(id: number): void {
    this.#change(id, this.#store.giveUp(id));
  }

  /**
   * Out of the outbox. If nobody has it yet, a copy goes to Trash, as for a draft that is thrown
   * away. A message that some have, or may have, keeps its history.
   */
  delete(id: number): void {
    const { state, acceptedAt } = this.#store.read(id) ?? {};
    if (state === 'unclear' || acceptedAt !== null) this.giveUp(id);
    else this.drafts.discard(this.takeBack(id));
  }

  /** The user has looked at the report that it came back. */
  look(id: number): void {
    if (this.#store.look(id)) this.#announce([id]);
  }

  /** Returns the id of the draft that `edit` makes. */
  act(id: number, action: OutboxAction): number | null {
    if (action === 'edit') return this.takeBack(id);
    if (action === 'send-now') this.sendNow(id);
    if (action === 'send-again') this.sendAgain(id);
    if (action === 'mark-as-sent') this.markAsSent(id);
    if (action === 'delete') this.delete(id);
    if (action === 'look') this.look(id);
    return null;
  }

  /**
   * For quitting: starts nothing new and waits for what is being sent, but not longer than the
   * limit. Resolves with what is still not sent.
   */
  async finishSending(limit: number): Promise<OutboxMessage[]> {
    this.#isPaused = true;
    const ends = Promise.all([...this.#senders.values()].map((sender) => sender.pause()));
    await new Promise<void>((resolve) => {
      const timer = this.#clock.after(limit, resolve);
      ends.then(() => {
        timer.cancel();
        resolve();
      });
    });
    return this.#store.list(unsent);
  }

  /** When the user does not quit after all. */
  resumeSending(): void {
    this.#isPaused = false;
    for (const sender of this.#senders.values()) sender.resume();
  }

  /**
   * The rest is for the engine. An account without a server for sending can only have drafts.
   */
  startAccount(
    account: AccountSettings,
    inFolder: (role: FolderRole, work: FolderWork) => Promise<void>,
  ): void {
    const { id, outgoing } = account;
    // A second one would take what the first is sending for something that was left behind.
    if (this.#senders.has(id)) throw new Error('The account is sending already');
    this.drafts.startAccount(account, (work) => inFolder('drafts', work));
    this.#running.add(id);
    try {
      this.#tellBounced(id);
    } catch {
      // It is still marked as not told.
    }
    if (!outgoing) return;
    const sender = new AccountSender({
      account: { ...account, outgoing },
      store: this.#store,
      clock: this.#clock,
      inSentFolder: (work) => inFolder('sent', work),
      isPaused: this.#isPaused,
      onChanged: (ids) => this.#announce(ids),
      onLate: (ids) => {
        for (const message of this.#read(ids)) this.emit('late', message);
      },
      onUserNeeded: (ids) => {
        for (const message of this.#read(ids)) {
          this.emit(message.state === 'unclear' ? 'needs-answer' : 'needs-attention', message);
        }
      },
      onMissed: (ids) => {
        if (ids.length > 0) this.emit('missed', this.#read(ids));
      },
    });
    this.#senders.set(id, sender);
  }

  async stopAccount(id: string): Promise<void> {
    this.#running.delete(id);
    this.drafts.stopAccount(id);
    const sender = this.#senders.get(id);
    await sender?.stop();
    // Asked twice, the second must not take away one that was started in between.
    if (this.#senders.get(id) === sender) this.#senders.delete(id);
  }

  /** For an account that was stopped. The history of what it sent stays. */
  forgetAccount(id: string): void {
    this.drafts.forgetAccount(id);
  }

  /** What is to be done to messages of the mail folders, because of drafts and messages here. */
  errands(): Errand[] {
    return this.#draftStore.errands();
  }

  errandIsDone(id: number): void {
    this.#draftStore.errandIsDone(id);
  }

  /**
   * Looks whether a message that came in is a report about one of ours. It throws only when
   * something could not be written, so that the same message can be given again.
   */
  async readReport(source: Uint8Array): Promise<void> {
    let report: BounceReport | undefined;
    try {
      report = await readBounceReport(source);
    } catch {
      // A stranger wrote it, and it cannot be read another time either.
    }
    const id = report && this.#store.bounce(report, this.#clock.now());
    if (id === undefined) return;
    this.#announce([id]);
    const account = this.#store.read(id)?.account ?? '';
    if (this.#running.has(account)) this.#tellBounced(account);
  }

  signInAgain(account: string): void {
    this.#senders.get(account)?.signInAgain();
  }

  networkReturned(): void {
    for (const sender of this.#senders.values()) sender.networkReturned();
  }

  close(): void {
    this.#store.close();
  }

  #change(id: number, isDone: boolean, isToGo = false): void {
    if (!isDone) throw tooLate();
    this.#announce([id]);
    const account = this.#store.read(id)?.account ?? '';
    const sender = this.#senders.get(account);
    if (isToGo) sender?.release();
    sender?.wake();
  }

  #assertSending(account: string): void {
    if (this.#senders.has(account)) return;
    throw new CallError('account-not-running', 'The account is not set up for sending.');
  }

  #tellBounced(account: string): void {
    for (const message of this.#read(this.#store.takeBounced(account))) {
      this.emit('bounced', message);
    }
  }

  #read(ids: readonly number[]): OutboxMessage[] {
    return ids.flatMap((id) => this.#store.read(id) ?? []);
  }

  #announce(ids: readonly number[], account = ''): void {
    for (const id of ids) {
      const message = this.#store.read(id) ?? null;
      const change = { account: message?.account ?? account, id, message };
      this.emit('changed', change);
      // It may have been a draft, whose copy can go now.
      this.drafts.wake(change.account);
    }
  }
}

const tooLate = () =>
  new CallError('too-late', 'The message is being sent or was sent, so this is too late.');
