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

/** `loaded` has the pictures of other computers that the user allows, by their addresses. */
export function cleanMessage(
  { html, text, pictures }: ReadableMessage,
  loaded: ReadonlyMap<string, string>,
): CleanedMessage {
  const all = new Map([...loaded, ...pictures.map(({ cid, address }) => [cid, address] as const)]);
  return { ...cleanHtml(html ?? textToHtml(text), all), kind: html === null ? 'text' : 'html' };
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
  element.src = await showMessage(kind, html);
  return element;
}
