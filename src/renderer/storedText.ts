import type { DraftFields } from '../shared/drafts.ts';
import type { PastingChoices } from '../shared/pasting.ts';
import { defaultPasting } from '../shared/pasting.ts';
import { usualFont } from '../shared/writing.ts';
import { cleanHtml } from './cleanHtml.ts';
import { cleanPaste } from './cleanPaste.ts';
import { inertPage } from './inertPage.ts';
import type { Quotes } from './quotes.ts';
import { readOwnPart } from './writtenHtml.ts';

/** Everything that `cleanPaste` can keep. */
export const everything = Object.fromEntries(
  Object.keys(defaultPasting).map((kind) => [kind, true]),
) as Record<keyof PastingChoices, true>;

/** What other mail programs put around the message that is answered. */
const quoteElements = 'blockquote[type="cite" i], blockquote.gmail_quote';

/**
 * The text of a draft for the editor. It comes from a server, where others can write too, so it is
 * cleaned like any mail. What this app has written keeps all that the toolbar can make. From other
 * programs comes what a paste can keep, and in both cases the quotes stay as they are.
 */
export function readStored(
  { html, text }: Pick<DraftFields, 'html' | 'text'>,
  quotes: Quotes,
  pictures: ReadonlyMap<string, string>,
): DocumentFragment {
  if (html === null) return linesOf(text);
  const fragment = inertPage.createDocumentFragment();
  const cleaned = cleanHtml(html, pictures, quotes.takenOut).html;
  const { body } = new DOMParser().parseFromString(cleaned, 'text/html');
  const isOurs = [...body.childNodes].every(
    (node) =>
      node instanceof HTMLElement && (isOwnPart(node) || node.matches('blockquote[type="cite"]')),
  );
  if (isOurs) {
    for (const part of [...body.children]) {
      fragment.append(isOwnPart(part) ? readOwnPart(part, quotes) : quotes.showAgain(part));
    }
    return fragment;
  }
  const between = body.ownerDocument.createRange();
  between.setStart(body, 0);
  for (const quote of body.querySelectorAll(quoteElements)) {
    // One inside another was taken out together with it.
    if (!body.contains(quote)) continue;
    between.setEndBefore(quote);
    fragment.append(readForeign(between.extractContents(), pictures), quotes.showAgain(quote));
    quote.remove();
    between.setStart(body, 0);
  }
  between.setEnd(body, body.childNodes.length);
  fragment.append(readForeign(between.cloneContents(), pictures));
  return fragment;
}

const isOwnPart = (element: Element) => {
  if (!(element instanceof HTMLElement) || element.localName !== 'div') return false;
  const { fontFamily, fontSize } = element.style;
  return fontFamily === usualFont.family && fontSize === usualFont.size;
};

/** `cleanPaste` keeps only pictures that hold themselves, so the others get such an address. */
function readForeign(
  part: DocumentFragment,
  pictures: ReadonlyMap<string, string>,
): DocumentFragment {
  const addresses = [...pictures.values()];
  const standIn = (index: number) => `data:image/png,${index}`;
  const holder = inertPage.createElement('div');
  holder.append(part);
  for (const picture of holder.querySelectorAll('img')) {
    const index = addresses.indexOf(picture.getAttribute('src') ?? '');
    if (index >= 0) picture.setAttribute('src', standIn(index));
  }
  const cleaned = cleanPaste(holder.innerHTML, everything);
  for (const picture of cleaned.querySelectorAll('img')) {
    const index = addresses.findIndex((_, at) => standIn(at) === picture.getAttribute('src'));
    if (index >= 0) picture.setAttribute('src', addresses[index] ?? '');
  }
  return cleaned;
}

/** A plain text, each of its lines as a block. */
export function linesOf(text: string): DocumentFragment {
  const fragment = inertPage.createDocumentFragment();
  for (const line of text.split(/\r?\n/)) {
    const block = inertPage.createElement('div');
    // Two spaces side by side would be shown as one.
    if (line.trim()) block.textContent = line.replace(/^ | (?= )|\t/g, '\u00a0');
    else block.append(inertPage.createElement('br'));
    fragment.append(block);
  }
  return fragment;
}
