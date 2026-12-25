import { create } from 'zustand';
import type { CallFailure } from '../shared/callError.ts';
import type { DraftFields } from '../shared/drafts.ts';
import type { Address } from '../shared/mail.ts';
import { largestFile, mostBytes, sizeWhenSent } from '../shared/messageSize.ts';
import type { OutgoingFile } from '../shared/outbox.ts';
import { defaultPasting, type PastingChoices } from '../shared/pasting.ts';
import { isPictureType } from '../shared/pictures.ts';
import {
  editedSignature,
  noSignatures,
  type Signatures,
  signatureFor,
} from '../shared/signatures.ts';
import type {
  Composing,
  WritingBridge,
  WritingCommandName,
  WritingEvent,
  WritingStart,
} from '../shared/writing.ts';
import { type Format, plainFormat } from './format.ts';
import { readMailLink } from './mailLink.ts';
import { oneAtATime } from './mailWindow.ts';
import { newContentId } from './pictures.ts';
import { ownWords, speaksOfFiles } from './quoting.ts';
import { isUnfinished, readRecipients } from './recipients.ts';
import { passedText } from './sendLater.ts';
import { inside, number } from './words.ts';

export const recipientKinds = ['to', 'cc', 'bcc'] as const;
export type RecipientKind = (typeof recipientKinds)[number];

export const kindNames = { to: 'To', cc: 'Cc', bcc: 'Bcc' } as const;

/** The text of the message, wherever it is edited. */
export interface MessageText {
  /** `signature` is the id of the one that the message begins with, or empty. */
  load(start: WritingStart, signature: string): void;
  setComposing(composing: Composing): void;
  /** The id of the one that is there, `editedSignature`, or an empty text when there is none. */
  signature(): string;
  /** Puts another one there, or none. One that the user has edited stays as text. */
  setSignature(id: string): void;
  /** `used` are the Content-IDs of the pictures in it. */
  read(): { html: string; text: string; used: ReadonlySet<string> };
  run(name: WritingCommandName, value?: string): void;
  focus(): void;
  /** Puts a picture where the cursor is. False when it is none that can be shown. */
  insertPicture(file: OutgoingFile & { contentId: string }): Promise<boolean>;
}

export interface ListedFile {
  /** Names it in this window. */
  key: number;
  name: string;
  size: number;
  /** A picture in the text has one, and is not in the list of attachments. */
  contentId: string | null;
}

interface KeptFile {
  /** What the draft has it under. Undefined until it is saved. */
  id: number | undefined;
  /** Names it to the engine, so that asking again does not put it into the draft twice. */
  uuid: string;
  /** It was handed over, and nobody has said that this failed. So the draft can have it. */
  isHandedOver?: boolean;
  file: OutgoingFile;
  /** Came with a signature. It is saved together with a change of the user, and not before. */
  isOfSignature?: true;
}

export interface Question {
  kind: 'no-subject' | 'no-files' | 'delete';
  answer(isYes: boolean): void;
}

export interface State {
  /** Undefined until the draft is there. */
  accounts: WritingStart['accounts'] | undefined;
  account: string;
  /** The address that it is from. The account can have more than one. */
  from: string;
  recipients: Readonly<Record<RecipientKind, readonly Address[]>>;
  /** What stands in each field and is no label yet. */
  typed: Readonly<Record<RecipientKind, string>>;
  shown: Readonly<Record<'cc' | 'bcc', boolean>>;
  /** Which field takes the keyboard when it is there. */
  first: RecipientKind | undefined;
  subject: string;
  signatures: Signatures;
  /** Which one is in the text, as `MessageText` says it. */
  signature: string;
  checksSpelling: boolean;
  files: readonly ListedFile[];
  format: Format;
  /** Why the draft is not saved. Empty when it is, or is about to be. */
  unsaved: string;
  /** What the user has to know. It stays until it is dismissed, or put right. */
  problem: string;
  /** While the message is being sent. Neither then nor while it is closing can anything be changed. */
  isBusy: boolean;
  isClosing: boolean;
  question: Question | undefined;
  isLinkAsked: boolean;
  isLaterAsked: boolean;
}

