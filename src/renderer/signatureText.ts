import { editedSignature, type Signature, signatureClass } from '../shared/signatures.ts';
import { forEditor } from './editorHtml.ts';
import { inertPage } from './inertPage.ts';
import { isQuote, Quotes } from './quotes.ts';
import { isIntroduction } from './quoting.ts';
import { linesOf, readStored } from './storedText.ts';
import { isSignature, readOwnPart, signatureMark } from './writtenHtml.ts';

/** The file with the settings can have been changed by others, so this is cleaned like a draft. */
export const readSignature = (html: string): DocumentFragment =>
  forEditor(readStored({ html, text: '' }, new Quotes(), new Map()));

/**
 * The signature in the text of a message. It is known by comparing: as long as it says what one of
 * the user's signatures says, it can make way for another. After that it is text of the user, and
 * nothing here takes it away.
 */
export class SignatureText {
  readonly #quotes: Quotes;
  readonly #keepPicture: (data: string) => string | undefined;
  /** What each has said since the window was opened, by its id. */
  readonly #outlines = new Map<string, Set<string>>();
  #list: readonly Signature[] = [];

  /** `keepPicture` is for the pictures that a signature has inside it, as in `TextEditor`. */
  constructor(quotes: Quotes, keepPicture: (data: string) => string | undefined) {
    this.#quotes = quotes;
    this.#keepPicture = keepPicture;
  }

  /** The user can change them while a message is being written. */
  know(list: readonly Signature[]): void {
    this.#list = list;
    for (const { id, html } of list) {
      const holder = inertPage.createElement('div');
      holder.append(readSignature(html));
      const known = this.#outlines.get(id) ?? new Set();
      this.#outlines.set(id, known.add(this.#outline(holder)));
    }
  }

  /** In a text that was saved before, puts a mark in place of the class. */
  mark(text: ParentNode): void {
    for (const element of [...text.children].filter(isSignature)) {
      const outline = this.#outline(element);
      const known = this.#list.find(({ id }) => this.#outlines.get(id)?.has(outline));
      element.removeAttribute('class');
      element.setAttribute(signatureMark, known?.id ?? editedSignature);
    }
  }

  /** The id of the one that is there, `editedSignature`, or an empty text when there is none. */
  of(text: ParentNode): string {
    const element = [...text.children].find(isSignature);
    if (!element) return '';
    const id = element.getAttribute(signatureMark) ?? '';
    const isKnown = this.#list.some((one) => one.id === id);
    return isKnown && this.#outlines.get(id)?.has(this.#outline(element)) ? id : editedSignature;
  }

  /**
   * Puts this one in the place of the one that is there, or below what the user writes. An empty id
   * takes it out. What the user has changed stays, as text like any other.
   */
  put(text: ParentNode & Node, id: string): void {
    const before = [...text.children].find(isSignature);
    const signature = this.#list.find((one) => one.id === id);
    const element = signature && this.#make(signature);
    if (before && this.of(text) !== editedSignature) {
      before.replaceWith(...(element ? [element] : []));
      return;
    }
    before?.replaceWith(...before.childNodes);
    if (!element) return;
    const next = placeIn(text);
    text.insertBefore(element, next);
    if (!isEmptyLine(element.previousElementSibling)) element.before(linesOf(''));
    if (next && !isEmptyLine(next)) element.after(linesOf(''));
  }

  #make({ id, html }: Signature): HTMLElement {
    const element = inertPage.createElement('div');
    element.setAttribute(signatureMark, id);
    element.append(readSignature(html));
    for (const picture of element.querySelectorAll('img')) {
      const address = this.#keepPicture(picture.getAttribute('src') ?? '');
      if (address) picture.setAttribute('src', address);
      else picture.remove();
    }
    return element;
  }

  /** What it says and how it looks. Its pictures have other addresses in each window. */
  #outline(element: Element): string {
    const holder = inertPage.createElement('div');
    holder.append(readOwnPart(element, this.#quotes));
    for (const picture of holder.querySelectorAll('img')) picture.removeAttribute('src');
    return holder.innerHTML;
  }
}

const wordsOf = (element: Element) => element.textContent?.trim() ?? '';

const isEmptyLine = (element: Element | null) =>
  element !== null && !isQuote(element) && !wordsOf(element) && !element.querySelector('img');

/** Before the quote and its introduction. Null is the end of the text. */
function placeIn(text: ParentNode): Element | null {
  const children = [...text.children];
  const quote = children.findIndex(isQuote);
  if (quote === -1) return null;
  // The headers of a message that is passed on are some lines.
  const above = children.slice(Math.max(0, quote - 8), quote);
  const place = above.findLast((one) => isIntroduction(wordsOf(one))) ?? children[quote] ?? null;
  // The line below a signature that was taken out is still there.
  const before = children.slice(0, children.indexOf(place as Element)).slice(-3);
  return before.length === 3 && before.every(isEmptyLine) ? (before[2] ?? null) : place;
}

/** Of a message that is answered: each of our signatures once, also when it was quoted before. */
export function withoutRepeatedSignatures(html: string): string {
  if (!html.includes(signatureClass)) return html;
  const page = new DOMParser().parseFromString(html, 'text/html');
  const seen = new Set<string>();
  // Some mail programs put something in front of the name of a class.
  for (const one of page.querySelectorAll(`[class*="${signatureClass}"]`)) {
    const words = wordsOf(one).replace(/\s+/g, ' ');
    if (seen.has(words)) one.remove();
    seen.add(words);
  }
  return page.documentElement.outerHTML;
}
