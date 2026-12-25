import { BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';
import { eventChannels, pages } from '../shared/bridge.ts';
import { CallError } from '../shared/callError.ts';
import type { AnswerKind, Draft, StartedDraft } from '../shared/drafts.ts';
import type { MailEvent } from '../shared/mail.ts';
import type { Settings } from '../shared/settings.ts';
import type {
  Answer,
  Composing,
  WritingCalls,
  WritingCommand,
  WritingEvent,
} from '../shared/writing.ts';
import { accentColor, answerCalls, writingArguments } from './calls.ts';
import type { EngineClient } from './engineClient.ts';
import { bringForward, makeWindow } from './pageWindow.ts';

/** How far a new window stands from the one that it was opened from. */
const step = 24;
/** A page that breaks down again after so short a time is not loaded once more. */
const breaksAgain = 10_000;

interface Writer {
  window: BrowserWindow;
  /** Which draft the window has. No call of the page can name another. */
  draft: number;
  /** Until the text is saved, because the quote is in no draft before. */
  answer: Answer | null;
  /** Until its text is saved, a new message has its signature only in the window. */
  isNew: boolean;
  /** The `mailto:` link that the message was begun with. What it says is in the window only, too. */
  link: string | null;
  /** Whether the page has its draft, so that there can be something to save. */
  isReady: boolean;
  /**
   * What the window was called when its page broke down while it was saving, until the page that
   * comes after it has the draft. What was written last may be lost.
   */
  lostTitle: string | undefined;
  /**
   * While the draft is being sent, thrown away or closed by this window, so it is no surprise that
   * it goes. The window goes at the end when that has worked. Never rejects.
   */
  ending: Promise<void> | undefined;
  /** It is saving, and closes when that has worked. */
  isClosing: boolean;
  /** Everything is saved and the window goes, so it needs its draft no more. */
  isLeavingDraft: boolean;
  /** Somebody asked for the draft while its window was closing. */
  isWantedAgain: boolean;
  /** Those who wait for the page's answers to `save`, in the order in which it was asked. */
  asked: ((isSaved: boolean) => void)[];
  brokeDownAt: number;
  /** The last try to save it has failed. */
  isUnsaved: boolean;
}

/** What a window begins with is in its draft from then on. */
const isSaved = { answer: null, isNew: false, link: null } as const;

interface Options {
  engine: EngineClient;
  settings(): Pick<Settings, 'undoSending' | 'pasting'> & Composing;
}

/**
 * The windows in which mail is written, one for each draft at most. A window knows no draft but its
 * own: which one that is stands here, and what its page asks for is done with that draft.
 */
export class WritingWindows {
  readonly #engine: EngineClient;
  readonly #settings: Options['settings'];
  readonly #writers = new Map<BrowserWindow, Writer>();
  /** While nothing can be written. What wants to open a draft waits for its end. */
  #held: PromiseWithResolvers<void> | undefined;
  /** The drafts that wait for that. */
  readonly #waiting = new Set<number>();

  constructor({ engine, settings }: Options) {
    this.#engine = engine;
    this.#settings = settings;
  }

  /** Shows a draft. The window that it has comes forward. */
  open(draft: number): Promise<void> {
    return this.#show(draft);
  }

  /** What a `mailto:` link says is shown to the user, and nothing more is done with it. */
  async openNew(account: string, link: string | null = null): Promise<void> {
    const { id } = await this.#engine.request('makeDraft', { account });
    await this.#show(id, { isNew: true, link });
  }

  async openAnswer(kind: AnswerKind, message: number): Promise<void> {
    const { draft, quote }: StartedDraft = await this.#engine.request('answer', {
      kind,
      id: message,
    });
    await this.#show(draft.id, quote && kind !== 'again' ? { answer: { kind, quote } } : {});
  }

  /** For a message in the folder for drafts. */
  async openMessage(message: number): Promise<void> {
    await this.open((await this.#engine.request('openDraft', { id: message })).id);
  }

  /** After a crash: the drafts that had a window. */
  async openAgain(): Promise<void> {
    const drafts = await this.#engine.request('drafts', null);
    for (const { id, isOpen } of drafts.toReversed()) if (isOpen) await this.open(id);
  }

  /** Has every open window save what it holds, but does not wait longer than the limit. */
  async saveAll(limitMs: number): Promise<void> {
    await inTime(
      [...this.#writers.values()].map((writer) => this.#save(writer, false)),
      limitMs,
    );
  }

  /**
   * The same before the app quits or shows other accounts, and from then on nothing can be written
   * until `letGo`. Resolves with the subjects of the drafts that are not saved.
   */
  async hold(limitMs: number): Promise<string[]> {
    this.#held ??= Promise.withResolvers();
    const writers = [...this.#writers.values()];
    for (const writer of writers) writer.isUnsaved = true;
    await inTime(
      writers.map(async (writer) => {
        // The engine can have stopped in the middle. The second time asks the next one.
        const isSaved = (await this.#save(writer, true)) || (await this.#save(writer, true));
        writer.isUnsaved = !isSaved;
      }),
      limitMs,
    );
    return this.#unsaved().map(({ window, lostTitle }) => lostTitle ?? window.getTitle());
  }

  /** Closes the windows that are held. A draft that is not saved has its window again next time. */
  async closeAll(limitMs: number): Promise<void> {
    this.#waiting.clear();
    await inTime(
      [...this.#writers.values()].map(async (writer) => {
        if (!writer.isUnsaved) writer.ending ??= this.#closeDraft(writer);
        await writer.ending;
      }),
      limitMs,
    );
    for (const window of this.#writers.keys()) window.destroy();
  }

  /** Nothing is closed, and the user can go on writing. */
  letGo(): void {
    this.#held?.resolve();
    this.#held = undefined;
    for (const window of this.#writers.keys()) this.#tell(window, { type: 'stay' });
  }

  /** What the user has to look after. */
  showUnsaved(): void {
    for (const { window } of this.#unsaved()) bringForward(window);
  }

  /** The drafts that have a window or are about to get one. */
  openDrafts(): number[] {
    const needing = [...this.#writers.values()].filter(({ isLeavingDraft }) => !isLeavingDraft);
    return [...this.#waiting, ...needing.map(({ draft }) => draft)];
  }

  isWriting(window: BrowserWindow | null): boolean {
    return window !== null && this.#writers.has(window);
  }

  async sendCommand(window: BrowserWindow, command: WritingCommand): Promise<void> {
    // A page can ask for files only just after the user did something, and does not see the menu.
    // This counts as that, and does nothing else.
    if (command.name === 'attach' || command.name === 'picture') {
      await window.webContents.executeJavaScript('0', true).catch(() => {});
    }
    this.#tell(window, { type: 'command', command });
  }

  settingsChanged(): void {
    const { pasting, signatures, checksSpelling } = this.#settings();
    for (const window of this.#writers.keys()) {
      this.#tell(window, { type: 'pasting', pasting });
      this.#tell(window, { type: 'composing', signatures, checksSpelling });
    }
  }

  heard(event: MailEvent): void {
    if (event.type === 'draft' && !event.draft) {
      const writer = [...this.#writers.values()].find(({ draft }) => draft === event.id);
      if (writer && !writer.ending) this.#tell(writer.window, { type: 'gone' });
    }
    if (event.type !== 'everything-changed') return;
    if (event.sameIds) {
      void this.#tellAccounts();
      return;
    }
    // What the ids stand for is not there any more, or is something else. That holds for the drafts
    // that wait to be opened too, so nobody tells them that they can.
    this.#held = undefined;
    for (const window of this.#writers.keys()) window.destroy();
  }

  answerCalls(): void {
    const writerOf = (window: BrowserWindow): Writer => {
      const writer = this.#writers.get(window);
      if (!writer) throw new CallError('not-allowed', 'This window has no draft.');
      return writer;
    };
    answerCalls<WritingCalls>(pages.writing, writingArguments, {
      startWriting: async (window) => {
        const writer = writerOf(window);
        const [draft, accounts] = await Promise.all([
          this.#engine.request('readDraft', { id: writer.draft }),
          this.#engine.request('senders', null),
        ]);
        while (this.#held) await this.#held.promise;
        writer.isReady = true;
        writer.lostTitle = undefined;
        const { answer, isNew, link } = writer;
        const { pasting, signatures, checksSpelling } = this.#settings();
        return { draft, answer, accounts, pasting, isNew, link, signatures, checksSpelling };
      },
      saveDraft: async (window, fields) => {
        const writer = writerOf(window);
        await this.#engine.request('saveDraft', { id: writer.draft, fields });
        Object.assign(writer, isSaved);
      },
      addDraftFile: (window, file, key) =>
        this.#engine.request('addDraftFile', { id: writerOf(window).draft, file, key }),
      removeDraftFile: async (window, fileId) => {
        await this.#engine.request('removeDraftFile', { id: writerOf(window).draft, fileId });
      },
      replaceDraft: async (window, fields, files) => {
        const writer = writerOf(window);
        const draft: Draft = await this.#engine.request('addDraft', { fields, files });
        writer.draft = draft.id;
        Object.assign(writer, isSaved);
        return draft.files.map(({ id }) => id);
      },
      sendDraft: async (window) => {
        const writer = writerOf(window);
        const { draft: id } = writer;
        const delay = this.#settings().undoSending * 1_000;
        await this.#end(writer, () =>
          this.#send(id, () => this.#engine.request('sendDraft', { id, delay })),
        );
      },
      sendDraftLater: async (window, at) => {
        const writer = writerOf(window);
        const { draft: id } = writer;
        await this.#end(writer, () =>
          this.#send(id, () => this.#engine.request('sendDraftLater', { id, at })),
        );
      },
      deleteDraft: async (window) => {
        const writer = writerOf(window);
        await this.#end(writer, () => this.#discard(writer.draft));
      },
      suggestPeople: (window, typed) => {
        writerOf(window);
        return this.#engine.request('suggestPeople', { typed });
      },
      forgetPerson: async (window, address) => {
        writerOf(window);
        await this.#engine.request('forgetPerson', { address });
      },
      paste: async ({ webContents }) => webContents.paste(),
      finishSaving: async (window, isSaved) => writerOf(window).asked.shift()?.(isSaved),
      writingAccent: async () => accentColor(),
    });
  }

  async #show(
    draft: number,
    beginning: Partial<Pick<Writer, 'answer' | 'isNew' | 'link'>> = {},
  ): Promise<void> {
    this.#waiting.add(draft);
    while (this.#held) await this.#held.promise;
    this.#waiting.delete(draft);
    const known = [...this.#writers.values()].find(
      (one) => one.draft === draft && !one.window.isDestroyed(),
    );
    if (known) {
      known.isWantedAgain = known.isClosing;
      bringForward(known.window);
      return;
    }
    const behind = BrowserWindow.getFocusedWindow();
    const isOnWriter = this.isWriting(behind);
    const [x = 0, y = 0] = behind?.getPosition() ?? [];
    const window = makeWindow(pages.writing, {
      width: 780,
      height: 640,
      minWidth: 440,
      minHeight: 360,
      title: 'New Message',
      ...(behind && isOnWriter ? { x: x + step, y: y + step } : {}),
    });
    const writer: Writer = {
      window,
      draft,
      ...isSaved,
      ...beginning,
      isReady: false,
      lostTitle: undefined,
      ending: undefined,
      isClosing: false,
      isLeavingDraft: false,
      isWantedAgain: false,
      asked: [],
      brokeDownAt: Number.NEGATIVE_INFINITY,
      isUnsaved: false,
    };
    this.#writers.set(window, writer);
    window.on('close', (event) => {
      event.preventDefault();
      void this.#close(writer);
    });
    window.once('closed', () => {
      this.#writers.delete(window);
      // It was sent or thrown away, or its draft belongs to accounts that are not shown any more.
      this.#answerAll(writer, true);
    });
    window.webContents.on('render-process-gone', () => this.#breakDown(writer));
    window.webContents.on('context-menu', (_, params) => {
      Menu.buildFromTemplate(this.#contextMenu(window, params)).popup({ window });
    });
  }

  /**
   * The draft is on the disk, so a page that broke down can begin anew with it. What it was asked
   * to save may not be in there, so the window stays, and the user sees what is left. That is no
   * endless circle, because a page is asked nothing before it has the draft.
   */
  #breakDown(writer: Writer): void {
    if (writer.window.isDestroyed()) return;
    const wasSaving = writer.asked.length > 0;
    writer.isReady = false;
    if (wasSaving) writer.lostTitle = writer.window.getTitle();
    this.#answerAll(writer, false);
    const isAgain = performance.now() - writer.brokeDownAt < breaksAgain;
    writer.brokeDownAt = performance.now();
    if (isAgain && !wasSaving) writer.window.destroy();
    else writer.window.webContents.reload();
  }

  #answerAll(writer: Writer, isSaved: boolean): void {
    for (const answer of writer.asked.splice(0)) answer(isSaved);
  }

  async #save(writer: Writer, isClosing: boolean): Promise<boolean> {
    if (writer.window.isDestroyed()) return true;
    // Before the page has its draft, nobody can have written anything in it.
    if (!writer.isReady) return writer.lostTitle === undefined;
    const isSaved = await new Promise<boolean>((resolve) => {
      writer.asked.push(resolve);
      this.#tell(writer.window, { type: 'save', isClosing });
    });
    // The user has just pressed Send. Whoever asks can count on it that this is over.
    await writer.ending;
    return isSaved;
  }

  /**
   * The window stays when its text could not be saved, and its page says so. A page that broke down
   * meanwhile shows what was saved before.
   */
  async #close(writer: Writer): Promise<void> {
    if (writer.ending) return;
    writer.isClosing = true;
    if (!(await this.#save(writer, true))) {
      writer.isClosing = false;
      writer.isWantedAgain = false;
      if (!writer.window.isDestroyed()) bringForward(writer.window);
      return;
    }
    if (writer.ending || writer.window.isDestroyed()) return;
    writer.ending = this.#closeDraft(writer);
    await writer.ending;
    destroy(writer);
    if (writer.isWantedAgain) await this.open(writer.draft);
  }

  /**
   * This fails when the engine stops or the disk is full. What was written is saved, and has a
   * window again at the next start of the app. The next engine that starts throws a draft away that
   * nobody has changed.
   */
  async #closeDraft(writer: Writer): Promise<void> {
    writer.isLeavingDraft = true;
    await this.#engine.request('closeDraft', { id: writer.draft }).catch(() => {});
  }

  /** The window goes only after the draft has gone, so whatever fails, the text is there. */
  async #end(writer: Writer, work: () => Promise<void>): Promise<void> {
    if (writer.ending) throw new CallError('too-late', 'This is being done already.');
    const done = work().then(() => destroy(writer));
    writer.ending = done.catch(() => {});
    try {
      await done;
    } catch (error) {
      writer.ending = undefined;
      throw error;
    }
  }

  #unsaved(): Writer[] {
    return [...this.#writers.values()].filter(({ isUnsaved }) => isUnsaved);
  }

  async #tellAccounts(): Promise<void> {
    if (this.#writers.size === 0) return;
    // When this fails, the engine is about to start anew, and this is asked again.
    const accounts = await this.#engine.request('senders', null).catch(() => undefined);
    if (!accounts) return;
    for (const window of this.#writers.keys()) this.#tell(window, { type: 'accounts', accounts });
  }

  async #send(id: number, send: () => Promise<unknown>): Promise<void> {
    try {
      await send();
    } catch (error) {
      if (!(error instanceof CallError) || error.code !== 'engine-stopped') throw error;
      // The answer is lost. A draft that is not there any more is in the outbox, and to say that
      // sending has failed would have the user send it twice.
      const isThere = await this.#engine.request('readDraft', { id }).then(
        () => true,
        (failure) => !(failure instanceof CallError) || failure.code !== 'message-gone',
      );
      if (isThere) throw error;
    }
  }

  async #discard(id: number): Promise<void> {
    try {
      await this.#engine.request('discardDraft', { id });
    } catch (error) {
      if (!(error instanceof CallError) || error.code !== 'message-gone') throw error;
    }
  }

  #tell(window: BrowserWindow, event: WritingEvent): void {
    if (!window.isDestroyed()) window.webContents.send(eventChannels.onWritingEvent, event);
  }

  /** On a Mac the system knows how a word could be spelled. */
  #contextMenu(
    window: BrowserWindow,
    params: Electron.ContextMenuParams,
  ): MenuItemConstructorOptions[] {
    const { isEditable, misspelledWord, dictionarySuggestions, editFlags } = params;
    const separator: MenuItemConstructorOptions = { type: 'separator' };
    const isInText = window.webContents.focusedFrame?.parent != null;
    const suggestions = dictionarySuggestions.map((word) => ({
      label: word,
      click: () => window.webContents.replaceMisspelling(word),
    }));
    const paste = (name: 'paste-plain' | 'paste-formatted', label: string) => ({
      label,
      enabled: editFlags.canPaste,
      click: () => void this.sendCommand(window, { name }),
    });
    return [
      ...(misspelledWord
        ? [
            ...(suggestions.length > 0 ? suggestions : [{ label: 'No Guesses', enabled: false }]),
            separator,
          ]
        : []),
      { role: 'cut', enabled: isEditable && editFlags.canCut },
      { role: 'copy', enabled: editFlags.canCopy },
      { role: 'paste', enabled: isEditable && editFlags.canPaste },
      ...(isEditable && isInText
        ? [
            paste('paste-plain', 'Paste as Plain Text'),
            paste('paste-formatted', 'Paste with Formatting'),
          ]
        : []),
    ];
  }
}

/** Other accounts can have come in the meantime, and then it is gone already. */
function destroy({ window }: Writer): void {
  if (!window.isDestroyed()) window.destroy();
}

function inTime(work: readonly Promise<unknown>[], limitMs: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise((resolve) => {
    timer = setTimeout(resolve, limitMs);
  });
  return Promise.race([Promise.all(work), limit]).finally(() => clearTimeout(timer));
}
