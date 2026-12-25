import type { Clock, Timer } from './clock.ts';

interface Waiting {
  at: number;
  run: () => void;
  timer?: NodeJS.Timeout;
}

/**
 * Real time that a whole-app test can move forward, to see in a second what takes the app a quarter
 * of an hour. Only builds with test hooks use it.
 */
export class SkippingClock implements Clock {
  readonly #waiting = new Set<Waiting>();
  #ahead = 0;

  now(): number {
    return Date.now() + this.#ahead;
  }

  after(milliseconds: number, run: () => void): Timer {
    const waiting: Waiting = { at: this.now() + milliseconds, run };
    this.#waiting.add(waiting);
    this.#set(waiting);
    return {
      cancel: () => {
        clearTimeout(waiting.timer);
        this.#waiting.delete(waiting);
      },
    };
  }

  skip(milliseconds: number): void {
    this.#ahead += milliseconds;
    for (const waiting of this.#waiting) this.#set(waiting);
  }

  #set(waiting: Waiting): void {
    clearTimeout(waiting.timer);
    const rest = Math.max(0, waiting.at - this.now());
    waiting.timer = setTimeout(() => {
      this.#waiting.delete(waiting);
      waiting.run();
    }, rest);
  }
}
