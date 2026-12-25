import type { ImapFlow } from 'imapflow';
import type { MailFolder } from '../shared/mail.ts';
import { StepError } from './checkStep.ts';
import type { MailEngine } from './mailEngine.ts';
import { draftHeaders, draftOf } from './sending/compose.ts';
import type { AccountSettings } from './sync/accountSync.ts';
import { readHeaders } from './sync/sentFolder.ts';
import { newTestSubject, testTexts } from './testMessage.ts';

/** In milliseconds, for the server to show a change. */
const changeLimit = 60_000;

interface Options {
  engine: MailEngine;
  account: AccountSettings;
  /** A connection that only reads. Throws when there is none. */
  reader(): ImapFlow;
  /** All folders that can hold a message. */
  places: readonly MailFolder[];
  drafts: string;
  /** False when it is still not so at the end of the time. Throws when the check was stopped. */
  until(limit: number, isTrue: () => boolean | Promise<boolean>): Promise<boolean>;
}

/** A copy of the test draft on the server. */
interface Copy {
  uid: number;
  hasHeader: boolean;
  /** Undefined when the app would not know it as its own. */
  version: number | undefined;
}

/**
 * The part of the account check that is about drafts. The app finds its copies on the server by a
 * header and the Message-ID. Where a server changes either, each change of a draft would leave
 * another copy there.
 */
export class DraftCheck {
  readonly #options: Options;
  readonly #subject = newTestSubject();
  /** The next number of each folder before the draft was made. */
  readonly #before = new Map<string, number>();
  #id: number | undefined;

  constructor(options: Options) {
    this.#options = options;
  }

  async run(): Promise<undefined> {
    const { engine, reader, places, drafts: path, until } = this.#options;
    const { drafts } = engine.outbox;
    for (const place of places) {
      const status = await reader().status(place.path, { uidNext: true });
      const next = status ? status.uidNext : undefined;
      if (!next) throw new StepError('The server did not say what is in its folders.');
      this.#before.set(place.path, next);
    }
    this.#write(testTexts.draft);

    let copies: Copy[] = [];
    const isThere = async (isRight: () => boolean) =>
      until(changeLimit, async () => {
        copies = await this.#look(path);
        return isRight();
      });
    if (!(await isThere(() => copies.length > 0))) {
      throw new StepError('There is no copy after a minute.');
    }
    if (copies.some(({ hasHeader }) => !hasHeader)) {
      throw new StepError('The server dropped the header that tells the draft.');
    }
    if (copies.some(({ version }) => version === undefined)) {
      throw new StepError('The server replaced the Message-ID or the header of the draft.');
    }
    const [first] = copies;
    this.#write(testTexts.changedDraft);
    const isChanged = () => copies.length === 1 && copies[0]?.version !== first?.version;
    if (!(await isThere(isChanged))) {
      throw new StepError(
        copies.length > 1
          ? 'After a change there is more than one copy.'
          : 'The server does not show the change after a minute.',
      );
    }
    engine.deleteTestDraft(this.#id ?? 0);
    if (!(await until(changeLimit, async () => (await this.rest()).length === 0))) {
      throw new StepError('A copy is still there after it was deleted.');
    }
    // Closed all the time, so no window has ever shown it.
    if (drafts.list().some(({ id }) => id === this.#id)) throw new StepError('It is still here.');
  }

  /** The app deletes the copies that it knows as its own by itself, also after this. */
  forget(): void {
    const { engine } = this.#options;
    if (engine.outbox.drafts.list().some(({ id }) => id === this.#id)) {
      engine.deleteTestDraft(this.#id ?? 0);
    }
  }

  /** Deletes what is left because the server has changed it. */
  async removeRest(): Promise<void> {
    const { engine, account, until } = this.#options;
    // The app is still deleting its own copies, and those need nobody else.
    const isEmpty = async () => (await this.rest()).length === 0;
    if (await until(changeLimit / 12, isEmpty)) return;
    await until(changeLimit, async () => {
      await engine.checkNow(account.id);
      for (const { path } of await this.rest()) {
        for (const { id, subject } of engine.page(account.id, path, 0, 1_000).messages) {
          if (subject === this.#subject) await engine.removeTestDraftCopy(path, id, subject);
        }
      }
      return isEmpty();
    });
  }

  /** The folders that still have a copy. */
  async rest(): Promise<MailFolder[]> {
    const found: MailFolder[] = [];
    for (const place of this.#options.places) {
      if ((await this.#look(place.path)).length > 0) found.push(place);
    }
    return found;
  }

  /** Without waiting between the calls, so that the draft is never seen with a window. */
  #write(text: string): void {
    const { engine, account } = this.#options;
    const { drafts } = engine.outbox;
    const fields = {
      account: account.id,
      from: { name: '', address: account.user },
      ...{ to: [], cc: [], bcc: [] },
      ...{ subject: this.#subject, html: null, text },
      ...{ inReplyTo: null, references: [] },
    };
    this.#id ??= drafts.add({ fields: { ...fields, text: '' } }).id;
    drafts.save(this.#id, fields);
    drafts.close(this.#id);
  }

  /** The copies in a folder, as the server has them now. */
  async #look(path: string): Promise<Copy[]> {
    const from = this.#before.get(path);
    if (from === undefined) return [];
    const reader = this.#options.reader();
    const { exists } = await reader.mailboxOpen(path, { readOnly: true });
    if (exists === 0) return [];
    const query = { uid: true, flags: true, headers: ['subject', ...draftHeaders] };
    const messages = await reader.fetchAll(`${from}:*`, query, { uid: true });
    return messages.flatMap(({ uid, flags, headers: block }) => {
      // A range that begins after the last message still gives the last message.
      if (uid < from || !block || flags?.has('\\Deleted')) return [];
      const headers = readHeaders(block);
      if (headers.get('subject') !== this.#subject) return [];
      const [header = ''] = draftHeaders;
      return { uid, hasHeader: headers.has(header), version: draftOf(headers)?.version };
    });
  }
}
