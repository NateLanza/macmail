import { randomBytes } from 'node:crypto';
import type { ImapFlow } from 'imapflow';
import type {
  AccountCheckLine,
  AccountCheckReport,
  AccountCheckStep,
} from '../shared/accountCheck.ts';
import { seconds } from '../shared/accountCheck.ts';
import { CallError } from '../shared/callError.ts';
import {
  type ChangeFailedEvent,
  type FolderRole,
  folderForRole,
  type MailAction,
  type MailFolder,
} from '../shared/mail.ts';
import type { OutboxMessage } from '../shared/outbox.ts';
import type { SignInProblemKind } from '../shared/settings.ts';
import { NotRunError, StepError } from './checkStep.ts';
import type { Clock } from './clock.ts';
import { DraftCheck } from './draftCheck.ts';
import type { MailEngine } from './mailEngine.ts';
import { readAttachments } from './readableMessage.ts';
import { signInToRead, signInToSend } from './signInCheck.ts';
import type { AccountSettings } from './sync/accountSync.ts';
import { watchInbox } from './sync/inboxWatcher.ts';
import {
  isTestCopy,
  newTestSubject,
  readTestHeaders,
  testHeaders,
  testTexts,
} from './testMessage.ts';

/** In milliseconds, on the engine's clock. */
const limits = {
  folders: 3 * 60_000,
  sending: 3 * 60_000,
  arrival: 3 * 60_000,
  push: 30_000,
  /** The app files its own copy after 2 minutes, and looks every 15 seconds. */
  copy: 3 * 60_000,
  change: 60_000,
  /** To see what is left, when the check was stopped. */
  last: 15_000,
};
const lookEvery = 500;
/** A copy that is there sooner than this after sending was filed by the server. */
const ownCopyAfter = 2 * 60_000;

const wantedRoles = ['inbox', 'drafts', 'sent', 'junk', 'trash', 'archive'] as const;

const roleNames: Record<FolderRole, string> = {
  inbox: 'Inbox',
  all: 'All Mail',
  archive: 'Archive',
  drafts: 'Drafts',
  sent: 'Sent',
  junk: 'Junk',
  trash: 'Trash',
  flagged: 'Flagged',
};

/** Those that a report may name. A server could put anything into the others. */
const knownCapabilities = [
  ...[
    'ACL',
    'APPENDLIMIT',
    'BINARY',
    'CHILDREN',
    'COMPRESS=DEFLATE',
    'CONDSTORE',
    'CREATE-SPECIAL-USE',
  ],
  ...['ENABLE', 'ESEARCH', 'ID', 'IDLE', 'IMAP4REV1', 'IMAP4REV2', 'LIST-EXTENDED', 'LIST-STATUS'],
  ...[
    'LITERAL+',
    'LITERAL-',
    'MOVE',
    'NAMESPACE',
    'NOTIFY',
    'OBJECTID',
    'QRESYNC',
    'QUOTA',
    'SASL-IR',
  ],
  ...[
    'SEARCHRES',
    'SORT',
    'SPECIAL-USE',
    'STATUS=SIZE',
    'THREAD=REFERENCES',
    'UIDPLUS',
    'UNSELECT',
  ],
  ...['UTF8=ACCEPT', 'WITHIN', 'X-GM-EXT-1', 'XLIST', 'XOAUTH2', 'AUTH=PLAIN', 'AUTH=LOGIN'],
  ...['AUTH=XOAUTH2', 'AUTH=OAUTHBEARER', 'AUTH=PLAIN-CLIENTTOKEN'],
];

const signInWords: Record<SignInProblemKind, string> = {
  'not-reached': 'The server could not be used.',
  'no-encryption': 'The server offers no encryption of the kind that is set.',
  'wrong-password': 'The server refused the address or the password.',
  'refused-by-version': 'This version of MacMail can only connect to its own demo servers.',
};

