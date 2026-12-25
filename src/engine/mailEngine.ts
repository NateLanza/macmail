import { EventEmitter } from 'node:events';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { CallError } from '../shared/callError.ts';
import type { AnswerKind, Draft, StartedDraft } from '../shared/drafts.ts';
import type {
  ConversationMessage,
  FilingPlace,
  ListQuery,
  ListRow,
  Mailbox,
  RowIds,
  ServerFindings,
} from '../shared/lists.ts';
import type {
  AccountStatus,
  ChangedEvent,
  ChangeFailedEvent,
  MailAction,
  MailFolder,
  MessageDetails,
  MessagePage,
  MessageSummary,
  NewMail,
  SearchQuery,
  SearchResults,
  StatusEvent,
} from '../shared/mail.ts';
import { hasBounced, type OutboxMessage } from '../shared/outbox.ts';
import { Actions } from './actions.ts';
import { Cache } from './cache/cache.ts';
import { ChangeList } from './cache/changes.ts';
import { countFlagged, placesToFile, readConversation, readList, readRows } from './cache/lists.ts';
import { openCache } from './cache/schema.ts';
import { search } from './cache/search.ts';
import { readDetails, readFolders, readHeaderIds, readIds, readPage } from './cache/views.ts';
import { type Clock, realClock } from './clock.ts';
import { DraftStarter } from './draftStarter.ts';
import { Errands } from './errands.ts';
import { Folders } from './folders.ts';
import { forgetMail } from './forgetMail.ts';
import { Indexer } from './indexer.ts';
import { MessagePictures } from './messagePictures.ts';
import { NewMailTeller } from './newMail.ts';
import { People } from './people.ts';
import { RemotePictures } from './remotePictures.ts';
import { Outbox } from './sending/outbox.ts';
import { ServerSearches } from './serverSearches.ts';
import { type AccountSettings, AccountSync } from './sync/accountSync.ts';
import { isTestCopy, isTestDraft, isTestDraftCopy, isTestSubject } from './testMessage.ts';

export { MissingFolderError } from './actions.ts';
export type { AccountSettings } from './sync/accountSync.ts';

export const checkLimits = { least: 15_000, most: 10 * 60_000 } as const;

interface Options {
  /** The path of `cache.db`. */
  cachePath: string;
  /** The path of `outbox.db`. Next to the cache when left out. */
  outboxPath?: string;
  clock?: Clock;
  /** Milliseconds between two checks for changes. */
  checkEvery?: number;
  /**
   * Milliseconds without a byte from a server that owes an answer, until it counts as gone. They
   * pass in real time, because the mail library counts them. Only tests set it.
   */
  silenceLimit?: number;
  /** For the demo and tests: pictures can come from a server on this computer. */
  allowsPicturesFromHere?: boolean;
}

interface Events {
  changed: [ChangedEvent];
  status: [StatusEvent];
  'change-failed': [ChangeFailedEvent];
  'new-mail': [NewMail];
}

/**
 * Reads, files and sends mail: downloads the accounts that are started, keeps them current,
 * answers queries and carries out what the user does with messages. Sending is in `outbox`, and so
 * are the drafts.
 */
export class MailEngine extends EventEmitter<Events> {
  readonly outbox: Outbox;
  /** Makes, renames and deletes them. `folders()` reads them. */
  readonly folderWork: Folders;
  readonly people: People;
  readonly pictures: MessagePictures;
  /** While it is false, `act` refuses to delete anything forever. */
  allowsDeletingForever = true;
  readonly #database: DatabaseSync;
  readonly #cache: Cache;
  readonly #indexer: Indexer;
  readonly #changes: ChangeList;
  readonly #actions: Actions;
  readonly #searches: ServerSearches;
  readonly #errands: Errands;
  readonly #starter: DraftStarter;
  readonly #newMail: NewMailTeller;
  readonly #clock: Clock;
  #checkEvery: number;
  readonly #silenceLimit: number | undefined;
  readonly #accounts = new Map<string, AccountSync>();
  /** The accounts whose folder for drafts has changed since they were last up to date. */
  readonly #draftsChanged = new Set<string>();

