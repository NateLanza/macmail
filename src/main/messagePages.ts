import { randomUUID } from 'node:crypto';
import type { MessageKind } from '../shared/bridge.ts';

export const messageOrigin = 'app://message';

/**
 * No script, form, frame or download, and nothing from elsewhere. `sandbox` gives the page an
 * origin that is like no other. It also stands on the frame element, but only this one is under
 * the control of the main process.
 */
const policy = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  "base-uri 'none'",
  "form-action 'none'",
  'frame-ancestors app://macmail',
  'sandbox allow-popups',
].join('; ');

/**
 * What stands before each message. A link asks for a new window, which the main process refuses
 * and opens in the browser. A second `base` in the message changes nothing.
 */
const beginning: Record<MessageKind, string> = {
  html: page(`
    html { background: white; color: black }
    html, body { color-scheme: only light !important }
    [data-remote-picture] { outline: 1px dashed #999; outline-offset: -1px }
    img[data-remote-picture] { min-width: 12px; min-height: 12px }`),
  text: page(':root { color-scheme: light dark }'),
};

function page(style: string): string {
  return `<!doctype html><meta charset="utf-8"><base target="_blank"><style>
    body { margin: 16px; font: 14px / 1.5 system-ui, sans-serif; overflow-wrap: anywhere }${style}
    </style>`;
}

/** How many messages can wait for their frames in a window. Several open at once in a conversation. */
const mostWaiting = 20;

/** Messages on their way to the frames of a window, in memory. Each can be loaded once. */
export class MessagePages {
  /** By the id of the window's contents, oldest first. */
  readonly #waiting = new Map<number, { address: string; body: string }[]>();

  /** Returns the address for the frame. */
  show(window: number, kind: MessageKind, html: string): string {
    const address = `${messageOrigin}/${randomUUID()}`;
    const page = { address, body: beginning[kind] + html };
    const before = this.#waiting.get(window) ?? [];
    this.#waiting.set(window, [...before, page].slice(-mostWaiting));
    return address;
  }

  forget(window: number): void {
    this.#waiting.delete(window);
  }

  /** Whether the window shows this and its frame has not loaded it yet. */
  isShownIn(window: number | undefined, address: string): boolean {
    const pages = window === undefined ? undefined : this.#waiting.get(window);
    return pages?.some((page) => page.address === address) === true;
  }

  /** The frame keeps what it has loaded, and nothing else can get it afterwards. */
  answer(address: string): Response {
    for (const [window, pages] of this.#waiting) {
      const page = pages.find((one) => one.address === address);
      if (!page) continue;
      this.#waiting.set(
        window,
        pages.filter((one) => one !== page),
      );
      return new Response(page.body, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy },
      });
    }
    return new Response(null, { status: 404 });
  }
}
