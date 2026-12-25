import type { Bridge } from '../shared/bridge.ts';
import type { ReadableMessage } from '../shared/mail.ts';
import { cleanHtml } from './cleanHtml.ts';
import { textToHtml } from './plainText.ts';

export interface MessageFrame {
  /** Fills the element it is put into, and scrolls by itself. */
  element: HTMLIFrameElement;
  /** How many pictures, style sheets and fonts of other computers the message asks for. */
  remotePictures: number;
}

/**
 * Turns the answer of `readMessage` into an element for the page. The window can show one message
 * at a time: the element of the one before stays empty when it is put into a page again. So check
 * that the user still wants this message before calling it, because an answer can come late.
 */
export async function frameMessage(
  { showMessage }: Pick<Bridge, 'showMessage'>,
  { html, text, pictures }: ReadableMessage,
): Promise<MessageFrame> {
  const byId = new Map(pictures.map(({ cid, address }) => [cid, address]));
  const cleaned = cleanHtml(html ?? textToHtml(text), byId);
  const element = document.createElement('iframe');
  // The policy that comes with the page says the same.
  element.setAttribute('sandbox', 'allow-popups');
  element.title = 'Message';
  Object.assign(element.style, { display: 'block', width: '100%', height: '100%', border: 'none' });
  element.src = await showMessage(html === null ? 'text' : 'html', cleaned.html);
  return { element, remotePictures: cleaned.remotePictures };
}