  constructor(options: Options) {
    super();
    const { cachePath, clock = realClock, checkEvery = 30_000, silenceLimit } = options;
    const { outboxPath = join(dirname(cachePath), 'outbox.db') } = options;
    assertInLimits(checkEvery);
    this.outbox = new Outbox(outboxPath, clock);
    try {
      this.#database = openCache(cachePath);
    } catch (error) {
      this.outbox.close();
      throw error;
    }
    this.#indexer = new Indexer(this.#database, (source) => this.outbox.readReport(source));
    this.#cache = new Cache(this.#database, () => this.#indexer.wake());
    this.#changes = new ChangeList(this.#database);
    this.people = new People({
      database: this.#database,
      forgotten: () => this.outbox.correspondents.forgotten(),
      own: () =>
        [...this.#accounts.keys()].flatMap((id) =>
          this.outbox.drafts.addresses(id).map(({ address }) => address),
        ),
    });
    this.#actions = new Actions(this.#changes);
    this.#searches = new ServerSearches(this.#database, this.#cache);
    this.folderWork = new Folders({
      cache: this.#cache,
      changes: this.#changes,
      actions: this.#actions,
      sync: (id) => this.#running(id),
      onChanged: (id, paths) => this.#tellChanged(id, paths),
    });
    this.#clock = clock;
    this.#checkEvery = checkEvery;
    this.#silenceLimit = silenceLimit;
    this.#starter = new DraftStarter({
      outbox: this.outbox,
      changes: this.#changes,
      body: (id) => this.body(id),
    });
    this.#errands = new Errands({
      outbox: this.outbox,
      changes: this.#changes,
      folders: (id) => this.folders(id),
      status: (id) => this.status(id),
      onChanged: (id, paths) => this.#announce(id, paths),
    });
    this.#newMail = new NewMailTeller({
      database: this.#database,
      isAwaited: () => [...this.#accounts.values()].some((account) => account.isCatchingUp),
      tell: (mail) => this.emit('new-mail', mail),
    });
    this.pictures = new MessagePictures({
      pictures: new RemotePictures({
        clock,
        allowsThisComputer: options.allowsPicturesFromHere === true,
      }),
      message: (id) => readDetails(this.#database, id),
      isInJunk: (id, paths) => {
        const junk = this.#changes.roles(this.#cache.accountOf(id) ?? '').get('junk');
        return junk !== undefined && paths.includes(junk);
      },
    });
    this.outbox.on('changed', ({ message }) => {
      this.#errands.run();
      if (!message) return;
      this.#tellSent(message);
      const { account, recipients, savedAt: at } = message;
      const reached = recipients.filter(({ state }) => state === 'accepted');
      this.people.addSent(
        account,
        reached.map(({ name, address }) => ({ name, address, at })),
      );
    });
    this.outbox.drafts.on('changed', () => this.#errands.run());
    this.#indexer.wake();
    this.people.wake();
  }

  /** Milliseconds between two checks for changes, for all accounts. */
  set checkEvery(milliseconds: number) {
    assertInLimits(milliseconds);
    this.#checkEvery = milliseconds;
    for (const account of this.#accounts.values()) account.checkEvery = milliseconds;
  }

  /** Undefined when the account is not running. */
  account(id: string): AccountSettings | undefined {
    return this.#accounts.get(id)?.account;
  }

  /** Returns at once. What happens next arrives as events. */
  startAccount(account: AccountSettings): void {
    if (this.#accounts.has(account.id)) throw new Error('The account is running already');
    const sync = new AccountSync({
      account,
      cache: this.#cache,
      changes: this.#changes,
      clock: this.#clock,
      checkEvery: this.#checkEvery,
      silenceLimit: this.#silenceLimit,
      onChanged: (folders) => this.#tellChanged(account.id, folders),
      onStatus: (status) => {
        this.emit('status', { account: account.id, status });
        this.#newMail.accountChanged();
        if (status.state !== 'up-to-date') return;
        this.#errands.run();
        // What the user did in the app itself is on the server only now.
        if (this.#draftsChanged.delete(account.id)) this.outbox.drafts.lookAgain(account.id);
      },
      onChangeFailed: (event) => this.emit('change-failed', event),
      onArrived: (arrivals) => this.#newMail.arrived(arrivals),
    });
    this.#accounts.set(account.id, sync);
    this.outbox.startAccount(account, (role, work) => sync.inFolder(role, work));
    this.people.addSent(account.id, this.outbox.correspondents.writtenTo(account.id));
    this.#deleteTestDrafts(account.id);
    this.#errands.run();
  }

  /** They are left over when the app stopped in the middle of an account check. */
  #deleteTestDrafts(account: string): void {
    for (const draft of this.outbox.drafts.list()) {
      if (draft.account !== account || !isTestSubject(draft.subject)) continue;
      try {
        this.deleteTestDraft(draft.id);
      } catch {
        // Not made by the check, or tried again at the next start.
      }
    }
  }

  /** Its mail stays in the cache and can still be read. */
  async stopAccount(id: string): Promise<void> {
    await this.outbox.stopAccount(id);
    await this.#accounts.get(id)?.stop();
    this.#accounts.delete(id);
  }

  /** Deletes the mail and the drafts of an account that was stopped, and not what it sent. */
  forgetAccount(id: string): void {
    if (this.#accounts.has(id)) throw new Error('The account is running');
    this.outbox.forgetAccount(id);
    forgetMail(this.#database, id);
    this.people.lookAgain();
  }

  /** Stops all accounts and closes the databases. The engine cannot be used after this. */
  async stop(): Promise<void> {
    const accounts = [...this.#accounts.keys()].map((id) => this.stopAccount(id));
    await Promise.all([...accounts, this.#indexer.stop(), this.people.stop()]);
    this.#database.close();
    this.outbox.close();
  }

  /** Undefined when the account is not running. */
  status(id: string): AccountStatus | undefined {
    return this.#accounts.get(id)?.status;
  }

  /**
   * Checks without waiting for the next time. It also ends the wait of an account that is offline.
   * Resolves when the check has ended, also when the account could not be reached.
   */
  async checkNow(id: string): Promise<void> {
    await this.#accounts.get(id)?.checkNow();
  }

  /** After a refused sign-in nothing is tried until this is called. */
  signInAgain(id: string): void {
    this.#accounts.get(id)?.signInAgain();
    this.outbox.signInAgain(id);
  }

  /** To be called when the network returned or the computer woke up. */
  networkReturned(): void {
    for (const account of this.#accounts.values()) account.reconnect();
    this.outbox.networkReturned();
  }

  folders(account: string): MailFolder[] {
    return readFolders(this.#database, account);
  }

  /** Part of a folder, newest first. `offset` counts from the newest message. */
  page(account: string, folder: string, offset: number, limit: number): MessagePage {
    const page = readPage(this.#database, account, folder, offset, limit);
    return { ...page, messages: this.#withSending(page.messages, () => account) };
  }

  /** All of a folder, in the order of `page`. */
  messageIds(account: string, folder: string): number[] {
    return readIds(this.#database, account, folder);
  }

  /**
   * Looks through the downloaded mail, newest first. Headers are found as soon as they are saved,
   * and the text of a message a moment after it was downloaded.
   */
  search(query: SearchQuery): SearchResults {
    const { total, messages } = search(this.#database, query);
    return { total, messages: this.#withSending(messages, ({ account }) => account) };
  }

  /** The rows of a list, newest first, as the messages that each of them stands for. */
  list(query: ListQuery): RowIds[] {
    return readList(this.#database, query);
  }

  /** What rows of a list show. Those whose messages are all gone are left out. */
  rows(rows: readonly number[][]): ListRow[] {
    return this.#withSending(readRows(this.#database, rows), ({ account }) => account);
  }

  /** The folders to give to `act` for messages of a list. */
  placesToFile(mailbox: Mailbox, ids: readonly number[]): FilingPlace[] {
    return placesToFile(this.#database, mailbox, ids);
  }

  /** The messages of a row, with those of the same conversation that are in Sent, oldest first. */
  conversation(mailbox: Mailbox, ids: readonly number[]): ConversationMessage[] {
    const messages = readConversation(this.#database, mailbox, ids);
    return this.#withSending(messages, ({ account }) => account);
  }

  /** How many messages the mailbox of all flagged ones has. */
  countFlagged(): number {
    return countFlagged(this.#database);
  }

  /**
   * Asks the servers for what `list` does not find for the same search. The answer is for `found`
   * in the next query. The headers of these messages are in the cache then.
   */
  searchServers(query: Mailbox & { text: string }): Promise<ServerFindings> {
    return this.#searches.search(this.#accounts, query);
  }

  stopServerSearch(): void {
    this.#searches.stop();
  }

  /** The unread messages in the Inboxes of all accounts that run. */
  countUnread(): number {
    return [...this.#accounts.keys()]
      .flatMap((id) => this.folders(id).filter(({ role }) => role === 'inbox'))
      .reduce((sum, { unread }) => sum + unread, 0);
  }

  /** Undefined when the message is no longer in the cache. */
  message(id: number): MessageDetails | undefined {
    const details = readDetails(this.#database, id);
    return details && this.#withSending([details], () => this.#cache.accountOf(id))[0];
  }

  /** The message as the server has it. It is downloaded first if it is not in the cache. */
  async body(id: number): Promise<Uint8Array> {
    const body = this.#cache.body(id);
    if (body) return body;
    const account = this.#cache.accountOf(id);
    if (!account) throw new CallError('message-gone', 'The message is not there any more.');
    return this.#running(account).body(id);
  }

  #running(account: string): AccountSync {
    const sync = this.#accounts.get(account);
    if (!sync) throw new CallError('account-not-running', 'The account is not running.');
    return sync;
  }

  /**
   * Does something with messages of the folder the user is looking at. It shows at once, survives a
   * restart and reaches the server as soon as there is a connection. Returns an id for `undo`.
   * Throws a `MissingFolderError` when the account has no folder for it.
   */
  act(account: string, folder: string, ids: readonly number[], action: MailAction): string {
    if (action.type === 'delete-forever' && !this.allowsDeletingForever) {
      throw new CallError(
        'deleting-forever-off',
        'Deleting forever is turned off. You can turn it on in Settings, under Reading.',
      );
    }
    return this.#act(account, folder, ids, action);
  }

  /**
   * Deletes one copy of a test message of the account check from Trash forever, also while that is
   * not allowed for other messages. The outbox says which test message was sent, and the copy is
   * compared with it, so there is no way to name another message.
   */
  async deleteTestCopy(folder: string, id: number, outboxId: number): Promise<void> {
    const sent = this.outbox.history(outboxId)?.message;
    if (
      !sent ||
      !isTestSubject(sent.subject) ||
      this.#cache.accountOf(id) !== sent.account ||
      !isTestCopy(await this.body(id), sent)
    ) {
      throw notATest();
    }
    this.#act(sent.account, folder, [id], { type: 'delete-forever' });
  }

  /** Deletes a draft that the account check has made, with its copies, and no other. */
  deleteTestDraft(id: number): void {
    const { drafts } = this.outbox;
    const draft = drafts.read(id);
    if (!draft || !isTestDraft(draft.fields)) throw notATest();
    drafts.deleteForever(id);
  }

  /**
   * Moves a copy of the test draft to Trash, or deletes it from there forever. For a copy that a
   * server has changed, so that the app does not know it as its own.
   */
  async removeTestDraftCopy(folder: string, id: number, subject: string): Promise<void> {
    const account = this.#cache.accountOf(id);
    if (account === undefined || !isTestDraftCopy(await this.body(id), subject)) throw notATest();
    const isInTrash = this.#changes.roles(account).get('trash') === folder;
    this.#act(account, folder, [id], { type: isInTrash ? 'delete-forever' : 'trash' });
  }

  #act(account: string, folder: string, ids: readonly number[], action: MailAction): string {
    const { id, paths } = this.#actions.act(account, this.folders(account), folder, ids, action);
    this.#announce(account, paths);
    return id;
  }

  /**
   * Takes back what an action changed, also when the server has made the change already. Returns
   * false when it cannot be undone: a deletion forever, something undone before, or an action from
   * before the engine started or long ago.
   */
  undo(id: string): boolean {
    const undone = this.#actions.undo(id);
    if (undone) this.#announce(undone.account, undone.paths);
    return undone !== undefined;
  }

  /**
   * Starts a message from another one. If it is not downloaded yet, that needs a connection. The
   * draft counts as shown in a window, like each that the drafts themselves make.
   */
  answer(kind: AnswerKind, id: number): Promise<StartedDraft> {
    return this.#starter.answer(kind, id);
  }

  /** The draft that a message in Drafts is the copy of, or a new one made from it. */
  openDraft(id: number): Promise<Draft> {
    return this.#starter.open(id);
  }

  /** Needs a connection. Resolves with the folder's path when it can be used. */
  async createFolder(account: string, path: string): Promise<string> {
    return this.folderWork.create(account, path);
  }

  /** Says of those that this app has sent from their account what became of them. */
  #withSending<M extends MessageSummary>(
    messages: M[],
    accountOf: (message: M) => string | undefined,
  ): M[] {
    const headerIds = readHeaderIds(
      this.#database,
      messages.map(({ id }) => id),
    );
    const sent = this.outbox.sentAs([...headerIds.values()]);
    if (sent.size === 0) return messages;
    return messages.map((message) => {
      const sending = sent.get(headerIds.get(message.id) ?? '');
      return sending?.account === accountOf(message) ? { ...message, sending } : message;
    });
  }

  /** The rows of its copies in Sent say something else now. */
  #tellSent(message: OutboxMessage): void {
    const { account, state } = message;
    if (state !== 'confirmed' && !hasBounced(message)) return;
    const roles = this.#changes.roles(account);
    const folders = (['sent', 'all'] as const).flatMap((role) => roles.get(role) ?? []);
    if (folders.length > 0) this.emit('changed', { account, folders });
  }

  #announce(account: string, folders: string[]): void {
    if (folders.length > 0) this.#tellChanged(account, folders);
    this.#accounts.get(account)?.carryOutChanges();
  }

  #tellChanged(account: string, folders: string[]): void {
    this.people.wake();
    this.emit('changed', { account, folders });
    const path = this.#changes.roles(account).get('drafts');
    if (path === undefined || !folders.includes(path)) return;
    this.#draftsChanged.add(account);
    this.outbox.drafts.lookAgain(account);
  }
}

const notATest = () => new CallError('not-allowed', 'This is not from the account check.');

function assertInLimits(checkEvery: number): void {
  if (!(checkEvery >= checkLimits.least && checkEvery <= checkLimits.most)) {
    throw new RangeError('Mail can be checked every 15 seconds to every 10 minutes');
  }
}
