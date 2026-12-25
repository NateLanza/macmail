/** So many links wait at most until the app can open them. */
const mostWaiting = 10;

const isMailLink = (text: string) => /^mailto:/i.test(text);

/** The system starts a program with the link as an argument, except on a Mac. */
export const mailLinkIn = (argv: readonly string[]): string | undefined => argv.find(isMailLink);

/**
 * The `mailto:` links that come from outside this app. One can come before the app is ready, and
 * waits then. Each opens a window for writing, and nothing else is done with it here.
 */
export class MailLinks {
  readonly #open: (link: string) => void;
  /** Undefined from the moment when the app is ready. */
  #waiting: string[] | undefined = [];

  constructor(open: (link: string) => void) {
    this.#open = open;
  }

  take(link: string | undefined): void {
    if (link === undefined || !isMailLink(link)) return;
    if (!this.#waiting) this.#open(link);
    else if (this.#waiting.length < mostWaiting) this.#waiting.push(link);
  }

  begin(): void {
    const waiting = this.#waiting ?? [];
    this.#waiting = undefined;
    for (const link of waiting) this.#open(link);
  }
}
