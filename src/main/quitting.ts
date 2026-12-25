import { isForLater, type OutboxMessage } from '../shared/outbox.ts';
import { namesOf, short, subjectOf } from '../shared/text.ts';

/** In milliseconds. */
export const finishLimits = {
  /** For the windows for writing. They save to a file on this computer. */
  saving: 2_000,
  /** The same once more at the end, when a window that does not make it becomes a question. */
  closing: 5_000,
  /**
   * For a message that is being sent when the user quits, or changes between the demo and their own
   * accounts. A large one on a slow line needs that long, and the user can skip it.
   */
  user: 30_000,
  /** As `user`, while the Mac logs out or shuts down, which waits for the app. Nobody is asked. */
  system: 5_000,
  /** For an answer of the engine that needs no waiting. */
  answer: 1_000,
} as const;

/** What takes less than this is over before anyone could read about it. */
const noticeAfter = 500;

/** The engine can stop in the middle. Then the next one is asked, once. */
const mostTries = 2;

interface Steps {
  /** Has every window for writing save what it holds. */
  saveAll(limitMs: number): Promise<unknown>;
  /** As the engine's `finishSending`. Rejects when the engine has stopped. */
  finishSending(limitMs: number): Promise<OutboxMessage[]>;
  resumeSending(): Promise<unknown>;
  showFinishing(isFinishing: boolean): void;
  /** Whether to quit although these are not sent yet. */
  ask(waiting: readonly OutboxMessage[]): Promise<boolean>;
  /**
   * As `saveAll`, and from then on nothing can be written, and no window for it opens. Resolves with
   * the subjects of the drafts that are not saved.
   */
  holdWindows(limitMs: number): Promise<string[]>;
  /** Whether to quit although the last changes of these would be lost. */
  askUnsaved(subjects: readonly string[]): Promise<boolean>;
  /** Closes the windows that are held. */
  closeWindows(limitMs: number): Promise<void>;
  /** The app stays open, so the windows are as before. */
  letGo(): void;
}

/**
 * What happens before the app quits: the windows for writing save, the engine finishes what is being
 * sent, the user hears what still waits, and the windows save again and close. What is not sent is
 * on the disk, so only changes that a window could not save can be lost, and that is asked.
 */
export class Quitting {
  readonly #steps: Steps;
  /** Resolves when the Mac logs out or shuts down. */
  readonly #hurry = Promise.withResolvers<void>();
  #isHurried = false;
  #finishing: Promise<OutboxMessage[]> | undefined;
  #skip: () => void = () => {};

  constructor(steps: Steps) {
    this.#steps = steps;
  }

  /** The Mac logs out or shuts down, and must not be held up. */
  hurry(): void {
    this.#isHurried = true;
    this.#hurry.resolve();
  }

  /** The user does not want to wait any longer for what is being sent. */
  skip(): void {
    this.#skip();
  }

  /**
   * False when the app stays open. Then everything is as before. After true, no window for writing
   * is left.
   */
  async mayQuit(): Promise<boolean> {
    // Nobody is there to try again when the Mac shuts down.
    const isYes = await this.#decide().catch(() => this.#isHurried);
    if (!isYes) {
      this.#steps.letGo();
      // When this fails, the engine has stopped, and the next one sends without being told.
      await this.#steps.resumeSending().catch(() => {});
    }
    return isYes;
  }

