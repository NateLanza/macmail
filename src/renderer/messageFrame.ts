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
  if (html === null) return { ...cleanHtml(textToHtml(text), all), kind: 'text' };
  if (isDark) return { ...cleanHtml(html, all, undefined, true), kind: 'dark' };
  return { ...cleanHtml(html, all), kind: 'html' };
}

/**
 * The main process keeps the newest 20 messages for their frames. When the system turns dark or
 * light, all open messages of a conversation are framed again at once, which can be more.
 */
const mostOnTheWay = 10;
/** For a frame that is taken away before it has loaded, in milliseconds. */
const longestWay = 1_000;
let onTheWay = 0;
const waiting: (() => void)[] = [];

/** Resolves when it is this message's turn. */
async function takeTurn(): Promise<void> {
  if (onTheWay >= mostOnTheWay) await new Promise<void>((resolve) => waiting.push(resolve));
  onTheWay += 1;
}

function endTurn(): void {
  onTheWay -= 1;
  waiting.shift()?.();
}

/**
 * Turns a cleaned message into an element for the page, which fills the element it is put into. A
 * message is loaded once: its element stays empty when it is taken out of the page and put in
 * again.
 */
export async function frameMessage(
  { showMessage }: Pick<Bridge, 'showMessage'>,
  { kind, html }: CleanedMessage,
): Promise<HTMLIFrameElement> {
  const element = document.createElement('iframe');
  // The policy that comes with the page says the same.
  element.setAttribute('sandbox', 'allow-popups');
  element.title = 'Message';
  element.className = 'message-frame';
  await takeTurn();
  try {
    element.src = await showMessage(kind, html);
  } catch (failure) {
    endTurn();
    throw failure;
  }
  const isLoaded = new Promise((resolve) => element.addEventListener('load', resolve));
  const isOver = new Promise((resolve) => setTimeout(resolve, longestWay));
  void Promise.race([isLoaded, isOver]).then(endTurn);
  return element;
}
