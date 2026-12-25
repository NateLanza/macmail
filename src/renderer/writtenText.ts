import { signatureClass } from '../shared/signatures.ts';
import { signatureLine } from './quoting.ts';

/** Everything else stands in the line with what is beside it. */
const blocks = new Set(
  (
    'address article aside blockquote body center dd div dl dt figcaption figure footer form h1 h2 ' +
    'h3 h4 h5 h6 header hr li main nav ol p pre section table tbody td tfoot th thead tr ul'
  ).split(' '),
);
const spaced = /^(?:p|h[1-6])$/;
const unseen = /^(?:style|script|title|head|template)$/;

/**
 * The plain text that goes beside the HTML, for those who read only that. Empty lines at its
 * beginning and end are left out.
 */
export function textOf(element: Element): string {
  const writer = new TextWriter();
  writer.writeInside(element, false);
  return writer
    .lines()
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}

export const quoted = (text: string) =>
  text
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');

class TextWriter {
  #lines: string[] = [];
  #line = '';

  lines(): string[] {
    this.#endLine();
    return this.#lines;
  }

  writeInside(parent: Node, isPlain: boolean): void {
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) this.#writeText(node.nodeValue ?? '', isPlain);
      if (node.nodeType === Node.ELEMENT_NODE) this.#writeElement(node as HTMLElement, isPlain);
    }
  }

  /** `isPlain` is where spaces and line breaks count as they are. */
  #writeText(text: string, isPlain: boolean): void {
    if (!isPlain) {
      const words = text.replace(/[ \t\r\n]+/g, ' ');
      this.#line += /(?:^|\s)$/.test(this.#line) ? words.replace(/^ /, '') : words;
      return;
    }
    const [first = '', ...rest] = text.split(/\r?\n/);
    this.#line += first;
    for (const line of rest) {
      this.#breakLine();
      this.#line = line;
    }
  }

  #writeElement(element: HTMLElement, isPlain: boolean): void {
    const { localName, style } = element;
    if (unseen.test(localName) || style?.display === 'none') return;
    const isPlainInside = style?.whiteSpace
      ? /^(?:pre|break-spaces)/.test(style.whiteSpace)
      : isPlain || localName === 'pre';
    if (localName === 'br') this.#breakLine();
    else if (localName === 'img') this.#writePicture(element);
    else if (localName === 'a') this.#writeLink(element, isPlainInside);
    else if (localName === 'ul' || localName === 'ol') this.#writeList(element);
    else if (localName === 'blockquote') this.#writeBeside(quoted(textOf(element)).split('\n'));
    else if (localName === 'tr' && isPlainRow(element)) {
      const cells = [...element.children].map((cell) => textOf(cell).replaceAll('\n', ' '));
      this.#writeBeside([cells.join('\t')]);
    } else if (blocks.has(localName)) {
      this.#endLine();
      if (element.classList.contains(signatureClass)) this.#lines.push(signatureLine);
      if (spaced.test(localName) && this.#lines.at(-1)) this.#lines.push('');
      this.writeInside(element, isPlainInside);
      this.#endLine();
      if (spaced.test(localName) && this.#lines.at(-1)) this.#lines.push('');
    } else this.writeInside(element, isPlainInside);
  }

  #writePicture(element: Element): void {
    const name = element.getAttribute('alt')?.trim();
    if (name) this.#line += `[${name}]`;
  }

  #writeLink(element: Element, isPlain: boolean): void {
    const before = this.#lines.length;
    const start = this.#line.length;
    this.writeInside(element, isPlain);
    const address = element.getAttribute('href') ?? '';
    const words = this.#lines.length === before ? this.#line.slice(start).trim() : '';
    const bare = (text: string) => text.replace(/^(?:mailto:|https?:\/\/)/i, '').replace(/\/$/, '');
    if (/^(?:https?|mailto):/i.test(address) && bare(words) !== bare(address)) {
      this.#line = `${this.#line.trimEnd()} <${address.replace(/^mailto:/i, '')}>`;
    }
  }

  #writeList(list: HTMLElement): void {
    let number = Number(list.getAttribute('start') ?? 1);
    for (const item of list.children) {
      number = Number(item.getAttribute('value') ?? number);
      const sign = list.localName === 'ol' ? `${number}. ` : '• ';
      const lines = textOf(item).split('\n');
      const indent = ' '.repeat(sign.length);
      this.#writeBeside(lines.map((line, at) => (at === 0 ? sign : line && indent) + line));
      number += 1;
    }
  }

  #writeBeside(lines: readonly string[]): void {
    this.#endLine();
    for (const line of lines) this.#lines.push(line);
  }

  #endLine(): void {
    if (this.#line.trim()) this.#breakLine();
    this.#line = '';
  }

  #breakLine(): void {
    this.#lines.push(this.#line.replaceAll('\u00a0', ' ').trimEnd());
    this.#line = '';
  }
}

/** A table for the layout has other blocks in its cells, and then each stands on its own. */
const isPlainRow = (row: Element) =>
  ![...row.querySelectorAll('*')].some(
    ({ localName }) => blocks.has(localName) && !/^t[dh]$/.test(localName),
  );
