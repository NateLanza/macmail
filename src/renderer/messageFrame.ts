import type { Bridge, MessageKind } from '../shared/bridge.ts';
import type { ReadableMessage } from '../shared/mail.ts';
import { cleanHtml } from './cleanHtml.ts';
import { textToHtml } from './plainText.ts';

export interface CleanedMessage {
  kind: MessageKind;
  html: string;
  /** How many pictures, style sheets and fonts of other computers were taken out. */
  remotePictures: number;
  /** Where those that can be loaded are, each once. */
  addresses: string[];
}

/**
 * `loaded` has the pictures of other computers that the user allows, by their addresses. `isDark`
 * is for HTML on the screen. A plain text follows the system by itself.
 */
export function cleanMessage(
  { html, text, pictures }: ReadableMessage,
  loaded: ReadonlyMap<string, string>,
  isDark = false,
): CleanedMessage {
  const all = new Map([...loaded, ...pictures.map(({ cid, address }) => [cid, address] as const)]);
  if (html !== null) {
    try {
      return { ...cleanHtml(html, all, undefined, isDark), kind: isDark ? 'dark' : 'html' };
    } catch {
      // HTML can be made so that nobody gets to its end. One message must not take the window along.
    }
  }
  return { ...cleanHtml(textToHtml(text), all), kind: 'text' };
}

/**
 * The main process keeps the newest 20 messages for their frames. When the system turns dark or
 * light, all open messages of a conversation are framed again at once, which can be more.
 */
const mostOnTheWay = 10;
/** For a frame that never says that it has loaded, in milliseconds. */
const longestWay = 1_000;
let onTheWay = 0;
/** Those who wait for a turn, in the order in which they came. */
const waiting = new Set<() => void>();

/** Resolves when it is this message's turn, or when nobody wants it any more. */
async function takeTurn(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  if (onTheWay < mostOnTheWay) {
    onTheWay += 1;
    return true;
  }
  return new Promise((resolve) => {
    const take = () => resolve(true);
    waiting.add(take);
    signal.addEventListener('abort', () => {
      if (waiting.delete(take)) resolve(false);
    });
  });
}

/** The next one in the line gets the turn. */
function endTurn(): void {
  const [next] = waiting;
  if (!next) {
    onTheWay -= 1;
    return;
  }
  waiting.delete(next);
  next();
}

/**
 * Turns a cleaned message into an element for the page, which fills the element it is put into. A
 * message is loaded once: its element stays empty when it is taken out of the page and put in
 * again. Undefined when the signal says that nobody wants it any more.
 */
export async function frameMessage(
  { showMessage }: Pick<Bridge, 'showMessage'>,
  { kind, html }: CleanedMessage,
  signal: AbortSignal,
): Promise<HTMLIFrameElement | undefined> {
  if (!(await takeTurn(signal))) return undefined;
  const isOver = Promise.withResolvers<void>();
  void isOver.promise.then(endTurn);
  signal.addEventListener('abort', () => isOver.resolve());
  if (signal.aborted) isOver.resolve();
  try {
    const element = document.createElement('iframe');
    // The policy that comes with the page says the same.
    element.setAttribute('sandbox', 'allow-popups');
    element.title = 'Message';
    element.className = 'message-frame';
    element.src = await showMessage(kind, html);
    element.addEventListener('load', () => isOver.resolve());
    setTimeout(isOver.resolve, longestWay);
    return signal.aborted ? undefined : element;
  } catch (failure) {
    isOver.resolve();
    throw failure;
  }
}