/** A copy of the test message on the server. */
interface Copy {
  uid: number;
  flags: ReadonlySet<string>;
  /** False when only the subject shows that it is the test message. */
  isExact: boolean;
  isIdKept: boolean;
}

const isStopped = 'The check was stopped.';

interface Options {
  engine: MailEngine;
  account: AccountSettings;
  clock: Clock;
  /** The app's version. */
  version: string;
  onLine(line: AccountCheckLine): void;
}

/**
 * Tries everything that the app does with an account on one message, which it sends from the account
 * to itself. The app's own functions do the work, and a connection of its own asks the server after
 * each step what came of it. That connection only reads.
 */
export class AccountCheck {
  readonly #options: Options;
  readonly #lines: AccountCheckLine[] = [];
  readonly #stopping = new AbortController();
  readonly #failures: ChangeFailedEvent[] = [];
  #witness: ImapFlow | undefined;
  #folders: MailFolder[] = [];
  /** The next number of each folder before the test message was sent. */
  readonly #before = new Map<string, number>();
  readonly #attached = randomBytes(5_000);
  /** Its id in the outbox. */
  #outboxId: number | undefined;
  #sent: OutboxMessage | undefined;
  /** Its id in the cache. */
  #id: number | undefined;
  #news = 0;
  #draft: DraftCheck | undefined;

  constructor(options: Options) {
    this.#options = options;
  }

  /** What is not done yet is then not done, but the report still says what is left. */
  stop(): void {
    this.#stopping.abort();
  }

  async run(): Promise<AccountCheckReport> {
    const { engine, account, version } = this.#options;
    const heard = (event: ChangeFailedEvent) => {
      if (event.account === account.id) this.#failures.push(event);
    };
    engine.on('change-failed', heard);
    let pushing: ImapFlow | undefined;
    try {
      await this.#step('sign-in-to-read', () => this.#signInToRead());
      await this.#step('sign-in-to-send', () => this.#signInToSend());
      await this.#step('encryption', async () => this.#compareEncryption());
      await this.#step('capabilities', async () => this.#listCapabilities());
      await this.#step('roles', () => this.#findRoles());
      if (this.#witness && !this.#isStopped) pushing = await this.#listen();
      await this.#step('sending', () => this.#send());
      await this.#step('arrival', () => this.#arrive());
      await this.#step('push', () => this.#hearNews(pushing));
      await this.#step('message-id', () => this.#compareId());
      await this.#step('sent-copy', () => this.#findSentCopy());
      await this.#step('draft', () => this.#tryDraft());
      await this.#step('attachment', () => this.#compareAttachment());
      await this.#step('flag', () => this.#turnOnAndOff('\\Flagged', 'flag', 'unflag'));
      await this.#step('read', () => this.#turnOnAndOff('\\Seen', 'read', 'unread'));
      await this.#step('archive', () => this.#move('inbox', { type: 'archive' }, 'archive'));
      await this.#step('move-back', () => this.#moveToInbox('archive'));
      await this.#step('junk', async () => {
        await this.#move('inbox', { type: 'junk' }, 'junk');
        await this.#move('junk', { type: 'not-junk' }, 'inbox');
      });
      await this.#step('trash', () => this.#move('inbox', { type: 'trash' }, 'trash'));
      await this.#step('restore', () => this.#moveToInbox('trash'));
      await this.#step('delete', () => this.#deleteAll());
      const left = await this.#describeRest();
      return { version, kind: account.kind, lines: this.#lines, left };
    } finally {
      engine.off('change-failed', heard);
      pushing?.close();
      this.#witness?.close();
    }
  }

