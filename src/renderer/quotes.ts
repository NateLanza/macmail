import { withoutTags } from './cleanCss.ts';
import type { TakenOut } from './cleanHtml.ts';
import { colorOf, isColor } from './darkColors.ts';
import { inertPage } from './inertPage.ts';
import { quoted, textOf } from './writtenText.ts';

/** What says in the editor which quote an element is, or a piece of. */
const mark = 'data-quote';
const styleMark = 'data-quote-style';

export const quoteStyle =
  'margin: 0px 0px 0px 8px; padding-left: 12px; border-left: 2px solid #c8c8cc;';

export const isQuote = (element: Element) => element.hasAttribute(mark);

interface Known {
  /** The inside of the element, as it was put into the editor. */
  shown: string;
  html: string;
  text: string;
}

/**
 * The quotes of other people's messages in the text. In the editor a quote lacks what would be
 * loaded from other computers, and its style sheets reach only the quote itself. What is sent is
 * the quote without these changes. As long as nobody has edited it, that is the very HTML that
 * `cleanHtml` has left.
 */
export class Quotes {
  readonly takenOut = new Map<string, TakenOut>();
  readonly #known = new Map<string, Known>();
  readonly #styles = new Map<string, string>();

  /** Makes the element for the editor from what `cleanHtml` gave, filling `takenOut`. */
  show(cleaned: string): HTMLElement {
    const { body, head } = new DOMParser().parseFromString(cleaned, 'text/html');
    const quote = inertPage.createElement('blockquote');
    quote.append(...head.querySelectorAll('style'));
    if (body.attributes.length > 0) quote.append(this.#insideOf(body));
    else quote.append(...body.childNodes);
    return this.#add(quote);
  }

  /** The same for a quote that is in the text already, with everything around it. */
  showAgain(quote: Element): HTMLElement {
    const copy = inertPage.createElement('blockquote');
    copy.append(...quote.childNodes);
    return this.#add(copy);
  }

  /**
   * The look of a whole page is on its body, and a quote has none. A light text is made for its
   * ground, and a picture behind it cannot always be taken along, so then the text has no color.
   */
  #insideOf(body: HTMLElement): HTMLElement {
    const inside = inertPage.createElement('div');
    const { bgcolor, text, background, ...others } = Object.fromEntries(
      [...body.attributes].map(({ name, value }) => [name, value]),
    );
    for (const [name, value] of Object.entries(others)) {
      if (!/^(?:link|vlink|alink)$/.test(name)) inside.setAttribute(name, value);
    }
    const { style } = inside;
    const added: string[] = [];
    const add = (name: string, value: string | undefined) => {
      if (!value || style.getPropertyValue(name)) return;
      style.setProperty(name, value);
      added.push(`${name}: ${value};`);
    };
    const taken = this.takenOut.get(others['data-remote-picture'] ?? '');
    if (!style.background) add('background-color', colorOf(bgcolor));
    const isPictureLost = (background ?? taken?.background ?? taken?.style) !== undefined;
    if (hasGround(style, isPictureLost)) add('color', colorOf(text));
    else if (isPictureLost) style.color = '';
    if (style.color === style.backgroundColor) style.color = '';
    // What it had itself comes back when it is sent, and counts more.
    if (taken?.style) taken.style = [...added, taken.style].join(' ');
    inside.append(...body.childNodes);
    return inside;
  }

  #add(quote: HTMLElement): HTMLElement {
    const id = String(this.#known.size + 1);
    const whole = quote.cloneNode(true) as HTMLElement;
    this.#restore(whole);
    for (const style of quote.querySelectorAll('style')) {
      const styleId = String(this.#styles.size);
      this.#styles.set(styleId, style.textContent ?? '');
      style.setAttribute(styleMark, styleId);
      style.textContent = scoped(style.textContent ?? '', id);
    }
    quote.setAttribute('type', 'cite');
    quote.setAttribute(mark, id);
    this.#known.set(id, {
      shown: quote.innerHTML,
      html: element(whole),
      text: this.#text(whole),
    });
    return quote;
  }

  /** What is sent of a quote in the editor, or of a piece of it. */
  write(quote: Element): { html: string; text: string } {
    const known = this.#known.get(quote.getAttribute(mark) ?? '');
    if (known && quote.innerHTML === known.shown) return known;
    const whole = quote.cloneNode(true) as HTMLElement;
    for (const style of whole.querySelectorAll(`[${styleMark}]`)) {
      style.textContent = this.#styles.get(style.getAttribute(styleMark) ?? '') ?? '';
      style.removeAttribute(styleMark);
    }
    this.#restore(whole);
    for (const changed of whole.querySelectorAll('span[class]')) {
      if (/^(?:color|highlight|font|size)$/.test(changed.className)) {
        changed.removeAttribute('class');
      }
    }
    return { html: element(whole), text: this.#text(whole) };
  }

  #text = (quote: Element) => quoted(textOf(quote).replace(/\n{3,}/g, '\n\n'));

  #restore(root: Element): void {
    for (const changed of root.querySelectorAll('[data-remote-picture]')) {
      const { text, ...attributes } =
        this.takenOut.get(changed.getAttribute('data-remote-picture') ?? '') ?? {};
      changed.removeAttribute('data-remote-picture');
      if (text !== undefined) changed.textContent = text;
      for (const [name, value] of Object.entries(attributes)) changed.setAttribute(name, value);
    }
  }
}

const element = (quote: Element) =>
  `<blockquote type="cite" style="${quoteStyle}">${quote.innerHTML}</blockquote>`;

/**
 * Whether something is behind the text that comes along with it. When a picture is lost, a gradient
 * may only have been a shade over it. A variable counts when the element itself gives it a value.
 */
function hasGround(style: CSSStyleDeclaration, isPictureLost: boolean): boolean {
  const { backgroundColor, backgroundImage, background } = style;
  const ground = backgroundColor || background;
  const names = [...ground.matchAll(/var\(\s*(--[\w-]+)/gi)].map(([, name = '']) => name);
  if (names.length > 0) return names.every((name) => style.getPropertyValue(name) !== '');
  const hasColor = isColor(backgroundColor) && !/^rgba\(.*, 0\)$|\/ 0\)$/.test(backgroundColor);
  return hasColor || (!isPictureLost && backgroundImage.includes('('));
}

/** Read and written anew, so that nothing in it can end the block or the style sheet early. */
function scoped(css: string, id: string): string {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  const rules = [...sheet.cssRules].map(({ cssText }) => cssText).join('\n');
  return `@scope ([${mark}="${id}"]) {\n${withoutTags(rules)}\n}`;
}