  async #decide(): Promise<boolean> {
    const { ask, holdWindows, askUnsaved, closeWindows } = this.#steps;
    const waiting = await this.finish();
    // For those that go later the user has chosen to wait, and they say so by themselves.
    const isHeldUp = waiting.some((message) => !isForLater(message));
    if (isHeldUp && !(await this.#agrees(() => ask(waiting)))) return false;
    const { saving, closing } = finishLimits;
    const unsaved = await holdWindows(this.#isHurried ? saving : closing);
    if (unsaved.length > 0 && !(await this.#agrees(() => askUnsaved(unsaved)))) return false;
    await closeWindows(finishLimits.answer);
    return true;
  }

  #agrees(ask: () => Promise<boolean>): Promise<boolean> {
    if (this.#isHurried) return Promise.resolve(true);
    return Promise.race([ask(), this.#hurry.promise.then(() => true)]);
  }

  /**
   * Has the engine begin nothing new and waits for what is being sent. Resolves with what is not
   * sent by then, as far as the engine says it.
   */
  finish(): Promise<OutboxMessage[]> {
    this.#finishing ??= this.#finish().finally(() => {
      this.#finishing = undefined;
    });
    return this.#finishing;
  }

  async #finish(): Promise<OutboxMessage[]> {
    const { saveAll, showFinishing } = this.#steps;
    await saveAll(finishLimits.saving).catch(() => {});
    const skipped = new Promise<'skipped'>((resolve) => {
      this.#skip = () => resolve('skipped');
    });
    void this.#hurry.promise.then(() => setTimeout(this.#skip, finishLimits.system));
    const notice = setTimeout(() => showFinishing(true), noticeAfter);
    const end = Date.now() + (this.#isHurried ? finishLimits.system : finishLimits.user);
    try {
      for (let tries = 0; tries < mostTries; tries += 1) {
        const rest = Math.max(0, end - Date.now());
        const left = await Promise.race([this.#finishWithin(rest), skipped]);
        if (left === 'skipped') return (await this.#finishWithin(0)) ?? [];
        if (left) return left;
      }
      return [];
    } finally {
      clearTimeout(notice);
      showFinishing(false);
    }
  }

  /** Undefined when the engine did not say. */
  async #finishWithin(limitMs: number): Promise<OutboxMessage[] | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), limitMs + finishLimits.answer);
    });
    const answer = this.#steps.finishSending(limitMs).catch(() => undefined);
    return Promise.race([answer, late]).finally(() => clearTimeout(timer));
  }
}

const mostNamed = 5;

/**
 * The words of a dialog about messages that are not sent. `when` says when they are. Those that go
 * later, as the user has chosen, are not counted and have one line for all of them.
 */
export function describeWaiting(
  unsent: readonly OutboxMessage[],
  when: string,
): { message: string; detail: string } {
  const waiting = unsent.filter((message) => !isForLater(message));
  const later = unsent.filter(isForLater);
  const count = waiting.length;
  const subjects = later
    .slice(0, mostNamed)
    .map(({ subject }) => `“${short(subjectOf(subject), 40)}”`);
  if (later.length > mostNamed) subjects.push(`and ${later.length - mostNamed} more`);
  const forLater = `For later: ${subjects.join(', ')}`;
  if (count === 0) {
    return {
      message:
        later.length === 1 ? '1 message is for later' : `${later.length} messages are for later`,
      detail: `${forLater}\n\nNothing is sent before ${when}.`,
    };
  }
  const lines = waiting
    .slice(0, mostNamed)
    .map(({ recipients, subject }) => `${namesOf(recipients)}: ${short(subjectOf(subject), 80)}`);
  if (count > mostNamed) lines.push(`and ${count - mostNamed} more`);
  const [are, they] = count === 1 ? ['message is', 'It is'] : ['messages are', 'They are'];
  return {
    message: `${count} ${are} not sent yet`,
    detail: `${lines.join('\n')}\n\n${they} sent when ${when}.${later.length > 0 ? `\n\n${forLater}` : ''}`,
  };
}

/** The words of the dialog about drafts that are not saved. */
export function describeUnsaved(subjects: readonly string[]): { message: string; detail: string } {
  const [first = ''] = subjects;
  if (subjects.length === 1) {
    return {
      message: `“${short(first, 80)}” could not be saved`,
      detail: 'If you quit now, the last changes to this draft are lost.',
    };
  }
  const lines = subjects.slice(0, mostNamed).map((subject) => short(subject, 80));
  if (subjects.length > mostNamed) lines.push(`and ${subjects.length - mostNamed} more`);
  return {
    message: `${subjects.length} drafts could not be saved`,
    detail: `${lines.join('\n')}\n\nIf you quit now, the last changes to these drafts are lost.`,
  };
}
