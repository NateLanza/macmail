import { CallError } from '../shared/callError.ts';
import type { AnswerKind, Draft, StartedDraft } from '../shared/drafts.ts';
import type { ChangeList, MessageReference } from './cache/changes.ts';
import { readDraft, startAnswer } from './sending/answer.ts';
import type { Outbox } from './sending/outbox.ts';

interface Options {
  outbox: Outbox;
  changes: ChangeList;
  body(id: number): Promise<Uint8Array>;
}

/** Makes drafts from messages of the mail folders, by the message's id. */
export class DraftStarter {
  readonly #options: Options;

  constructor(options: Options) {
    this.#options = options;
  }

  async answer(kind: AnswerKind, messageId: number): Promise<StartedDraft> {
    const { outbox } = this.#options;
    const given = await this.#read(messageId);
    const { draft, quote } = await startAnswer(kind, given, (headerId) =>
      (outbox.historyOf(headerId)?.message.recipients ?? [])
        .filter((one) => one.kind === 'bcc')
        .map(({ name, address }) => ({ name, address })),
    );
    return { draft: outbox.drafts.add(draft), quote };
  }

  /** For a message in Drafts, whoever has put it there. */
  async open(messageId: number): Promise<Draft> {
    const { outbox, changes } = this.#options;
    const { drafts } = outbox;
    const message = changes.look(messageId);
    if (!message) throw gone();
    const path = changes.roles(message.account).get('drafts');
    // What a draft was made from goes to Trash in the end, so it has to be one.
    if (path === undefined || !message.paths.has(path)) {
      throw new CallError('wrong-arguments', 'The message is not a draft.');
    }
    const given = await this.#read(messageId, path);
    const { draft, mark } = await readDraft(given);
    // From here on nothing waits, so of two calls the second finds what the first has made.
    const known = drafts.find(given.account, given.message, mark);
    return known === undefined ? drafts.add(draft) : drafts.open(known);
  }

  async #read(messageId: number, inFolder?: string) {
    const { outbox, changes, body } = this.#options;
    const seen = changes.look(messageId);
    if (!seen) throw gone();
    const { account, gmailId, headerId, size, date, paths } = seen;
    const [path = ''] = inFolder === undefined ? paths : [inFolder];
    const message: MessageReference = { gmailId, headerId, size, date, path };
    const source = await body(messageId);
    return { account, own: outbox.drafts.addresses(account), message, source };
  }
}

const gone = () => new CallError('message-gone', 'The message is not there any more.');
