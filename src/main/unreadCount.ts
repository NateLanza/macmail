interface Options {
  /** Rejects while mail is not available. */
  count(): Promise<number>;
  isShown(): boolean;
  /** Zero takes the number away. */
  show(count: number): void;
}

/** Keeps the number at the app's icon in the Dock in line with the mail. */
export class UnreadCount {
  readonly #options: Options;
  #isRunning = false;
  #isWantedAgain = false;

  constructor(options: Options) {
    this.#options = options;
  }

  /** To be called when the mail or the settings have changed. */
  refresh(): void {
    if (this.#isRunning) {
      this.#isWantedAgain = true;
      return;
    }
    this.#isRunning = true;
    void this.#refresh().finally(() => {
      this.#isRunning = false;
      if (!this.#isWantedAgain) return;
      this.#isWantedAgain = false;
      this.refresh();
    });
  }

  async #refresh(): Promise<void> {
    const { count, isShown, show } = this.#options;
    try {
      show(isShown() ? await count() : 0);
    } catch {
      // The number stays until mail is available again, which is told as a change.
    }
  }
}
