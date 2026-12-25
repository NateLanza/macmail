import type { OutboxMessage } from '../shared/outbox.ts';
import { namesOf, short, subjectOf } from '../shared/text.ts';

/** In milliseconds. */
export const finishLimits = {
  /** For the windows for writing. They save to a file on this computer. */
  saving: 2_000,
  /**
   * For a message that is being sent when the user quits, or changes between the demo and their own
   * accounts. A large one on a slow line needs that long, and the user can skip it.
   */
  user: 30_000,
  /** The same while the Mac logs out or shuts down, which waits for the app. Nobody is asked. */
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
  saveAll(limitMs: number): Promise<void>;
  /** As the engine's `finishSending`. Rejects when the engine has stopped. */
  finishSending(limitMs: number): Promise<OutboxMessage[]>;
  resumeSending(): Promise<unknown>;
  showFinishing(isFinishing: boolean): void;
  /** Whether to quit although these are not sent yet. */
  ask(waiting: readonly OutboxMessage[]): Promise<boolean>;
}

/**
 * What happens before the app quits. Everything that is not sent is on the disk, so nothing is lost
 * however this ends. It is about what the user knows, and about not breaking off an attempt.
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

  /** False when the user wants to go on. */
  async mayQuit(): Promise<boolean> {
    const waiting = await this.finish();
    if (waiting.length === 0 || this.#isHurried) return true;
    const isYes = await Promise.race([
      this.#steps.ask(waiting),
      this.#hurry.promise.then(() => true),
    ]);
    // When this fails, the engine has stopped, and the next one sends without being told.
    if (!isYes) await this.#steps.resumeSending().catch(() => {});
    return isYes;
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

/** The words of a dialog about messages that are not sent. `when` says when they are. */
export function describeWaiting(
  waiting: readonly OutboxMessage[],
  when: string,
): { message: string; detail: string } {
  const count = waiting.length;
  const lines = waiting
    .slice(0, mostNamed)
    .map(({ recipients, subject }) => `${namesOf(recipients)}: ${short(subjectOf(subject), 80)}`);
  if (count > mostNamed) lines.push(`and ${count - mostNamed} more`);
  const [are, they] = count === 1 ? ['message is', 'It is'] : ['messages are', 'They are'];
  return {
    message: `${count} ${are} not sent yet`,
    detail: `${lines.join('\n')}\n\n${they} sent when ${when}.`,
  };
}
