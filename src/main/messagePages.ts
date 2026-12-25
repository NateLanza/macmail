import { randomUUID } from 'node:crypto';
import type { MessageKind } from '../shared/bridge.ts';
import { messageBeginning } from '../shared/messageStyle.ts';
import type { PrintedMessage } from '../shared/print.ts';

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
 * For paper. Pictures and tables are kept from growing past its edge, and what is there for the
 * screen alone is left out.
 */
const printStyle = `
  @page { margin: 15mm }
  html, body { color-scheme: only light !important; height: auto !important;
    min-height: 0 !important; margin: 0 !important }
  body { font: 14px / 1.5 system-ui, sans-serif; overflow-wrap: anywhere }
  img { max-width: 100%; break-inside: avoid }
  pre { white-space: pre-wrap !important }`;

/** In a shadow root, so that no style of the message can change or hide it. */
const headStyle = `
  h1 { margin: 0 0 8px; font-size: 18px; line-height: 1.3 }
  p { margin: 2px 0 }
  b { font-weight: 600 }
  h1, p { overflow-wrap: anywhere }
  div { margin-bottom: 14px; padding-bottom: 10px; border-bottom: 1px solid #999 }`;

function printPage({ html, scale, subject, lines }: PrintedMessage): string {
  const people = lines.map(
    ({ label, text }) => `<p><b>${escapeHtml(label)}:</b> <bdi>${escapeHtml(text)}</bdi></p>`,
  );
  // An own style with `!important` is above all that a style sheet says.
  const host =
    'all: initial !important; display: block !important; font: 13px / 1.4 system-ui !important';
  return `<!doctype html><meta charset="utf-8"><title>${escapeHtml(subject)}</title>
    <style>${printStyle}</style><section style="${host}"><template shadowrootmode="open">
    <style>${headStyle}</style><div><h1><bdi>${escapeHtml(subject)}</bdi></h1>${people.join('')}</div>
    </template></section><main style="zoom: ${scale}">${html}</main>`;
}

const escapeHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

/** How many messages can wait for their frames in a window. Several open at once in a conversation. */
const mostWaiting = 20;

interface Waiting {
  address: string;
  body: string;
  /** For the window itself, and not for a frame in it. */
  isPrint: boolean;
}

/** Messages on their way to the frames of a window, in memory. Each can be loaded once. */
export class MessagePages {
  /** By the id of the window's contents, oldest first. */
  readonly #waiting = new Map<number, Waiting[]>();

  /** Returns the address for the frame. */
  show(window: number, kind: MessageKind, html: string): string {
    return this.#add(window, messageBeginning(kind) + html, false);
  }

  /** Returns the address for a window that only prints this. */
  showPrint(window: number, message: PrintedMessage): string {
    return this.#add(window, printPage(message), true);
  }

  #add(window: number, body: string, isPrint: boolean): string {
    const address = `${messageOrigin}/${randomUUID()}`;
    const page = { address, body, isPrint };
    const before = this.#waiting.get(window) ?? [];
    this.#waiting.set(window, [...before, page].slice(-mostWaiting));
    return address;
  }

  forget(window: number): void {
    this.#waiting.delete(window);
  }

  /** Whether the window shows this and its frame has not loaded it yet. */
  isShownIn(window: number | undefined, address: string): boolean {
    return this.#find(window, address)?.isPrint === false;
  }

  /** The same for a window that prints it. */
  isPrintedIn(window: number | undefined, address: string): boolean {
    return this.#find(window, address)?.isPrint === true;
  }

  #find(window: number | undefined, address: string): Waiting | undefined {
    const pages = window === undefined ? undefined : this.#waiting.get(window);
    return pages?.find((page) => page.address === address);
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
