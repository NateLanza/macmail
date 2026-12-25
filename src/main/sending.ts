import { type BrowserWindow, dialog, Menu, type Notification } from 'electron';
import { z } from 'zod';
import { eventChannels, type OutboxCalls, pages } from '../shared/bridge.ts';
import { CallError } from '../shared/callError.ts';
import {
  type DemoServerMode,
  type OutboxAlert,
  type OutboxEvent,
  type OutboxMessage,
  outboxActions,
} from '../shared/outbox.ts';
import { product } from '../shared/product.ts';
import { type Arguments, answerCalls, timeToSend } from './calls.ts';
import type { EngineClient } from './engineClient.ts';
import { showDemoServers } from './menu.ts';
import { OutboxNotices } from './outboxNotices.ts';
import { whenLoaded } from './pageWindow.ts';
import { describeUnsaved, describeWaiting, Quitting } from './quitting.ts';
import type { WritingWindows } from './writingWindows.ts';

interface Options {
  engine: EngineClient;
  /** Undefined while there is none. */
  mainWindow(): BrowserWindow | undefined;
  /** Brings it forward, and opens it when there is none. */
  openMainWindow(): Promise<BrowserWindow>;
  writing: Pick<WritingWindows, 'open' | 'saveAll' | 'hold' | 'closeAll' | 'letGo' | 'showUnsaved'>;
}

const messageId = z.int().positive();

export const outboxArguments: Arguments<OutboxCalls> = {
  outbox: z.tuple([]),
  sendingHistory: z.tuple([messageId]),
  actOnSending: z.tuple([messageId, z.enum(outboxActions)]),
  sendLater: z.tuple([messageId, timeToSend]),
  skipFinishing: z.tuple([]),
};

/** What the main process does about messages that are sent: it tells, asks, and waits for them. */
export class Sending {
  readonly #options: Options;
  readonly #notices: OutboxNotices;
  readonly #quitting: Quitting;
  #isFinishing = false;
  #demoServers: DemoServerMode | null = null;

  constructor(options: Options) {
    this.#options = options;
    const { engine, writing } = options;
    this.#notices = new OutboxNotices((id) => void this.#show(id));
    this.#quitting = new Quitting({
      saveAll: (limit) => writing.saveAll(limit),
      finishSending: (limit) => engine.request('finishSending', { limit }),
      resumeSending: () => engine.request('resumeSending', null),
      showFinishing: (isFinishing) => this.#showFinishing(isFinishing),
      ask: (waiting) => ask(describeWaiting(waiting, `${product.name} is opened again`), 'Quit'),
      holdWindows: (limit) => writing.hold(limit),
      askUnsaved: (subjects) => ask(describeUnsaved(subjects), 'Quit Anyway'),
      closeWindows: (limit) => writing.closeAll(limit),
      letGo: () => writing.letGo(),
    });
  }

  answerCalls(): void {
    const { engine, writing } = this.#options;
    answerCalls<OutboxCalls>(pages.main, outboxArguments, {
      outbox: async () => ({
        messages: await engine.request('outbox', null),
        isFinishing: this.#isFinishing,
        demoServers: this.#demoServers,
      }),
      sendingHistory: (_, id) => engine.request('sendingHistory', { id }),
      actOnSending: async (_, id, action) => {
        const draft = await engine.request('actOnSending', { id, action });
        if (draft !== null) await writing.open(draft);
      },
      sendLater: async (_, id, at) => {
        try {
          await engine.request('sendLater', { id, at });
          return true;
        } catch (error) {
          if (error instanceof CallError && error.code === 'too-late') return false;
          throw error;
        }
      },
      skipFinishing: async () => this.#quitting.skip(),
    });
  }

  heard(event: OutboxEvent): void {
    if (event.type === 'demo-servers') {
      this.#demoServers = event.mode;
      showDemoServers(Menu.getApplicationMenu(), event.mode);
    }
    this.#options.mainWindow()?.webContents.send(eventChannels.onOutboxEvent, event);
  }

  alert(alert: OutboxAlert, message: OutboxMessage): Notification {
    return this.#notices.show(alert, message);
  }

  missed(messages: readonly OutboxMessage[]): Notification {
    return this.#notices.showMissed(messages);
  }

  /** From now on an id can stand for another message. */
  forgetIds(): void {
    this.#notices.clear();
  }

  chooseDemoServers(mode: DemoServerMode): void {
    this.#options.engine.request('changeDemoServers', { mode }).catch(() => {
      showDemoServers(Menu.getApplicationMenu(), this.#demoServers);
      dialog.showErrorBox(product.name, 'The demo servers could not be changed.');
    });
  }

  /** Resolves with false when the user wants to go on. */
  async mayQuit(): Promise<boolean> {
    const isYes = await this.#quitting.mayQuit();
    if (!isYes) {
      await this.#options.openMainWindow();
      this.#options.writing.showUnsaved();
    }
    return isYes;
  }

  /** The Mac logs out or shuts down. */
  hurry(): void {
    this.#quitting.hurry();
  }

  /** Before the engine makes way for that of the demo, or of the user's own accounts. */
  async finishBeforeChange(isToDemo: boolean): Promise<void> {
    const waiting = await this.#quitting.finish();
    // What the demo has not sent is of no concern to somebody who leaves it.
    if (waiting.length === 0 || !isToDemo) return;
    const words = describeWaiting(waiting, 'you show your own accounts again');
    void dialog.showMessageBox({ type: 'info', ...words });
  }

  #showFinishing(isFinishing: boolean): void {
    if (isFinishing === this.#isFinishing) return;
    this.#isFinishing = isFinishing;
    if (isFinishing) void this.#options.openMainWindow();
    this.heard({ type: 'finishing', isFinishing });
  }

  async #show(id: number): Promise<void> {
    const { webContents } = await this.#options.openMainWindow();
    whenLoaded(webContents, () => this.heard({ type: 'show', id }));
  }
}

async function ask(words: { message: string; detail: string }, yes: string): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: 'question',
    ...words,
    buttons: [yes, `Keep ${product.name} Open`],
    // Only where nothing can be lost is it what most people want.
    defaultId: yes === 'Quit' ? 0 : 1,
    cancelId: 1,
  });
  return response === 0;
}
