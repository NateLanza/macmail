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

/** The message that each window shows, kept in memory and served to that window's frame alone. */
export class MessagePages {
  /** By the id of the window's contents. */
  readonly #shown = new Map<number, { address: string; body: string }>();

  /** Replaces what the window showed before. Returns the address for its frame. */
  show(window: number, kind: MessageKind, html: string): string {
    const address = `${messageOrigin}/${randomUUID()}`;
    this.#shown.set(window, { address, body: beginning[kind] + html });
    return address;
  }

  forget(window: number): void {
    this.#shown.delete(window);
  }

  isShownIn(window: number | undefined, address: string): boolean {
    return window !== undefined && this.#shown.get(window)?.address === address;
  }

  answer(address: string): Response {
    const page = [...this.#shown.values()].find((one) => one.address === address);
    if (!page) return new Response(null, { status: 404 });
    return new Response(page.body, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy },
    });
  }
}
