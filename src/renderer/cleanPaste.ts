import type { PastingChoices } from '../shared/pasting.ts';
import { type Color, ColorReader, type Look, plainLook, short } from './pastedStyles.ts';
import {
  type Block,
  type Cell,
  type Item,
  isLayout,
  keptTab,
  type Line,
  type Pasted,
  type Picture,
  type Run,
  readPasted,
  type Table,
} from './readPasted.ts';

/**
 * Makes what goes into a message from the HTML that another program put on the clipboard. Every
 * element is made anew, with no more on it than the choices allow. Lines are `<div>` blocks, as in
 * the editor. A piece of one line comes without a block, so that it goes into the line where the
 * cursor is.
 */
export function cleanPaste(html: string, choices: Readonly<PastingChoices>): DocumentFragment {
  const pasted = readPasted(html, choices.pictures);
  const blocks = trimmed(settle(pasted.blocks, choices));
  const writer = new Writer(choices, pasted);
  const fragment = document.createDocumentFragment();
  const [first] = blocks;
  if (blocks.length === 1 && first?.kind === 'line' && !first.block && !first.marker) {
    writer.writeRuns(first, fragment);
  } else {
    writer.writeBlocks(blocks, fragment);
  }
  return fragment;
}

/** Turns the lists, quotes and tables that are not kept into lines, and leaves out empty ones. */
function settle(blocks: readonly Block[], choices: Readonly<PastingChoices>): Block[] {
  const settled: Block[] = [];
  /** The space before something that turned out to be empty. */
  let gap = 0;
  const add = (more: Block[], gapBefore: number) => {
    const [first] = more;
    gap = Math.max(gap, gapBefore);
    if (!first) return;
    first.gap = Math.max(first.gap, gap);
    gap = 0;
    // One by one, because a call takes only so many arguments.
    for (const block of more) settled.push(block);
  };

  for (const block of blocks) {
    if (block.kind === 'line') {
      add([block], block.gap);
    } else if (block.kind === 'quote') {
      const inside = trimmed(settle(block.blocks, choices));
      const isKept = choices.quotes && inside.length > 0;
      add(isKept ? [{ ...block, blocks: inside }] : inside, block.gap);
    } else if (block.kind === 'table') {
      add(settle(block.caption, choices), block.gap);
      if (choices.tables) add(settleTable(block, choices), block.gap);
      else if (!isLayout(block)) add(rowLines(block, choices), block.gap);
      else {
        for (const { blocks, gapAfter } of block.rows.flat()) {
          add(settle(blocks, choices), 0);
          gap = Math.max(gap, gapAfter);
        }
      }
    } else {
      const items = block.items.map((item) => ({
        ...item,
        blocks: trimmed(settle(item.blocks, choices)),
      }));
      const isKept = block.isNumbered ? choices.numberedLists : choices.bulletedLists;
      if (isKept && items.length > 0) add([{ ...block, items }], block.gap);
      else add(items.flatMap(itemLines), block.gap);
    }
  }
  return settled;
}

const isEmpty = (block: Block | undefined) =>
  block?.kind === 'line' && block.runs.length === 0 && !block.marker;

/** Without the empty lines at its beginning and end. */
function trimmed(blocks: Block[]): Block[] {
  let start = 0;
  let end = blocks.length;
  while (start < end && isEmpty(blocks[start])) start += 1;
  while (end > start && isEmpty(blocks[end - 1])) end -= 1;
  return blocks.slice(start, end);
}

/** The first line of an item begins with its marker, and what follows in it is set in. */
function itemLines({ blocks, marker }: Item): Block[] {
  const [first, ...rest] = blocks;
  // Margins make no empty lines between the lines of a list, as in a list that is kept.
  for (const block of blocks) closeUp(block);
  for (const block of rest) {
    if (block.kind === 'line') block.indent += 1;
  }
  if (first?.kind === 'line') {
    // The first line of an item can be the first item of another list.
    const both = marker && first.marker ? `${marker} ${first.marker}` : marker || first.marker;
    return [{ ...first, marker: both }, ...rest];
  }
  return marker || !first ? [{ ...textLine([]), marker }, ...blocks] : blocks;
}

const textLine = (runs: Run[]): Line => ({
  kind: 'line',
  gap: 0,
  runs,
  block: plainLook,
  marker: '',
  indent: 0,
});

