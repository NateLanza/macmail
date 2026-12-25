import { signatureClass } from '../shared/signatures.ts';
import { usualFont } from '../shared/writing.ts';
import { outsideLink } from './cleanHtml.ts';
import { inertPage } from './inertPage.ts';
import { isQuote, type Quotes, quoteStyle } from './quotes.ts';
import { textOf } from './writtenText.ts';

/** What says in the editor which signature an element is. In a message its class says that. */
export const signatureMark = 'data-signature';

export const isSignature = (element: Element) =>
  (element.hasAttribute(signatureMark) || element.classList.contains(signatureClass)) &&
  !isBlank(element);

export interface Written {
  html: string;
  text: string;
}

const usualStyle = `font-family: ${usualFont.family}; font-size: ${usualFont.size};`;

/** What the toolbar can make and a paste can keep, and which styles each may have. */
const lineStyles = ['color', 'background-color', 'font-family', 'font-size'];
const blockStyles = ['text-align', 'margin-left', 'margin-top', 'line-height'];
const lineTags = ['b', 'i', 'u', 's', 'span', 'a'];
const blockTags = ['div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'tbody', 'tr', 'td'];
/** What else an element may say. */
const numbers: Record<string, readonly string[]> = {
  img: ['width', 'height'],
  ol: ['start'],
  li: ['value'],
  td: ['colspan', 'rowspan'],
};

/**
 * Makes the message of what is in the editor. Every element is made anew, with no more on it than
 * the lists above say, so nothing that the editor needs for itself gets into the message. One
 * element around the user's text says which font it has. A quote stands outside of it.
 */
export function writeMessage(root: Element, quotes: Quotes): Written {
  const parts: { own: HTMLElement | undefined; written: Written }[] = [];
  for (const node of root.childNodes) {
    if (isElement(node) && isQuote(node)) {
      parts.push({ own: undefined, written: quotes.write(node) });
      continue;
    }
    const last = parts.at(-1)?.own;
    const own = last ?? inertPage.createElement('div');
    if (!last) parts.push({ own, written: { html: '', text: '' } });
    writeInto(own, node, quotes);
  }
  // The editor keeps an empty line below a list or a quote, for whoever wants to go on there.
  const last = parts.at(-1)?.own;
  while (last?.lastChild?.previousSibling && isBlankLine(last.lastChild)) last.lastChild.remove();
  if (last && parts.length > 1 && isBlank(last)) parts.pop();
  for (const { own, written } of parts) {
    if (!own) continue;
    own.setAttribute('style', usualStyle);
    written.html = own.outerHTML;
    written.text = textOf(own);
  }
  return {
    html: parts.map(({ written }) => written.html).join(''),
    text: parts
      .map(({ written }) => written.text)
      .filter(Boolean)
      .join('\n'),
  };
}

/** The same allow-list, for text that was written here before and comes from a server. */
export function readOwnPart(part: Element, quotes: Quotes): DocumentFragment {
  const fragment = inertPage.createDocumentFragment();
  for (const node of part.childNodes) writeInto(fragment, node, quotes);
  return fragment;
}

const isElement = (node: Node | null | undefined): node is HTMLElement => node?.nodeType === 1;

const isBlank = (element: Element) => !element.textContent?.trim() && !element.querySelector('img');

const isBlankLine = (node: Node) => isElement(node) && node.localName === 'div' && isBlank(node);

function writeInto(parent: Node, node: Node, quotes: Quotes): void {
  if (node.nodeType === Node.TEXT_NODE) {
    // The editor puts signs without a width where the cursor could not stand otherwise.
    const text = (node.nodeValue ?? '').replaceAll('\u200b', '');
    if (text) parent.appendChild(inertPage.createTextNode(text));
    return;
  }
  if (!isElement(node)) return;
  const { localName } = node;
  if (isQuote(node)) {
    const holder = inertPage.createElement('div');
    holder.innerHTML = quotes.write(node).html;
    parent.appendChild(holder.firstChild ?? holder);
  } else if (localName === 'br') {
    parent.appendChild(inertPage.createElement('br'));
  } else if (localName === 'img') {
    writePicture(parent, node);
  } else if (lineTags.includes(localName)) {
    const element = inertPage.createElement(localName);
    copyStyles(node, element, lineStyles);
    const link = localName === 'a' ? outsideLink(node.getAttribute('href') ?? '') : undefined;
    if (link) element.setAttribute('href', link);
    const says = localName === 'a' ? link : localName !== 'span' || element.hasAttribute('style');
    writeInside(says ? element : parent, node, quotes);
    if (says && element.hasChildNodes()) parent.appendChild(element);
  } else if (localName === 'ul' || localName === 'ol') {
    writeList(parent, node, quotes);
  } else if (blockTags.includes(localName) || localName === 'blockquote') {
    const element = inertPage.createElement(localName);
    // The place of a quote is always the same, and one that was read again has it already.
    if (localName === 'blockquote') element.setAttribute('style', quoteStyle);
    else copyStyles(node, element, blockStyles);
    copyNumbers(node, element);
    writeInside(element, node, quotes);
    fillLine(element);
    if (isSignature(node)) element.className = signatureClass;
    parent.appendChild(element);
  } else {
    writeInside(parent, node, quotes);
  }
}

function writeInside(parent: Node, node: Node, quotes: Quotes): void {
  for (const child of node.childNodes) writeInto(parent, child, quotes);
}

/** The editor has a list in a list beside the item that it belongs to, and mail has it inside. */
function writeList(parent: Node, list: Element, quotes: Quotes): void {
  const written = inertPage.createElement(list.localName);
  copyNumbers(list, written);
  const type = list.getAttribute('type');
  if (type && /^[aAiI]$/.test(type)) written.setAttribute('type', type);
  for (const node of list.childNodes) {
    if (!isElement(node)) continue;
    if (node.localName === 'li') {
      const item = inertPage.createElement('li');
      copyStyles(node, item, blockStyles);
      copyNumbers(node, item);
      writeInside(item, node, quotes);
      const [only, another] = item.childNodes;
      if (!another && isElement(only) && only.localName === 'div' && !only.hasAttributes()) {
        only.replaceWith(...only.childNodes);
      }
      fillLine(item);
      written.append(item);
    } else {
      const item = written.lastElementChild ?? written.appendChild(inertPage.createElement('li'));
      writeInto(item, node, quotes);
    }
  }
  if (written.hasChildNodes()) parent.appendChild(written);
}

function writePicture(parent: Node, node: Element): void {
  const address = node.getAttribute('src') ?? '';
  if (!/^(?:blob|data):/.test(address)) return;
  const picture = inertPage.createElement('img');
  picture.setAttribute('src', address);
  picture.setAttribute('alt', node.getAttribute('alt') ?? '');
  copyNumbers(node, picture);
  parent.appendChild(picture);
}

function copyStyles(from: HTMLElement, to: HTMLElement, names: readonly string[]): void {
  const said = names.flatMap((name) => {
    const value = from.style.getPropertyValue(name);
    // Nothing that is loaded, and nothing that depends on the page around it.
    return value && !/url\(|var\(|image/i.test(value) ? [`${name}: ${value};`] : [];
  });
  if (said.length === 0) return;
  to.setAttribute('style', [to.getAttribute('style') ?? '', ...said].join(' ').trim());
}

function copyNumbers(from: Element, to: Element): void {
  for (const name of numbers[from.localName] ?? []) {
    const value = from.getAttribute(name);
    if (value && /^-?\d{1,5}$/.test(value)) to.setAttribute(name, value);
  }
}

/** An empty line needs a break to have a height, and a line with words needs none at its end. */
function fillLine(element: Element): void {
  const { lastChild } = element;
  if (!lastChild) element.append(inertPage.createElement('br'));
  else if (
    lastChild.nodeName === 'BR' &&
    lastChild.previousSibling &&
    lastChild.previousSibling.nodeName !== 'BR'
  ) {
    lastChild.remove();
  }
}
