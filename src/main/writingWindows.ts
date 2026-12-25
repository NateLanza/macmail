import { BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';
import { eventChannels, pages } from '../shared/bridge.ts';
import { CallError } from '../shared/callError.ts';
import type { AnswerKind, Draft, StartedDraft } from '../shared/drafts.ts';
import type { MailEvent } from '../shared/mail.ts';
import type { PastingChoices } from '../shared/pasting.ts';
import type { Settings } from '../shared/settings.ts';
import type { Answer, WritingCalls, WritingCommand, WritingEvent } from '../shared/writing.ts';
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
  /** Whether the page has its draft, so that there can be something to save. */
  isReady: boolean;
  /** The draft is being sent or thrown away by this window, so it is no surprise that it goes. */
  isEnding: boolean;
  /** It is saving, and closes when that has worked. */
  isClosing: boolean;
  /** Somebody asked for the draft while its window was closing. */
  isWantedAgain: boolean;
  /** Those who wait for the page's answers to `save`, in the order in which it was asked. */
  asked: ((isSaved: boolean) => void)[];
  brokeDownAt: number;
}

interface Options {
  engine: EngineClient;
  settings(): Pick<Settings, 'undoSending' | 'pasting'>;
}

/**
 * The windows in which mail is written, one for each draft at most. A window knows no draft but its
 * own: which one that is stands here, and what its page asks for is done with that draft.
 */
export class WritingWindows {
  readonly #engine: EngineClient;
  readonly #settings: Options['settings'];
  readonly #writers = new Map<BrowserWindow, Writer>();
  /** The app is quitting and goes on with that when the last of these windows is closed. */
  #isQuitting = false;
  readonly #quit: () => void;

  constructor({ engine, settings }: Options, quit: () => void) {
    this.#engine = engine;
    this.#settings = settings;
    this.#quit = quit;
  }

  /** Shows a draft. The window that it has comes forward. */
  open(draft: number): void {
    this.#show(draft, null);
  }

  async openNew(account: string): Promise<void> {
    this.open((await this.#engine.request('makeDraft', { account })).id);
  }

  async openAnswer(kind: AnswerKind, message: number): Promise<void> {
    const { draft, quote }: StartedDraft = await this.#engine.request('answer', {
      kind,
      id: message,
    });
    this.#show(draft.id, quote && kind !== 'again' ? { kind, quote } : null);
  }