function settleTable(table: Table, choices: Readonly<PastingChoices>): Block[] {
  const rows = table.rows
    .filter(({ length }) => length > 0)
    .map((row) => row.map((cell) => ({ ...cell, blocks: trimmed(settle(cell.blocks, choices)) })));
  return rows.length > 0 ? [{ ...table, caption: [], rows }] : [];
}

/** Each row as a line with tabs between its cells. */
function rowLines({ rows }: Table, choices: Readonly<PastingChoices>): Line[] {
  // In one line there is no place for a list, a quote or another table.
  const inLine = {
    ...choices,
    bulletedLists: false,
    numberedLists: false,
    quotes: false,
    tables: false,
  };
  const lines = rows
    .filter(({ length }) => length > 0)
    .map((row) => {
      const cells = row.map((cell) => cellRuns(cell, inLine));
      while (cells.at(-1)?.length === 0) cells.pop();
      return textLine(joined(cells, keptTab));
    });
  while (lines.at(-1)?.runs.length === 0) lines.pop();
  return lines;
}

/** The lines of a cell in one, because its row has to stay one line. */
function cellRuns({ blocks }: Cell, choices: Readonly<PastingChoices>): Run[] {
  const lines = settle(blocks, choices).flatMap((block) => {
    if (block.kind !== 'line' || isEmpty(block)) return [];
    const { marker, runs } = block;
    return [marker ? [{ text: `${marker} `, look: plainLook }, ...runs] : runs];
  });
  const runs = joined(lines, ' ').map((run) => ({ ...run }));
  // Excel fills numbers up with spaces to line them up in their column.
  const [first, last] = [runs[0], runs.at(-1)];
  if (first) first.text = first.text.replace(/^[ \u00a0]+/, '');
  if (last) last.text = last.text.replace(/(?<![ \u00a0])[ \u00a0]+$/, '');
  return runs;
}

const joined = (parts: Run[][], sign: string): Run[] =>
  parts.flatMap((runs, index) => (index > 0 ? [{ text: sign, look: plainLook }, ...runs] : runs));

class Writer {
  #choices: Readonly<PastingChoices>;
  #colors = new ColorReader();
  /** The text color and the background that most of the source has are not its formatting. */
  #usualColor: string | undefined;
  #usualHighlight: string | undefined;
  /** Outside and inside of a heading that is kept, which is bold and large by itself. */
  #layers = [new Map<Readonly<Look>, string[]>(), new Map<Readonly<Look>, string[]>()] as const;
  #fonts = new Map<string, string>();

  constructor(choices: Readonly<PastingChoices>, { colors, highlights }: Pasted) {
    this.#choices = choices;
    this.#usualColor = this.#usual(colors);
    this.#usualHighlight = this.#usual(highlights);
  }

