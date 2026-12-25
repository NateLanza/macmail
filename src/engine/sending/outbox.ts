import { EventEmitter } from 'node:events';
import { CallError } from '../../shared/callError.ts';
import type {
  OutboxChange,
  OutboxHistory,
  OutboxMessage,
  OutboxState,
  OutgoingMessage,
} from '../../shared/outbox.ts';
import type { Clock } from '../clock.ts';
import type { AccountSettings, SentWork } from '../sync/accountSync.ts';
import { finishMessage } from './compose.ts';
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
}

const unsent: readonly OutboxState[] = ['waiting', 'sending', 'retrying'];

/** The messages to send, and what the user can do with them. */
export class Outbox extends EventEmitter<Events> {
  readonly #store: OutboxStore;
  readonly #clock: Clock;
  readonly #senders = new Map<string, AccountSender>();
  #isPaused = false;

  constructor(path: string, clock: Clock) {
    super();
    this.#clock = clock;
    this.#store = new OutboxStore(openOutbox(path, clock.now()));
    this.#store.recover(clock.now());
  }

  /**
   * Resolves with the message's id once the message is on the disk. From then on it is sent,
   * whatever happens to the app, but not before `goAt`. If it rejects, nothing of it is saved.
   */
  async send(message: OutgoingMessage, goAt = this.#clock.now()): Promise<number> {
    if (!this.#senders.has(message.account)) {
      throw new CallError('account-not-running', 'The account is not set up for sending.');
    }
    const finished = await finishMessage(message);
    let id: number;
    try {
      id = this.#store.add(message, finished, this.#clock.now(), goAt);
    } catch {
      throw new CallError('not-saved', 'The message could not be saved on this Mac.');
    }
    this.#announce([id]);
    this.#senders.get(message.account)?.wake();
    return id;
  }

  /** What is not sent, or not to everybody, oldest first. */
  list(): OutboxMessage[] {
    return this.#store.list([...unsent, 'unclear', 'needs-attention']);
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

  /**
   * For undo and for editing: takes the message out of the outbox and gives back what was handed
   * in, without the recipients who have it already. Only the caller has it then.
   */
  takeBack(id: number): OutgoingMessage {
    const message = this.#store.takeBack(id);
    if (!message) throw tooLate();
    this.#announce([id], message.account);
    return message;
  }

  /** Those who were refused are asked for again. */
  sendNow(id: number): void {
    this.#change(id, this.#store.sendNow(id, this.#clock.now()), true);
  }

  /** For an unclear message: it did not arrive. */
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

  /** The rest is for the engine. An account without a server for sending is left out. */
  startAccount(account: AccountSettings, inSentFolder: (work: SentWork) => Promise<void>): void {
    const { outgoing } = account;
    if (!outgoing) return;
    const sender = new AccountSender({
      account: { ...account, outgoing },
      store: this.#store,
      clock: this.#clock,
      inSentFolder,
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
    });
    this.#senders.set(account.id, sender);
  }

  async stopAccount(id: string): Promise<void> {
    await this.#senders.get(id)?.stop();
    this.#senders.delete(id);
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

  #read(ids: readonly number[]): OutboxMessage[] {
    return ids.flatMap((id) => this.#store.read(id) ?? []);
  }

  #announce(ids: readonly number[], account = ''): void {
    for (const id of ids) {
      const message = this.#store.read(id) ?? null;
      this.emit('changed', { account: message?.account ?? account, id, message });
    }
  }
}

const tooLate = () =>
  new CallError('too-late', 'The message is being sent or was sent, so this is too late.');
