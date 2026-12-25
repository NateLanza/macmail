import { inertPage } from './inertPage.ts';
import { isQuote } from './quotes.ts';

/** The class by which Squire finds the elements that say one thing about a text. */
const classes: Record<string, string> = {
  color: 'color',
  'background-color': 'highlight',
  'font-family': 'font',
  'font-size': 'size',
};

const isLine = (node: Node) =>
  node.nodeType === Node.TEXT_NODE || /^(?:a|b|i|u|s|span|img|br)$/i.test(node.nodeName);
const isList = (node: Node | null | undefined): node is HTMLElement =>
  node?.nodeName === 'UL' || node?.nodeName === 'OL';

/** Turns text that was read or pasted into the form that Squire works with. */
export function forEditor(content: DocumentFragment): DocumentFragment {
  const elements = (selector: string) =>
    [...content.querySelectorAll<HTMLElement>(selector)].filter(
      (element) => !element.closest('[data-quote]'),
    );
  for (const span of elements('span')) splitStyles(span);
  for (const item of elements('li')) moveListsOut(item);
  for (const block of elements('div, li, td, h1, h2, h3, h4, h5, h6, blockquote')) {
    if (!isQuote(block) && !block.hasChildNodes()) block.append(inertPage.createElement('br'));
  }
  return content;
}

/** Puts what stands in no block of its own into blocks, line by line. */
export function inBlocks(content: DocumentFragment): DocumentFragment {
  let line: HTMLElement | undefined;
  for (const node of [...content.childNodes]) {
    if (!isLine(node)) {
      line = undefined;
      continue;
    }
    if (!line) {
      line = inertPage.createElement('div');
      node.before(line);
    }
    line.append(node);
    if (node.nodeName === 'BR') line = undefined;
  }
  return content;
}

/** One element for each style, with the class for it. */
function splitStyles(span: HTMLElement): void {
  let inside: HTMLElement | undefined;
  let outside: HTMLElement | undefined;
  for (const [style, name] of Object.entries(classes)) {
    const value = span.style.getPropertyValue(style);
    if (!value) continue;
    const element = inertPage.createElement('span');
    element.className = name;
    element.setAttribute('style', `${style}: ${value}`);
    inside?.append(element);
    inside = element;
    outside ??= element;
  }
  if (!inside || !outside) {
    span.replaceWith(...span.childNodes);
    return;
  }
  inside.append(...span.childNodes);
  span.replaceWith(outside);
}

/** Squire has a list in a list beside the item that it belongs to. */
function moveListsOut(item: HTMLElement): void {
  let after: HTMLElement = item;
  for (const node of [...item.childNodes]) {
    if (isList(node)) {
      after.after(node);
      after = node;
    } else if (after !== item) {
      if (isList(after)) {
        const next = inertPage.createElement('li');
        after.after(next);
        after = next;
      }
      after.append(node);
    }
  }
}

/**
 * For a paste into a list: the first line goes into the item where the cursor is, and the others
 * become items after it.
 */
export function asItems(content: DocumentFragment, listName: string): DocumentFragment {
  const [first, ...rest] = content.childNodes;
  if (!first || isLine(first) || !isPlainLine(first)) return content;
  first.replaceWith(...first.childNodes);
  let list: HTMLElement | undefined;
  for (const node of rest) {
    if (!isPlainLine(node)) {
      list = undefined;
      continue;
    }
    if (!node.textContent?.trim() && !(node as Element).querySelector('img')) {
      (node as Element).remove();
      continue;
    }
    if (!list) {
      list = inertPage.createElement(listName);
      (node as Element).before(list);
    }
    const item = inertPage.createElement('li');
    item.append(...node.childNodes);
    list.append(item);
    (node as Element).remove();
  }
  return content;
}

const isPlainLine = (node: Node) => node.nodeName === 'DIV';

/** Puts these empty elements around each line of a text, the first of them outermost. */
export function dress(content: DocumentFragment, look: readonly HTMLElement[]): void {
  const dressInside = (parent: Node) => {
    let innermost: HTMLElement | undefined;
    for (const node of [...parent.childNodes]) {
      if (!isLine(node)) {
        innermost = undefined;
        if (!isQuote(node as Element)) dressInside(node);
        continue;
      }
      if (node.nodeName === 'BR') {
        innermost = undefined;
        continue;
      }
      if (!innermost) {
        const [outer, ...others] = look.map((one) => one.cloneNode(false) as HTMLElement);
        if (!outer) return;
        node.parentNode?.insertBefore(outer, node);
        innermost = outer;
        for (const one of others) {
          innermost.append(one);
          innermost = one;
        }
      }
      innermost.append(node);
    }
  };
  dressInside(content);
}