  /** The color of most of the text, if it is a gray. A text can be all red because it is meant to. */
  #usual(counts: Pasted['colors']): string | undefined {
    const [[usual] = []] = [...counts].sort(([, one], [, other]) => other - one);
    const color = usual ? this.#colors.read(usual) : undefined;
    if (!color) return undefined;
    const { red, green, blue } = color;
    return Math.max(red, green, blue) - Math.min(red, green, blue) <= 40 ? usual : undefined;
  }

  writeBlocks(blocks: readonly Block[], parent: Node, isInList = false): void {
    let before: Block | undefined;
    for (const block of blocks) {
      const element = this.#block(block);
      const gap = before && !isInList ? gapBefore(block) : 0;
      if (gap > 0 && this.#choices.spacing) {
        element.style.marginTop = `${short(gap)}px`;
      } else if (gap > 0 && ![before, block].some((one) => isEmpty(one) || this.#hasSpace(one))) {
        parent.appendChild(this.#block(textLine([])));
      }
      parent.appendChild(element);
      before = block;
    }
  }

  /** A heading and a list that are kept bring their own space. */
  #hasSpace(block: Block | undefined): boolean {
    return block?.kind === 'list' || this.#isHeading(block);
  }

  #isHeading(block: Block | undefined): boolean {
    return this.#choices.headings && block?.kind === 'line' && (block.block?.heading ?? 0) > 0;
  }

  #block(block: Block): HTMLElement {
    if (block.kind === 'line') {
      const element = document.createElement(
        this.#isHeading(block) ? `h${block.block?.heading}` : 'div',
      );
      this.#writeLine(block, element);
      return element;
    }
    if (block.kind === 'quote') {
      const quote = document.createElement('blockquote');
      this.writeBlocks(block.blocks, quote);
      return quote;
    }
    if (block.kind === 'table') return this.#table(block);

    const list = document.createElement(block.isNumbered ? 'ol' : 'ul');
    if (list instanceof HTMLOListElement) {
      const start = block.items[0]?.number ?? 1;
      if (start !== 1) list.start = start;
      if (block.numberStyle !== '1') list.type = block.numberStyle;
    }
    let next = block.items[0]?.number ?? 1;
    for (const { blocks, number } of block.items) {
      const item = document.createElement('li');
      if (block.isNumbered && number !== next) item.value = number;
      next = number + 1;
      this.#fill(item, blocks, true);
      list.append(item);
    }
    return list;
  }

  #table({ rows }: Table): HTMLElement {
    const table = document.createElement('table');
    const body = document.createElement('tbody');
    table.append(body);
    for (const cells of rows) {
      const row = document.createElement('tr');
      body.append(row);
      for (const { blocks, columns, rows, look } of cells) {
        const cell = document.createElement('td');
        row.append(cell);
        if (columns > 1) cell.colSpan = columns;
        if (rows > 1) cell.rowSpan = rows;
        this.#fill(cell, blocks, false);
        if (blocks.length === 0) this.#styleBlock(cell, look);
      }
    }
    return table;
  }

  /** The one line of an item or cell stands in it without a block of its own. */
  #fill(element: HTMLElement, blocks: readonly Block[], isItem: boolean): void {
    const [first, ...rest] = blocks;
    if (!first) {
      element.append(document.createElement('br'));
    } else if (
      first.kind === 'line' &&
      !this.#isHeading(first) &&
      rest.every(({ kind }) => isItem && kind === 'list')
    ) {
      this.#writeLine(first, element);
      this.writeBlocks(rest, element, isItem);
    } else {
      this.writeBlocks(blocks, element, isItem);
    }
  }

  #writeLine(line: Line, element: HTMLElement): void {
    if (line.block) this.#styleBlock(element, line.block);
    if (isEmpty(line)) element.append(document.createElement('br'));
    else this.writeRuns(line, element);
  }

  #styleBlock(element: HTMLElement, { align, lineHeight }: Readonly<Look>): void {
    if (this.#choices.alignment && align) element.style.textAlign = align;
    if (this.#choices.spacing && lineHeight) element.style.lineHeight = lineHeight;
  }

  /** Runs that look the same share their elements, however the source was cut into pieces. */
  writeRuns({ runs, marker, indent, block }: Line, parent: Node): void {
    const heading = this.#choices.headings ? (block?.heading ?? 0) : 0;
    const open: { layer: string; element: Node }[] = [];
    let text = '\u00a0'.repeat(4 * indent) + marker + (marker && runs.length > 0 ? ' ' : '');
    const inside = () => open.at(-1)?.element ?? parent;
    const writeText = () => {
      if (text) inside().appendChild(document.createTextNode(text));
      text = '';
    };
    for (const run of withoutEmptyLinks(runs)) {
      const layers = this.#layersOf(run.look, heading);
      let same = 0;
      while (same < layers.length && open[same]?.layer === layers[same]) same += 1;
      if (same < open.length || same < layers.length) writeText();
      open.length = same;
      for (const layer of layers.slice(same)) {
        const element = makeLayer(layer);
        inside().appendChild(element);
        open.push({ layer, element });
      }
      text += run.text;
      if (run.picture) {
        writeText();
        inside().appendChild(makePicture(run.picture));
      }
    }
    writeText();
  }

  /** The elements around a text with this look, from the outermost on: a tag and what it says. */
  #layersOf(look: Readonly<Look>, heading: number): string[] {
    const known = this.#layers[heading ? 1 : 0];
    const layers = known.get(look) ?? this.#findLayers(look, heading);
    known.set(look, layers);
    return layers;
  }

  #findLayers(look: Readonly<Look>, heading: number): string[] {
    const choices = this.#choices;
    const layers: string[] = [];
    if (choices.links && look.href) layers.push(`a ${look.href}`);
    if (choices.bold && look.weight >= 600 && !heading) layers.push('b');
    if (choices.italic && look.isItalic) layers.push('i');
    // The line under a link belongs to the link.
    if (choices.underline && look.isUnderlined && !look.isLink) layers.push('u');
    if (choices.strikethrough && look.isStruck) layers.push('s');
    const style = this.#style(look, heading);
    if (style) layers.push(`span ${style}`);
    return layers;
  }

  #style(look: Readonly<Look>, heading: number): string {
    const { textColor, highlight, font, fontSize } = this.#choices;
    const parts: string[] = [];
    const paper = highlight ? this.#highlight(look) : undefined;
    const ink = textColor ? this.#color(look, paper !== undefined) : undefined;
    if (ink) parts.push(`color: ${ink}`);
    if (paper) parts.push(`background-color: ${paper}`);
    const names = font && look.font ? this.#font(look.font) : '';
    if (names) parts.push(`font-family: ${names}`);
    const size = fontSize && look.size ? `${short(look.size)}px` : undefined;
    if (size && size !== headingSizes[heading]) parts.push(`font-size: ${size}`);
    return parts.join('; ');
  }

  #color({ color: written, isLink }: Readonly<Look>, isOnHighlight: boolean): string | undefined {
    const color = written && written !== this.#usualColor ? this.#colors.read(written) : undefined;
    if (!color) return undefined;
    const { red, green, blue } = color;
    if (red + green + blue === 0) return undefined;
    if (isLink && blue > red && blue > green) return undefined;
    // White was meant for a dark background that is not kept.
    if (!isOnHighlight && isWhite(color)) return undefined;
    return inHex(color);
  }

  #highlight({ highlight: written }: Readonly<Look>): string | undefined {
    const color =
      written && written !== this.#usualHighlight ? this.#colors.read(written) : undefined;
    return color && !isWhite(color) ? inHex(color) : undefined;
  }

  /** Names of fonts, each checked and put in quotes again. */
  #font(written: string): string {
    let names = this.#fonts.get(written);
    if (names === undefined) {
      names = written
        .slice(0, 1_000)
        .split(',')
        .map((name) => name.trim().replace(/^(["'])(.*)\1$/, '$2'))
        .filter((name) => /^(?!-webkit-)[\p{L}\p{N}_.-][\p{L}\p{N} _.-]{0,60}$/u.test(name))
        .map((name) => (/^[a-z-]+$/.test(name) ? name : `"${name}"`))
        .join(', ');
      this.#fonts.set(written, names);
    }
    return names;
  }
}

const isWhite = ({ red, green, blue }: Color) => Math.min(red, green, blue) >= 240;
const inHex = ({ red, green, blue }: Color) =>
  `#${[red, green, blue].map((part) => part.toString(16).padStart(2, '0')).join('')}`;

/** What a browser gives the headings from 1 to 6 by itself. */
const headingSizes = [undefined, '32px', '24px', '18.72px', '16px', '13.28px', '10.72px'];

/** The space before the first line of a block, wherever in it that line is. */
function gapBefore(block: Block): number {
  const inside = firstInside(block);
  return Math.max(block.gap, inside ? gapBefore(inside) : 0);
}

function closeUp(block: Block): void {
  block.gap = 0;
  const inside = firstInside(block);
  if (inside) closeUp(inside);
}

function firstInside(block: Block): Block | undefined {
  if (block.kind === 'list') return block.items[0]?.blocks[0];
  return block.kind === 'quote' ? block.blocks[0] : undefined;
}

function makeLayer(layer: string): HTMLElement {
  const [tag = ''] = layer.split(' ', 1);
  const value = layer.slice(tag.length + 1);
  const element = document.createElement(tag);
  if (element instanceof HTMLAnchorElement) element.href = value;
  // The page's policy lets a script set a style, but not an attribute.
  else if (value) element.style.cssText = value;
  return element;
}

function makePicture({ address, alt, width, height }: Picture): HTMLImageElement {
  const picture = document.createElement('img');
  picture.src = address;
  if (alt) picture.alt = alt;
  if (width && width > 0) picture.width = width;
  if (height && height > 0) picture.height = height;
  return picture;
}

/** Takes the links off what has nothing to click on. */
function withoutEmptyLinks(runs: Run[]): Run[] {
  const kept: Run[] = [];
  let at = 0;
  while (at < runs.length) {
    const { href } = runs[at]?.look ?? plainLook;
    const start = at;
    while (at < runs.length && runs[at]?.look.href === href) at += 1;
    const link = runs.slice(start, at);
    const isEmptyLink =
      href &&
      !link.some(({ text, picture }) => picture || /[^\s\u200b-\u200d\u2060\ufeff]/.test(text));
    for (const run of link) {
      kept.push(isEmptyLink ? { ...run, look: { ...run.look, href: undefined } } : run);
    }
  }
  return kept;
}