  get #isStopped(): boolean {
    return this.#stopping.signal.aborted;
  }

  async #step(step: AccountCheckStep, work: () => Promise<string | undefined>): Promise<void> {
    const { clock, onLine } = this.#options;
    const startedAt = clock.now();
    let line: AccountCheckLine;
    try {
      if (this.#isStopped) throw new NotRunError(isStopped);
      const detail = (await work()) ?? '';
      line = { step, result: 'passed', detail, milliseconds: clock.now() - startedAt };
    } catch (error) {
      if (error instanceof NotRunError || this.#isStopped) {
        const detail = error instanceof NotRunError ? error.message : isStopped;
        line = { step, result: 'not-run', detail, milliseconds: null };
      } else {
        const detail = describe(error);
        line = { step, result: 'failed', detail, milliseconds: clock.now() - startedAt };
      }
    }
    this.#lines.push(line);
    onLine(line);
  }

  #hasPassed(step: AccountCheckStep): boolean {
    return this.#lines.some((line) => line.step === step && line.result === 'passed');
  }

  // The steps

  async #signInToRead(): Promise<undefined> {
    const result = await signInToRead(this.#options.account, this.#options.clock);
    if (!('client' in result)) throw new StepError(signInWords[result.kind]);
    this.#witness = result.client;
  }

  async #signInToSend(): Promise<undefined> {
    const problem = await signInToSend(this.#options.account, this.#options.clock);
    if (problem) throw new StepError(signInWords[problem.kind]);
  }

  #compareEncryption(): string {
    const { encryption, outgoing } = this.#options.account;
    const names = {
      immediate: 'from the first byte',
      starttls: 'with STARTTLS',
      none: 'not encrypted',
    };
    const words = `Reading: ${names[encryption]}. Sending: ${names[outgoing?.encryption ?? 'none']}.`;
    if (encryption === 'none' || outgoing?.encryption === 'none') throw new StepError(words);
    if (!this.#hasPassed('sign-in-to-read') || !this.#hasPassed('sign-in-to-send')) {
      throw new NotRunError('There is no connection to both servers.');
    }
    return words;
  }

  #listCapabilities(): string {
    const names = [...this.#reader().capabilities.keys()].map((name) => name.toUpperCase());
    const known = names.filter((name) => knownCapabilities.includes(name)).sort();
    const others = names.length - known.length;
    return `${known.join(', ')}. Not known to MacMail: ${others}.`;
  }

  async #findRoles(): Promise<string> {
    const { engine, account } = this.#options;
    this.#reader();
    await this.#within(limits.folders, engine.checkNow(account.id));
    this.#folders = engine.folders(account.id);
    const found = wantedRoles.filter((role) => folderForRole(this.#folders, role));
    const missing = wantedRoles.filter((role) => !found.includes(role));
    const words = `Found: ${listRoles(found)}.`;
    if (missing.length > 0) throw new StepError(`${words} Not found: ${listRoles(missing)}.`);
    return words;
  }

  /** Another connection, which waits on the Inbox as the app does. */
  async #listen(): Promise<ImapFlow | undefined> {
    const result = await signInToRead(this.#options.account, this.#options.clock);
    if (!('client' in result)) return undefined;
    watchInbox(result.client, {
      onNews: () => {
        this.#news += 1;
      },
      onWaited: () => {},
    }).catch(() => {});
    return result.client;
  }

  async #send(): Promise<undefined> {
    const { engine, account } = this.#options;
    const reader = this.#reader();
    if (!this.#hasPassed('sign-in-to-send')) throw new NotRunError('The sign-in did not work.');
    if (!folderForRole(this.#folders, 'inbox')) throw new NotRunError('There is no Inbox.');
    // Every message that is there now has a lower number, and none of them is looked at.
    for (const { path } of this.#places()) {
      const status = await reader.status(path, { uidNext: true });
      const next = status ? status.uidNext : undefined;
      if (!next) throw new StepError('The server did not say what is in its folders.');
      this.#before.set(path, next);
    }
    const own = { name: '', address: account.user };
    const id = await engine.outbox.send({
      account: account.id,
      from: own,
      to: [own],
      cc: [],
      bcc: [],
      subject: newTestSubject(),
      html: null,
      text: testTexts.message,
      inReplyTo: null,
      references: [],
      files: [
        { name: 'test.bin', type: '', content: new Uint8Array(this.#attached), contentId: null },
      ],
    });
    this.#outboxId = id;
    this.#sent = this.#inOutbox();
    const isOver = () => this.#inOutbox()?.acceptedAt != null || this.#isGivenUp();
    const isInTime = await this.#until(limits.sending, isOver);
    this.#sent = this.#inOutbox();
    if (this.#sent?.acceptedAt != null) return undefined;
    // Otherwise it would go out later, when nobody expects it.
    this.#takeBack();
    throw new StepError(
      isInTime ? 'The server did not take the message.' : 'The message was not sent in time.',
    );
  }

  async #arrive(): Promise<string> {
    this.#sentMessage();
    const { clock } = this.#options;
    const inbox = this.#path('inbox');
    let copies: Copy[] = [];
    const isThere = await this.#until(limits.arrival, async () => {
      copies = await this.#look(inbox);
      return copies.length > 0;
    });
    if (!isThere) throw new StepError('It is not in the Inbox after 3 minutes.');
    return `After ${seconds(Math.max(0, clock.now() - (this.#sent?.acceptedAt ?? 0)))}.`;
  }

  async #hearNews(pushing: ImapFlow | undefined): Promise<undefined> {
    if (!this.#hasPassed('arrival')) throw new NotRunError('The message did not arrive.');
    if (!pushing) throw new StepError('A second connection was not possible.');
    if (!pushing.capabilities.has('IDLE')) {
      throw new StepError(
        'The server does not offer it. MacMail finds new mail at the next check.',
      );
    }
    // The first one is not from the server: it is given when the waiting begins.
    if (!(await this.#until(limits.push, () => this.#news > 1))) {
      throw new StepError('The server said nothing. MacMail finds new mail at the next check.');
    }
  }

  async #compareId(): Promise<undefined> {
    if (!this.#hasPassed('arrival')) throw new NotRunError('The message did not arrive.');
    const copies = await this.#look(this.#path('inbox'));
    const copy = copies.find(({ isExact }) => isExact) ?? copies[0];
    if (!copy) throw new StepError('The message is no longer in the Inbox.');
    if (copy.isIdKept) return;
    throw new StepError(
      copy.isExact
        ? 'The server replaced it and kept the old one beside it.'
        : 'The server replaced it and did not keep the old one, so the message is not used any further.',
    );
  }

  async #findSentCopy(): Promise<string> {
    const { acceptedAt } = this.#sentMessage();
    const { clock } = this.#options;
    if (!folderForRole(this.#folders, 'sent')) throw new NotRunError('There is no Sent folder.');
    const sent = this.#path('sent');
    await this.#until(limits.copy, () => this.#inOutbox()?.confirmedAt != null);
    const confirmedAt = this.#inOutbox()?.confirmedAt ?? clock.now();
    const copies = await this.#look(sent);
    if (copies.length === 0) throw new StepError('There is none after 3 minutes.');
    if (copies.length > 1) throw new StepError('There is more than one.');
    const isByServer = confirmedAt - (acceptedAt ?? 0) < ownCopyAfter;
    return isByServer ? 'Filed by the server.' : 'Filed by MacMail, because the server files none.';
  }

  async #tryDraft(): Promise<undefined> {
    const { engine, account } = this.#options;
    this.#reader();
    const draft = new DraftCheck({
      ...{ engine, account, places: this.#places(), drafts: this.#path('drafts') },
      reader: () => this.#reader(),
      until: (limit, isTrue) => this.#until(limit, isTrue),
    });
    this.#draft = draft;
    try {
      await draft.run();
    } finally {
      draft.forget();
      // When this does not work or was stopped, the report says what is left.
      await draft.removeRest().catch(() => {});
    }
  }

  async #compareAttachment(): Promise<undefined> {
    const { engine } = this.#options;
    const inbox = this.#path('inbox');
    const copy = await this.#only(inbox);
    const fetched = await this.#reader().fetchOne(
      String(copy.uid),
      { source: true },
      { uid: true },
    );
    const onServer = fetched ? fetched.source : undefined;
    if (!onServer) throw new StepError('The server did not give the message.');
    for (const source of [onServer, await engine.body(await this.#idIn(inbox))]) {
      const [file] = await readAttachments(source, null);
      if (!file || !this.#attached.equals(file.content)) throw new StepError('It is different.');
    }
  }

  async #turnOnAndOff(flag: string, on: 'flag' | 'read', off: 'unflag' | 'unread') {
    const inbox = this.#path('inbox');
    const isOn = async () => (await this.#only(inbox)).flags.has(flag);
    if (await isOn()) throw new StepError('It was so already when the message arrived.');
    await this.#act(inbox, { type: on }, isOn);
    await this.#act(inbox, { type: off }, async () => !(await isOn()));
    return undefined;
  }

  #moveToInbox(from: 'archive' | 'trash'): Promise<undefined> {
    const done = from === 'archive' ? 'archived' : 'moved to Trash';
    if (!this.#hasPassed(from)) throw new NotRunError(`The message was not ${done}.`);
    return this.#move(from, { type: 'move', to: this.#path('inbox') }, 'inbox');
  }

  async #move(from: FolderRole, action: MailAction, to: FolderRole): Promise<undefined> {
    const source = this.#path(from);
    const target = this.#path(to);
    await this.#only(source);
    // All of Gmail's mail is in All Mail, so there a message does not leave it for the Inbox.
    const staysToo = this.#folders.find(({ path }) => path === source)?.role === 'all';
    await this.#act(source, action, async () => {
      if ((await this.#count(target)) === 0) return false;
      return staysToo || (await this.#count(source)) === 0;
    });
  }

  async #deleteAll(): Promise<undefined> {
    const outboxId = this.#outboxId;
    const { engine, account } = this.#options;
    // A message whose sending ended unclear can be there all the same.
    if (this.#sent?.acceptedAt == null && (await this.#rest()).length === 0) this.#sentMessage();
    const trash = folderForRole(this.#folders, 'trash')?.path;
    if (trash === undefined) throw new StepError('There is no Trash folder to delete it from.');
    let problem = '';
    for (const { path } of this.#places()) {
      if (path === trash) continue;
      try {
        await this.#empty(path, async (id) => {
          engine.act(account.id, path, [id], { type: 'trash' });
        });
      } catch (error) {
        problem ||= `A copy could not be moved to Trash. ${describe(error)}`;
      }
    }
    await this.#empty(trash, (id) => engine.deleteTestCopy(trash, id, outboxId ?? 0));
    if (problem) throw new StepError(problem);
    if ((await this.#rest()).length > 0) throw new StepError('A copy is still there.');
  }

  /** Takes the copies of the test message out of a folder, one after the other. */
  async #empty(path: string, takeOut: (id: number) => Promise<void>): Promise<void> {
    for (let left = await this.#count(path); left > 0; left = await this.#count(path)) {
      const id = await this.#idIn(path);
      await this.#carryOut(
        id,
        async () => (await this.#count(path)) < left,
        () => takeOut(id),
      );
    }
  }

  async #describeRest(): Promise<string> {
    const draft = await this.#describeRestOfDraft();
    if (draft && this.#outboxId === undefined) return draft;
    return [await this.#describeRestOfMessage(), draft].filter(Boolean).join(' ');
  }

  /** Empty when nothing is left. */
  async #describeRestOfDraft(): Promise<string> {
    const { clock } = this.#options;
    const draft = this.#draft;
    if (!draft) return '';
    const words = 'Its subject begins with “MacMail test message”.';
    try {
      // After a stop the app is still deleting it.
      const end = clock.now() + limits.last;
      let rest = await this.#within(limits.last, draft.rest());
      while (rest.length > 0 && clock.now() < end) {
        await new Promise<void>((resolve) => clock.after(lookEvery, resolve));
        rest = await this.#within(limits.last, draft.rest());
      }
      if (rest.length === 0) return '';
      const names = new Set(rest.map(({ role }) => (role ? roleNames[role] : 'another folder')));
      return `The test draft is still on the server, in: ${[...names].join(', ')}. You can delete it there. ${words}`;
    } catch {
      return `The test draft may still be on the server. ${words}`;
    }
  }

  async #describeRestOfMessage(): Promise<string> {
    if (this.#outboxId === undefined) return 'Nothing was sent, so nothing is left on the server.';
    if (this.#isStopped) this.#takeBack();
    try {
      const rest = await this.#within(limits.last, this.#rest());
      if (rest.length === 0) return 'Nothing of the test is left on the server.';
      return `The test message is still on the server, in: ${rest.join(', ')}. You can delete it there. Its subject begins with “MacMail test message”.`;
    } catch {
      return 'The test message may still be on the server. Its subject begins with “MacMail test message”.';
    }
  }

  // The outbox

  #inOutbox(): OutboxMessage | undefined {
    if (this.#outboxId === undefined) return undefined;
    return this.#options.engine.outbox.history(this.#outboxId)?.message;
  }

  #isGivenUp(): boolean {
    return ['needs-attention', 'unclear'].includes(this.#inOutbox()?.state ?? 'unclear');
  }

  #takeBack(): void {
    const { engine } = this.#options;
    const { outbox } = engine;
    const { id, state } = this.#inOutbox() ?? {};
    if (id === undefined || state === 'accepted' || state === 'confirmed') return;
    try {
      if (state === 'unclear') outbox.giveUp(id);
      else engine.deleteTestDraft(outbox.takeBack(id));
    } catch {
      // It is being sent at this moment.
    }
  }

  #sentMessage(): OutboxMessage {
    if (this.#sent?.acceptedAt == null) throw new NotRunError('The message was not sent.');
    return this.#sent;
  }

  // The server

  #reader(): ImapFlow {
    if (!this.#witness) throw new NotRunError('The sign-in did not work.');
    if (!this.#witness.usable) throw new StepError('The connection to the server was lost.');
    return this.#witness;
  }

  #places(): MailFolder[] {
    return this.#folders.filter(({ selectable }) => selectable);
  }

  #path(role: FolderRole): string {
    const folder = folderForRole(this.#folders, role);
    if (!folder) throw new NotRunError(`There is no folder for ${roleNames[role]}.`);
    return folder.path;
  }

  /** The copies of the test message in a folder, as the server has them now. */
  async #look(path: string): Promise<Copy[]> {
    const from = this.#before.get(path);
    if (from === undefined || !this.#sent) return [];
    const reader = this.#reader();
    const { exists } = await reader.mailboxOpen(path, { readOnly: true });
    if (exists === 0) return [];
    const query = { uid: true, flags: true, headers: testHeaders };
    const copies: Copy[] = [];
    for (const { uid, flags, headers } of await reader.fetchAll(`${from}:*`, query, {
      uid: true,
    })) {
      // A range that begins after the last message still gives the last message.
      if (uid < from || !headers || flags?.has('\\Deleted')) continue;
      const found = readTestHeaders(headers);
      if (found.get('subject')?.[0] !== this.#sent.subject) continue;
      copies.push({
        uid,
        flags: flags ?? new Set(),
        isExact: isTestCopy(headers, this.#sent),
        isIdKept: found.get('message-id')?.includes(this.#sent.messageId) === true,
      });
    }
    return copies;
  }

  async #count(path: string): Promise<number> {
    return (await this.#look(path)).filter(({ isExact }) => isExact).length;
  }

  /** The one copy in a folder that something is about to be done with. */
  async #only(path: string): Promise<Copy> {
    this.#sentMessage();
    const copies = await this.#look(path);
    const copy = copies.find(({ isExact }) => isExact);
    if (copy) return copy;
    throw new NotRunError(
      copies.length > 0
        ? 'The Message-ID was replaced.'
        : 'The test message is not in the folder it should be in.',
    );
  }

  /** The folders that still have a copy, by their roles. */
  async #rest(): Promise<string[]> {
    const names: string[] = [];
    for (const { path, role } of this.#places()) {
      if ((await this.#look(path)).length === 0) continue;
      names.push(role ? roleNames[role] : 'another folder');
    }
    return [...new Set(names)];
  }

  // The app

  /**
   * The id that the app has for the copy in a folder. A list shows only the subject, which somebody
   * else can have written too, so the message itself is compared before anything is done with it.
   */
  async #idIn(path: string): Promise<number> {
    const { engine, account } = this.#options;
    const sent = this.#sent;
    const find = async () => {
      if (this.#id !== undefined && engine.message(this.#id)?.folders.includes(path)) return true;
      this.#id = undefined;
      for (const { id, subject } of engine.page(account.id, path, 0, 1_000).messages) {
        if (!sent || subject !== sent.subject) continue;
        // It can leave the folder while it is read.
        const source = await engine.body(id).catch(() => undefined);
        if (!source || !isTestCopy(source, sent)) continue;
        this.#id = id;
        return true;
      }
      return false;
    };
    if (!(await find())) {
      void engine.checkNow(account.id);
      await this.#until(limits.change, find);
    }
    if (this.#id === undefined) throw new StepError('MacMail did not find the message.');
    return this.#id;
  }

  /** As the user would do it. */
  async #act(path: string, action: MailAction, isDone: () => Promise<boolean>): Promise<void> {
    const { engine, account } = this.#options;
    const id = await this.#idIn(path);
    await this.#carryOut(id, isDone, async () => {
      engine.act(account.id, path, [id], action);
    });
  }

  /** Resolves when the server shows that it is done. */
  async #carryOut(
    id: number,
    isDone: () => Promise<boolean>,
    work: () => Promise<void>,
  ): Promise<void> {
    this.#failures.length = 0;
    await work();
    const failure = () => this.#failures.find(({ messages }) => messages.includes(id));
    const isOver = await this.#until(
      limits.change,
      async () => failure() !== undefined || (await isDone()),
    );
    const { reason } = failure() ?? {};
    if (reason !== undefined) throw new StepError(reason);
    if (!isOver) throw new StepError('The server does not show the change after a minute.');
  }

  // Waiting

  /** False when it is still not so at the end of the time. */
  async #until(limit: number, isTrue: () => boolean | Promise<boolean>): Promise<boolean> {
    const { clock } = this.#options;
    const end = clock.now() + limit;
    for (;;) {
      if (this.#isStopped) throw new NotRunError(isStopped);
      if (await isTrue()) return true;
      if (clock.now() >= end) return false;
      await new Promise<void>((resolve) => clock.after(lookEvery, resolve));
    }
  }

  async #within<T>(limit: number, work: Promise<T>): Promise<T> {
    let timer: ReturnType<Clock['after']> | undefined;
    const late = new Promise<never>((_, reject) => {
      const { clock } = this.#options;
      timer = clock.after(limit, () => reject(new StepError('The server did not answer in time.')));
      this.#stopping.signal.addEventListener('abort', () => reject(new NotRunError(isStopped)));
    });
    return Promise.race([work, late]).finally(() => timer?.cancel());
  }
}

/** Nothing of an error that is not ours, because it can hold a name or the server's words. */
function describe(error: unknown): string {
  if (error instanceof StepError || error instanceof NotRunError) return error.message;
  if (error instanceof CallError && error.code === 'missing-folder') {
    return 'There is no folder for it.';
  }
  return 'MacMail could not finish this step.';
}

const listRoles = (roles: readonly FolderRole[]) =>
  roles.length > 0 ? roles.map((role) => roleNames[role]).join(', ') : 'none';