export type WritingWindow = ReturnType<typeof createWritingWindow>;

/** How long a change waits until it is saved, in milliseconds. Going on to type does not delay it. */
const savePause = 1_200;
const tryAgainAfter = 3_000;

const noAccount =
  'The account of this draft was removed. Until you choose another one in From, the text is only in this window.';

const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const noStart = 'The draft could not be opened.';
/** The reason follows. */
const staysOpen = 'This window was kept open, because its draft is not saved.';

/** All that a writing window knows and does, apart from drawing it and from editing the text. */
export function createWritingWindow(macmail: WritingBridge) {
  const use = create<State>()(() => ({
    accounts: undefined,
    account: '',
    from: '',
    recipients: { to: [], cc: [], bcc: [] },
    typed: { to: '', cc: '', bcc: '' },
    shown: { cc: false, bcc: false },
    first: undefined,
    subject: '',
    signatures: noSignatures,
    signature: '',
    checksSpelling: true,
    files: [],
    format: plainFormat,
    unsaved: '',
    problem: '',
    isBusy: false,
    isClosing: false,
    question: undefined,
    isLinkAsked: false,
    isLaterAsked: false,
  }));
  const { getState: get, setState: set } = use;

  let text: MessageText | undefined;
  let pasting: PastingChoices = defaultPasting;
  /** What the window does not show, or not as it is. */
  let begun: DraftFields | undefined;
  /** The fields as they were last saved, or as the window began with them. */
  let saved = '';
  /** The signature, the quote or the link that it began with is not in the draft yet. */
  let isOnlyHere = false;
  const files = new Map<number, KeptFile>();
  /** Files that are taken out here and still are in the draft, or can be. */
  const removed = new Set<KeptFile>();
  let nextKey = 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Something else has thrown the draft away. */
  let isGone = false;
  /** How often the main process said that the window does not close after all. */
  let stays = 0;
  /** The questions that were answered with yes are not asked again. */
  const agreed = new Set<Question['kind']>();
  /** The end of the last answer to the main process, and of the last file that is being read. */
  let answered: Promise<void> = Promise.resolve();
  let taken: Promise<void> = Promise.resolve();

  // The draft

  async function start(editor: MessageText): Promise<void> {
    text = editor;
    let given: WritingStart;
    try {
      given = await macmail.startWriting();
    } catch (failure) {
      set({ problem: `${noStart} ${(failure as CallFailure).message}` });
      return;
    }
    const { draft, accounts } = given;
    pasting = given.pasting;
    const link = given.link === null ? undefined : readMailLink(given.link);
    if (link) {
      const { to, cc, bcc, subject, body } = link;
      // As plain text, so nothing in it can become a part of the HTML.
      draft.fields = { ...draft.fields, to, cc, bcc, subject, html: null, text: body };
    }
    begun = draft.fields;
    const { account, to, cc, bcc, subject } = draft.fields;
    for (const { id, ...file } of draft.files) keep({ id, file });
    const { signatures, checksSpelling } = given;
    isOnlyHere = given.isNew || given.answer !== null;
    editor.load(given, isOnlyHere ? usualSignature(draft.fields.from.address, signatures) : '');
    set({
      signatures,
      checksSpelling,
      signature: editor.signature(),
      accounts,
      account,
      from: draft.fields.from.address,
      recipients: { to, cc, bcc },
      shown: { cc: cc.length > 0, bcc: bcc.length > 0 },
      subject,
      // Who it goes to is the first thing to write, except where that is known.
      first: to.length > 0 ? undefined : 'to',
      problem: link?.problem ?? '',
    });
    if (to.length > 0) editor.focus();
    listFiles();
    saved = JSON.stringify(readFields());
  }

  function readFields(): DraftFields {
    if (!begun || !text) throw new Error('There is no draft yet');
    const { account, from, recipients, typed, subject, accounts } = get();
    const own = accounts?.find((one) => one.id === account && isSame(one.address, from));
    // What is only typed is a recipient too, though not one that a message can go to.
    const all = (kind: RecipientKind) => [...recipients[kind], ...readRecipients(typed[kind])];
    const { html, text: plain } = text.read();
    return {
      ...begun,
      account,
      // Another mail program can have begun it from an address that is not known here.
      from: own ? { name: own.name, address: own.address } : begun.from,
      to: all('to'),
      cc: all('cc'),
      bcc: all('bcc'),
      subject,
      html,
      text: plain,
    };
  }

  /** To be called after every change. */
  function changed(): void {
    if (!begun) return;
    if (text && get().signatures.list.length > 0) set({ signature: text.signature() });
    timer ??= setTimeout(() => void save(), savePause);
  }

  const saveOnce = oneAtATime(async () => {
    clearTimeout(timer);
    timer = undefined;
    if (!begun) return;
    try {
      if (isGone) await saveAnew();
      else await saveChanges();
      set(({ problem }) => ({
        unsaved: '',
        problem: problem === noAccount || problem.startsWith(staysOpen) ? '' : problem,
      }));
    } catch (failure) {
      const { code, message } = failure as CallFailure;
      if (code === 'message-gone' && !isGone) {
        draftIsGone();
        return;
      }
      if (code === 'no-such-account') {
        // To try again helps only when the user has chosen another one.
        isGone = true;
        set({ unsaved: 'Its account was removed.', problem: noAccount });
        return;
      }
      set({ unsaved: code === 'engine-stopped' ? 'Mail is not available right now.' : message });
      timer ??= setTimeout(() => void save(), tryAgainAfter);
    }
  });

  /** Resolves with whether everything is on the disk. */
  async function save(): Promise<boolean> {
    await saveOnce();
    // The draft was gone, and is made anew.
    if (isGone) await saveOnce();
    if (isGone && get().unsaved === '') {
      // The new one is gone too. What was written after it was made is only here.
      set({ unsaved: 'Its draft was deleted meanwhile.' });
      timer ??= setTimeout(() => void save(), tryAgainAfter);
    }
    return get().unsaved === '';
  }

  async function saveChanges(): Promise<void> {
    const isWaiting = [...files.values()].some((one) => one.id === undefined && !one.isOfSignature);
    // A window in which nothing was done leaves its draft as it is, so that it can be thrown away.
    if (!isWaiting && removed.size === 0 && JSON.stringify(readFields()) === saved) return;
    do {
      await saveFiles();
      const fields = readFields();
      const now = JSON.stringify(fields);
      // Something was done to it, and then what the message began with is worth keeping too.
      if (now === saved && !isOnlyHere) return;
      await macmail.saveDraft(fields);
      saved = now;
      isOnlyHere = false;
      // A file can have come or gone in the meantime.
    } while (nextFile());
  }

  /** One that the draft has and should not have, or the other way round. */
  function nextFile(): KeptFile | undefined {
    const isInDraft = ({ id }: KeptFile) => id !== undefined;
    const all = [...removed, ...files.values()];
    return [...removed].find(isInDraft) ?? all.find((one) => !isInDraft(one));
  }

  /**
   * Ends when the draft has the files that the window shows, and no others. Files can come and go
   * while this waits, so it looks again after every answer.
   */
  async function saveFiles(): Promise<void> {
    for (let next = nextFile(); next; next = nextFile()) {
      if (next.id === undefined) await addToDraft(next);
      else {
        await macmail.removeDraftFile(next.id);
        removed.delete(next);
      }
    }
  }

  /**
   * One that is taken out while this waits has to go again. When the engine stopped before its
   * answer, nobody knows whether it is there: asked once more, the engine says under which id.
   */
  async function addToDraft(kept: KeptFile): Promise<void> {
    const canBeThere = kept.isHandedOver;
    kept.isHandedOver = true;
    try {
      kept.id = await macmail.addDraftFile(kept.file, kept.uuid);
    } catch (failure) {
      if (!canBeThere && (failure as CallFailure).code !== 'engine-stopped') {
        kept.isHandedOver = false;
        removed.delete(kept);
      }
      throw failure;
    }
  }

  async function saveAnew(): Promise<void> {
    const fields = readFields();
    const kept = [...files.values()];
    const ids = await macmail.replaceDraft(
      fields,
      kept.map(({ file }) => file),
    );
    // What was in the old draft is of no concern any more.
    removed.clear();
    const shown = new Set(files.values());
    for (const [index, one] of kept.entries()) {
      one.id = ids[index];
      if (!shown.has(one)) removed.add(one);
    }
    saved = JSON.stringify(fields);
    isOnlyHere = false;
    isGone = false;
    // What has changed in the meantime belongs in it too.
    await saveChanges();
  }

  function draftIsGone(): void {
    if (isGone) return;
    isGone = true;
    set({
      problem:
        'This draft was sent or deleted somewhere else. The text here is kept, as a new draft.',
    });
  }

  // Recipients and the other fields

  function setTyped(kind: RecipientKind, value: string): void {
    set(({ typed }) => ({ typed: { ...typed, [kind]: value } }));
    changed();
  }

  /** Makes labels of what was typed. */
  function finishTyping(kind: RecipientKind, value = get().typed[kind]): void {
    const more = readRecipients(value);
    if (more.length === 0 && get().typed[kind] === '') return;
    set(({ typed, recipients }) => ({
      typed: { ...typed, [kind]: '' },
      recipients: { ...recipients, [kind]: [...recipients[kind], ...more] },
    }));
    changed();
  }

  /** Somebody who was suggested, in place of what was typed. */
  function addRecipient(kind: RecipientKind, one: Address): void {
    set(({ typed, recipients }) => ({
      typed: { ...typed, [kind]: '' },
      recipients: { ...recipients, [kind]: [...recipients[kind], one] },
    }));
    changed();
  }

  /** Without those who get the message already. None when the mail cannot be asked now. */
  async function suggestPeople(typed: string): Promise<Address[]> {
    const people = await macmail.suggestPeople(typed).catch(() => []);
    const { recipients } = get();
    const chosen = recipientKinds.flatMap((kind) => recipients[kind]);
    return people.filter(({ address }) => !chosen.some((one) => isSame(one.address, address)));
  }

  function removeRecipient(kind: RecipientKind, at: number): void {
    set(({ recipients }) => ({
      recipients: { ...recipients, [kind]: recipients[kind].toSpliced(at, 1) },
    }));
    changed();
  }

  function toggle(kind: 'cc' | 'bcc'): void {
    const { shown, recipients, typed } = get();
    const isFilled = recipients[kind].length > 0 || typed[kind].trim() !== '';
    set({ shown: { ...shown, [kind]: !shown[kind] || isFilled }, first: kind });
  }

  /** Without an address it is the usual one of the account. */
  function setAccount(account: string, address = usualOf(account)): void {
    const before = usualSignature(get().from);
    const after = usualSignature(address ?? '');
    set({ account, from: address ?? '' });
    if (text && before !== after && isUntouched(before)) text.setSignature(after);
    changed();
  }

  /** What the settings say for this address, and for a new message or an answer. */
  const usualSignature = (address: string, signatures = get().signatures) =>
    signatureFor(signatures, address, isAnswer() ? 'answer' : 'new');

  const isAnswer = () => !!begun && (begun.inReplyTo !== null || begun.references.length > 0);

  /** Whether it is one of the settings still. The user can have taken it out as well. */
  function isUntouched(before: string): boolean {
    const now = text?.signature() ?? '';
    return now !== editedSignature && (now !== '' || before === '');
  }

  function setSignature(id: string): void {
    text?.setSignature(id);
    changed();
  }

  function setComposing({ signatures, checksSpelling }: Composing): void {
    text?.setComposing({ signatures, checksSpelling });
    set({ signatures, checksSpelling, signature: text?.signature() ?? '' });
  }

  const usualOf = (account: string) => get().accounts?.find(({ id }) => id === account)?.address;

  function accountsChanged(accounts: WritingStart['accounts']): void {
    const { account, from, accounts: before } = get();
    const isThere = (list: WritingStart['accounts'] = []) =>
      list.some((one) => one.id === account && isSame(one.address, from));
    const wasRemoved = isThere(before) && !isThere(accounts);
    set({ accounts });
    const usual = usualOf(account);
    // When the whole account was removed, saving finds out and says so.
    if (!wasRemoved || usual === undefined) return;
    setAccount(account, usual);
    set({
      problem: `The address ${inside(from)} was removed. This message is from ${inside(usual)} now.`,
    });
  }

  // Files

  function listFiles(): void {
    set({
      files: [...files].map(([key, { file }]) => ({
        key,
        name: file.name,
        size: file.content.byteLength,
        contentId: file.contentId,
      })),
    });
  }

  function keep(kept: Omit<KeptFile, 'uuid'>): void {
    files.set(nextKey++, { ...kept, uuid: crypto.randomUUID() });
  }

  /** It is saved at once, so the original can be deleted. */
  function addFile(file: OutgoingFile): void {
    keep({ id: undefined, file });
    listFiles();
    void save();
  }

  function addSignatureFile(file: OutgoingFile): void {
    keep({ id: undefined, file, isOfSignature: true });
    listFiles();
  }

  function removeFile(key: number): void {
    const kept = files.get(key);
    if (kept && (kept.id !== undefined || kept.isHandedOver)) removed.add(kept);
    files.delete(key);
    listFiles();
    changed();
  }

  async function takeOne(chosen: File, isForText: boolean): Promise<void> {
    const { name, type, size } = chosen;
    if (size > largestFile) {
      set({ problem: `${inside(name)} is far too large to be sent with a message.` });
      return;
    }
    let content: Uint8Array;
    try {
      content = new Uint8Array(await chosen.arrayBuffer());
    } catch {
      set({ problem: `${inside(name)} could not be read.` });
      return;
    }
    const contentId = newContentId();
    const file = { name, type, content };
    const isInText =
      isForText && isPictureType(type) && (await text?.insertPicture({ ...file, contentId }));
    addFile({ ...file, contentId: isInText ? contentId : null });
  }

  /** What was chosen, dropped or pasted, one after the other. For the text, pictures go into it. */
  function take(chosen: readonly File[], isForText: boolean): void {
    if (!begun || isLocked()) return;
    for (const file of chosen) taken = taken.then(() => takeOne(file, isForText));
  }

  /** Pictures that the user has deleted from the text stay for undo until the window closes. */
  function dropUnusedPictures(): void {
    const used = text?.read().used;
    for (const [key, { file }] of files) {
      if (file.contentId !== null && !used?.has(file.contentId)) removeFile(key);
    }
  }

  /** How large the message becomes. */
  function size({ html, text: plain }: Pick<DraftFields, 'html' | 'text'>): number {
    const used = text?.read().used;
    const sent = get().files.filter(({ contentId }) => contentId === null || used?.has(contentId));
    return sizeWhenSent(sent, (html?.length ?? 0) + plain.length);
  }

  // Sending and closing

  const isLocked = () => get().isBusy || get().isClosing;

  function ask(kind: Question['kind']): Promise<boolean> {
    if (agreed.has(kind)) return Promise.resolve(true);
    return new Promise((resolve) => {
      set({
        question: {
          kind,
          answer: (isYes) => {
            set({ question: undefined });
            if (isYes) agreed.add(kind);
            resolve(isYes);
          },
        },
      });
    });
  }

  function whyNot(fields: DraftFields): string {
    const all = [...fields.to, ...fields.cc, ...fields.bcc];
    if (all.length === 0) return 'The message has no recipient yet.';
    const wrong = all.filter(isUnfinished).map(({ address }) => `“${inside(address)}”`);
    if (wrong.length === 1) return `${wrong[0]} is not a mail address.`;
    if (wrong.length > 1) {
      const some = wrong.slice(0, 3).join(', ');
      const more = wrong.length > 3 ? ` and ${number(wrong.length - 3)} more` : '';
      return `${some}${more} are not mail addresses.`;
    }
    if (size(fields) > mostBytes) {
      return 'The message is larger than 25 MB with its attachments. Remove some of them.';
    }
    return '';
  }

  /** At once, or at the time that is given. */
  async function send(at?: number): Promise<void> {
    if (!begun || isLocked() || get().question) return;
    set({ isBusy: true, problem: '' });
    try {
      const problem = await trySending(at);
      if (problem) set({ problem });
    } catch (failure) {
      set({ problem: `The message was not sent. ${(failure as CallFailure).message}` });
    }
    set({ isBusy: false });
  }

  /** Resolves with why it was not sent. The window is closed when it was. */
  async function trySending(at: number | undefined): Promise<string> {
    await taken;
    for (const kind of recipientKinds) finishTyping(kind);
    const fields = readFields();
    const problem = whyNot(fields);
    if (problem) return problem;
    if (!fields.subject.trim() && !(await ask('no-subject'))) return '';
    const hasFiles = get().files.some(({ contentId }) => contentId === null);
    if (!hasFiles && speaksOfFiles(ownWords(fields.text)) && !(await ask('no-files'))) return '';
    dropUnusedPictures();
    // Only what is on the disk is sent, so it has to be all. The quote of an answer that nobody
    // has changed is only in this window until now.
    saved = '';
    if (!(await save())) return `The message was not sent. ${get().unsaved}`;
    if (at === undefined) await macmail.sendDraft();
    // The questions can take longer than the time that was left.
    else if (at <= Date.now()) return passedText;
    else await macmail.sendDraftLater(at);
    return '';
  }

  async function deleteDraft(): Promise<void> {
    if (isLocked() || get().question) return;
    const isYes = await ask('delete');
    agreed.delete('delete');
    if (!isYes) return;
    // What is in Trash then is all of it.
    await save();
    clearTimeout(timer);
    try {
      await macmail.deleteDraft();
    } catch (failure) {
      set({ problem: `The draft was not deleted. ${(failure as CallFailure).message}` });
    }
  }

  /** The main process waits for the answer, also when it is about to close the window. */
  async function saveFor(isClosing: boolean, asOf: number): Promise<void> {
    await taken;
    if (isClosing) {
      set({ isClosing: asOf === stays });
      if (begun) dropUnusedPictures();
    }
    const isSaved = await save();
    if (isClosing && !isSaved) {
      set(({ unsaved }) => ({ problem: `${staysOpen} ${unsaved}`, isClosing: false }));
    }
    await macmail.finishSaving(isSaved);
  }

  function carryOut(name: WritingCommandName, value?: string): void {
    const { question, format } = get();
    if (!begun || isLocked() || question) return;
    switch (name) {
      case 'send':
        void send();
        break;
      case 'send-later':
        set({ isLaterAsked: true });
        break;
      case 'delete-draft':
        void deleteDraft();
        break;
      case 'cc':
      case 'bcc':
        toggle(name);
        break;
      case 'link':
        if (value === undefined) set({ isLinkAsked: true });
        else {
          set({ isLinkAsked: false });
          if (value || format.link) text?.run('link', value);
        }
        break;
      default:
        text?.run(name, value);
    }
  }

  function heard(event: WritingEvent): void {
    if (event.type === 'command') carryOut(event.command.name, event.command.value);
    if (event.type === 'pasting') pasting = event.pasting;
    if (event.type === 'composing' && begun) setComposing(event);
    if (event.type === 'gone') {
      draftIsGone();
      void save();
    }
    if (event.type === 'save') {
      const { isClosing } = event;
      const asOf = stays;
      answered = answered.then(() => saveFor(isClosing, asOf));
    }
    if (event.type === 'stay') {
      stays += 1;
      set({ isClosing: false });
    }
    if (event.type === 'accounts' && begun) accountsChanged(event.accounts);
  }

  return {
    use,
    macmail,
    start,
    changed,
    setTyped,
    finishTyping,
    addRecipient,
    removeRecipient,
    suggestPeople,
    forgetPerson: (address: string) => macmail.forgetPerson(address).catch(() => {}),
    setSubject: (subject: string) => {
      set({ subject });
      changed();
    },
    setAccount,
    setSignature,
    addFile,
    addSignatureFile,
    removeFile,
    take,
    carryOut,
    sendAt: (at: number) => {
      set({ isLaterAsked: false });
      void send(at);
    },
    closeLaterQuestion: () => set({ isLaterAsked: false }),
    focusText: () => text?.focus(),
    closeLinkQuestion: () => set({ isLinkAsked: false }),
    showFormat: (format: Format) => set({ format }),
    say: (problem: string) => set({ problem }),
    pasting: () => pasting,
    listen: () => macmail.onWritingEvent(heard),
  };
}