  /** For a message in the folder for drafts. */
  async openMessage(message: number): Promise<void> {
    this.open((await this.#engine.request('openDraft', { id: message })).id);
  }

  /** After a crash: the drafts that had a window. */
  async openAgain(): Promise<void> {
    const drafts = await this.#engine.request('drafts', null);
    for (const { id, isOpen } of drafts.toReversed()) if (isOpen) this.open(id);
  }

  /** Has every open window save what it holds, but does not wait longer than the limit. */
  async saveAll(limitMs: number): Promise<void> {
    await inTime(
      [...this.#writers.values()].map((writer) => this.#save(writer, false)),
      limitMs,
    );
  }

  /** The same, and closes those that are saved. */
  async closeAll(limitMs: number): Promise<void> {
    await inTime(
      [...this.#writers.values()].map((writer) => this.#close(writer)),
      limitMs,
    );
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

  pastingChanged(pasting: PastingChoices): void {
    for (const window of this.#writers.keys()) this.#tell(window, { type: 'pasting', pasting });
  }

  heard(event: MailEvent): void {
    if (event.type === 'draft' && !event.draft) {
      const writer = [...this.#writers.values()].find(({ draft }) => draft === event.id);
      if (writer && !writer.isEnding) this.#tell(writer.window, { type: 'gone' });
    }
    // What the ids stand for is not there any more, or is something else.
    if (event.type === 'everything-changed' && !event.sameIds) {
      for (const window of this.#writers.keys()) window.destroy();
    }
  }

  /** To be called when the app is asked to quit, which it cannot do before these are closed. */
  quitting(): void {
    this.#isQuitting = this.#writers.size > 0;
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
          this.#engine.request('accounts', null),
        ]);
        writer.isReady = true;
        return {
          draft,
          answer: writer.answer,
          accounts: accounts.map(({ id, name, address }) => ({ id, name, address })),
          pasting: this.#settings().pasting,
        };
      },
      saveDraft: async (window, fields) => {
        const writer = writerOf(window);
        await this.#engine.request('saveDraft', { id: writer.draft, fields });
        writer.answer = null;
      },
      addDraftFile: (window, file) =>
        this.#engine.request('addDraftFile', { id: writerOf(window).draft, file }),
      removeDraftFile: async (window, fileId) => {
        await this.#engine.request('removeDraftFile', { id: writerOf(window).draft, fileId });
      },
      replaceDraft: async (window, fields, files) => {
        const writer = writerOf(window);
        const draft: Draft = await this.#engine.request('addDraft', { fields, files });
        writer.draft = draft.id;
        writer.answer = null;
        return draft.files.map(({ id }) => id);
      },
      sendDraft: async (window) => {
        const writer = writerOf(window);
        await this.#end(writer, () => this.#send(writer.draft));
      },
      deleteDraft: async (window) => {
        const writer = writerOf(window);
        await this.#end(writer, () => this.#discard(writer.draft));
      },
      paste: async ({ webContents }) => webContents.paste(),
      finishSaving: async (window, isSaved) => writerOf(window).asked.shift()?.(isSaved),
      writingAccent: async () => accentColor(),
    });
  }

  #show(draft: number, answer: Answer | null): void {
    const known = [...this.#writers.values()].find((one) => one.draft === draft);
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
      answer,
      isReady: false,
      isEnding: false,
      isClosing: false,
      isWantedAgain: false,
      asked: [],
      brokeDownAt: Number.NEGATIVE_INFINITY,
    };
    this.#writers.set(window, writer);
    window.on('close', (event) => {
      event.preventDefault();
      void this.#close(writer);
    });
    window.once('closed', () => {
      this.#writers.delete(window);
      this.#answerAll(writer, false);
      if (!this.#isQuitting || this.#writers.size > 0) return;
      this.#isQuitting = false;
      this.#quit();
    });
    window.webContents.on('render-process-gone', () => this.#breakDown(writer));
    window.webContents.on('context-menu', (_, params) => {
      Menu.buildFromTemplate(this.#contextMenu(window, params)).popup({ window });
    });
  }

  /** The draft is on the disk, so a page that broke down can begin anew with it. */
  #breakDown(writer: Writer): void {
    if (writer.window.isDestroyed()) return;
    this.#answerAll(writer, true);
    writer.isReady = false;
    const isAgain = performance.now() - writer.brokeDownAt < breaksAgain;
    writer.brokeDownAt = performance.now();
    if (isAgain) writer.window.destroy();
    else writer.window.webContents.reload();
  }

  #answerAll(writer: Writer, isSaved: boolean): void {
    for (const answer of writer.asked.splice(0)) answer(isSaved);
  }

  #save(writer: Writer, isClosing: boolean): Promise<boolean> {
    // Before the page has its draft, nobody can have written anything.
    if (!writer.isReady) return Promise.resolve(true);
    return new Promise((resolve) => {
      writer.asked.push(resolve);
      this.#tell(writer.window, { type: 'save', isClosing });
    });
  }

  /** The window stays when its text could not be saved, and its page says so. */
  async #close(writer: Writer): Promise<void> {
    if (writer.isEnding) return;
    writer.isClosing = true;
    if (!(await this.#save(writer, true))) {
      writer.isClosing = false;
      this.#isQuitting = false;
      if (!writer.window.isDestroyed()) bringForward(writer.window);
      return;
    }
    if (writer.isEnding || writer.window.isDestroyed()) return;
    writer.isEnding = true;
    // When this fails, the draft is still saved, and gets its window again at the next start.
    await this.#engine.request('closeDraft', { id: writer.draft }).catch(() => {});
    writer.window.destroy();
    if (writer.isWantedAgain) this.open(writer.draft);
  }

  /** The window goes only after the draft has gone, so whatever fails, the text is there. */
  async #end(writer: Writer, work: () => Promise<void>): Promise<void> {
    if (writer.isEnding) throw new CallError('too-late', 'This is being done already.');
    writer.isEnding = true;
    try {
      await work();
    } catch (error) {
      writer.isEnding = false;
      throw error;
    }
    writer.window.destroy();
  }

  async #send(id: number): Promise<void> {
    const delay = this.#settings().undoSending * 1_000;
    try {
      await this.#engine.request('sendDraft', { id, delay });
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

function inTime(work: readonly Promise<unknown>[], limitMs: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise((resolve) => {
    timer = setTimeout(resolve, limitMs);
  });
  return Promise.race([Promise.all(work), limit]).finally(() => clearTimeout(timer));
}
