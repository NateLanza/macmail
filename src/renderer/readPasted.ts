/** Reads copied HTML into lines, lists, quotes and tables, whatever elements it was made of. */
import { isPictureData } from '../shared/pictures.ts';
import { outsideLink } from './cleanHtml.ts';
import {
  isNumbering,
  type NumberStyle,
  numberStyle,
  readMarker,
  writeNumber,
} from './listNumbers.ts';
import { type Look, PastedStyles, plainLook, styleName } from './pastedStyles.ts';

export interface Picture {
  address: string;
  alt: string;
  width: number | undefined;
  height: number | undefined;
}

/** A piece of a line that looks the same all over: a text or a picture. */
export interface Run {
  text: string;
  look: Readonly<Look>;
  picture?: Picture;
}

/** Without runs it is an empty line that the source has. */
export interface Line {
  kind: 'line';
  /** The space before it that a margin of the source asks for, in pixels. */
  gap: number;
  runs: Run[];
  /** The look of the block it is in. Undefined when no block of the source ends the line. */
  block: Readonly<Look> | undefined;
  /** For a line that was the item of a list: its number or bullet, and how far it is set in. */
  marker: string;
  indent: number;
}

export interface Item {
  blocks: Block[];
  /** What the reader saw in front of it, such as `iv.`. */
  marker: string;
  number: number;
}

export interface List {
  kind: 'list';
  gap: number;
  isNumbered: boolean;
  numberStyle: NumberStyle;
  items: Item[];
}

export interface Quote {
  kind: 'quote';
  gap: number;
  blocks: Block[];
}

export interface Cell {
  blocks: Block[];
  look: Readonly<Look>;
  columns: number;
  rows: number;
  /** The space that a margin asks for after the last line. */
  gapAfter: number;
}

export interface Table {
  kind: 'table';
  gap: number;
  caption: Block[];
  rows: Cell[][];
}

export type Block = Line | List | Quote | Table;

export interface Pasted {
  blocks: Block[];
  /** How many characters have each color and each highlight. */
  colors: Map<string | undefined, number>;
  highlights: Map<string | undefined, number>;
}

/** What a reader does not see, or sees as something else than text. */
const unseen = new Set(
  (
    'annotation annotation-xml applet area audio base button canvas datalist embed frame frameset ' +
    'head iframe input link map meta meter noembed noframes noscript object optgroup option param ' +
    'portal progress rp script select style svg template textarea title video xml'
  ).split(' '),
);

/** Lists, quotes and tables inside each other. What is deeper stays as lines. */
const mostNesting = 50;

/** An open list, table, quote, item or cell. Lines go into its blocks. */
interface Frame {
  blocks: Block[];
  list?: List;
  table?: Table;
  /** In a list: the number of the next item, and the step to the one after it. */
  next: number;
  step: number;
  /** The lists that Word's paragraphs have opened here, from the outermost on. */
  word: { level: number; id: string; list: List }[];
}

interface Entered {
  look: Readonly<Look>;
  leave?: () => void;
}

export function readPasted(html: string, keepsPictures: boolean): Pasted {
  // It has no window, so it loads and runs nothing.
  const source = document.implementation.createHTMLDocument();
  const longest = 400 + html.length / 5_000;
  if (!parseInto(source, withQuietStyles(withPlainFormatting(html)), longest)) {
    parseInto(source, withoutTags(html), Number.POSITIVE_INFINITY);
  }
  return new Reader(new PastedStyles(source), keepsPictures).read(source.documentElement);
}

/**
 * The browser's parser reads 2 MB of a spreadsheet in 60 milliseconds, but a few thousand tags that
 * were made for it can keep it busy for minutes. So this goes piece by piece, which `DOMParser`
 * cannot, and gives up after so many milliseconds. Then it is false.
 */
function parseInto(source: Document, html: string, longest: number): boolean {
  const start = performance.now();
  source.open();
  for (let at = 0; at < html.length; at += 2_000) {
    if (performance.now() - start > longest) return false;
    source.write(html.slice(at, at + 2_000));
  }
  source.close();
  return true;
}

const formatting = 'b|big|code|em|font|i|nobr|s|small|strike|strong|tt|u';
const formattingTag = new RegExp(`(</?)(${formatting})(?=[\\s/>])`, 'gi');
const formattingWithAttributes = new RegExp(`<(?:${formatting})[\\s/]+[^\\s/>]`, 'gi');
const newName = 'pasted-';

/**
 * A browser opens formatting that was not closed again in every paragraph that follows, so that
 * 10 KB can become millions of elements. It does not do that for elements that it does not know.
 * Where all tags are closed, the new names change nothing.
 */
function withPlainFormatting(html: string): string {
  const count = html.match(formattingWithAttributes)?.length ?? 0;
  return count > 50 ? html.replace(formattingTag, `$1${newName}$2`) : html;
}

/**
 * The page's policy forbids `style` attributes. In a document without a window they do nothing, but
 * the browser still complains about each of them, and for a spreadsheet that takes seconds. So they
 * get a name that means nothing to it.
 */
const withQuietStyles = (html: string) =>
  html.replace(/(<[a-z][^<>]*?[\s"'/])style(?=\s*=)/gi, `$1${styleName}`);

/** What is left of a source that cannot be parsed in time: its text and its lines. */
function withoutTags(html: string): string {
  return html.replace(/<\/?([a-z][^\s/>]*)[^<>]*>?/gi, (tag, name: string) => {
    // What is inside these is no text. Inside a title nothing counts as a tag either.
    if (/^(?:script|style|title)$/i.test(name))
      return tag.startsWith('</') ? '</title>' : '<title>';
    if (/^t[dh]$/i.test(name)) return ' ';
    return /^(?:blockquote|br|div|h[1-6]|li|p|table|tr)$/i.test(name) ? '<br>' : '';
  });
}

class Reader {
  #styles: PastedStyles;
  #keepsPictures: boolean;
  #pasted: Pasted = { blocks: [], colors: new Map(), highlights: new Map() };
  #frames: Frame[] = [frame(this.#pasted.blocks)];
  #line: Line | undefined;
  /** The spaces since the last text. They count only when more text follows. */
  #spaces: { kept: string; isFolded: boolean; look: Readonly<Look> } = noSpaces;
  /** The space that the margins since the last line ask for. */
  #gap = 0;
  /** The number or bullet that Word wrote into the paragraph that is being read. */
  #wordMarker = '';
  /** The block that lines are in. */
  #block: Readonly<Look> | undefined;

  constructor(styles: PastedStyles, keepsPictures: boolean) {
    this.#styles = styles;
    this.#keepsPictures = keepsPictures;
  }

  /** Goes through the elements without calling itself, so that no depth is too much. */
  read(root: Element): Pasted {
    const open: { next: Node | null; look: Readonly<Look>; leave?: (() => void) | undefined }[] = [
      { next: root, look: plainLook },
    ];
    for (let top = open.at(-1); top; top = open.at(-1)) {
      const node = top.next;
      if (!node) {
        top.leave?.();
        open.pop();
        continue;
      }
      top.next = node === root ? null : node.nextSibling;
      if (node instanceof Text) {
        if (!top.look.isHidden) this.#addText(node.data, top.look);
      } else if (node instanceof Element) {
        const entered = this.#enter(node, top.look);
        if (entered) open.push({ next: node.firstChild, look: entered.look, leave: entered.leave });
      }
    }
    this.#endLine(true);
    return this.#pasted;
  }

  /** Undefined when nothing inside the element is to be read. */
  #enter(element: Element, parent: Readonly<Look>): Entered | undefined {
    const tag = element.localName.replace(newName, '');
    if (unseen.has(tag) || isCheckBox(element)) return undefined;
    const style = this.#styles.of(element, tag, parent);
    if (!style) return undefined;
    const { box } = style;
    let { look } = style;
    if (box.wordList === 'ignore') {
      this.#addWordMarker(element.textContent, look);
      return undefined;
    }
    // Something inside it can be visible again.
    if (look.isHidden) return { look };
    if (tag === 'br') this.#breakLine();
    if (tag === 'img') this.#addPicture(element, look);
    if (tag === 'a' && element.hasAttribute('href')) {
      look = { ...look, isLink: true, href: outsideLink(element.getAttribute('href') ?? '') };
    }
    if (tag === 'q') {
      this.#addText('“', look);
      return { look, leave: () => this.#addText('”', look) };
    }

    const nested = this.#nest(element, tag, look, box.wordList);
    if (!box.isBlock && !nested) return { look };
    if (!nested) this.#endLine();
    const around = this.#block;
    this.#block = look;
    this.#gap = Math.max(this.#gap, box.top);
    return {
      look,
      leave: () => {
        this.#endLine();
        this.#gap = Math.max(this.#gap, box.bottom);
        nested?.();
        this.#block = around;
      },
    };
  }

  /**
   * Opens a list, item, quote, table, row or cell, and gives back what closes it. Undefined for
   * every other element.
   */
  #nest(
    element: Element,
    tag: string,
    look: Readonly<Look>,
    wordList: string,
  ): (() => void) | undefined {
    const { table } = this.#top();
    if (tag === 'tr' && table) {
      this.#endLine();
      table.rows.push([]);
      return () => {};
    }
    if (this.#frames.length > mostNesting) return undefined;
    if (/^(?:ul|ol|menu|dir)$/.test(tag)) return this.#openList(element, tag, look);
    if (tag === 'li') return this.#openItem(element, look);
    if (tag === 'table') return this.#openTable();
    if ((tag === 'td' || tag === 'th') && table) return this.#openCell(element, table, look);
    if (tag === 'blockquote') {
      this.#endLine();
      const quote: Quote = { kind: 'quote', gap: 0, blocks: [] };
      this.#add(quote);
      return this.#open(frame(quote.blocks));
    }
    // A heading that Word numbers stays a heading.
    return look.heading === 0 ? this.#openWordParagraph(element, wordList) : undefined;
  }

  #open(inside: Frame): () => void {
    this.#frames.push(inside);
    return () => void this.#frames.pop();
  }

  #openList(element: Element, tag: string, look: Readonly<Look>): () => void {
    this.#endLine();
    const { list: outer } = this.#top();
    // Without an item before it, a list that is directly in a list has nothing to be inside of.
    const list = outer?.items.length === 0 ? outer : this.#addList(look, tag);
    const isReversed = element.hasAttribute('reversed');
    const items = isReversed ? [...element.children].filter((one) => one.localName === 'li') : [];
    return this.#open({
      ...frame([]),
      list,
      next: integer(element, 'start') ?? (isReversed ? items.length : 1),
      step: isReversed ? -1 : 1,
    });
  }

  #openItem(element: Element, look: Readonly<Look>): () => void {
    this.#endLine();
    const top = this.#top();
    const item: Item = { blocks: [], marker: '•', number: 0 };
    if (top.list) {
      const { list } = top;
      // Some programs give the kind of the list to its items only.
      if (list.items.length === 0) Object.assign(list, kindOf(look, list.isNumbered));
      item.number = integer(element, 'value') ?? top.next;
      top.next = item.number + top.step;
      if (list.isNumbered) {
        const number = writeNumber(item.number, numberStyle(look.listStyle));
        item.marker = look.listStyle === 'none' ? '' : `${number}.`;
      }
      list.items.push(item);
    } else {
      // A part of a list can come without the list itself.
      const last = top.blocks.at(-1);
      const isGoingOn = last?.kind === 'list' && !last.isNumbered;
      (isGoingOn ? last : this.#addList(plainLook, 'ul')).items.push(item);
    }
    return this.#open(frame(item.blocks));
  }

  #openTable(): () => void {
    this.#endLine();
    const table: Table = { kind: 'table', gap: 0, caption: [], rows: [] };
    this.#add(table);
    const close = this.#open({ ...frame(table.caption), table });
    return () => {
      close();
      this.#gap = isLayout(table) ? (table.rows.at(-1)?.at(-1)?.gapAfter ?? 0) : 0;
    };
  }

  #openCell(element: Element, table: Table, look: Readonly<Look>): () => void {
    this.#endLine();
    const cell: Cell = {
      blocks: [],
      look,
      columns: Math.min(integer(element, 'colspan') ?? 1, 1_000),
      rows: Math.min(integer(element, 'rowspan') ?? 1, 10_000),
      gapAfter: 0,
    };
    table.rows.at(-1)?.push(cell);
    const close = this.#open(frame(cell.blocks));
    this.#gap = 0;
    return () => {
      close();
      cell.gapAfter = this.#gap;
      this.#gap = 0;
    };
  }

  /** Word writes the item of a list as a paragraph that names its list and its level. */
  #openWordParagraph(element: Element, wordList: string): (() => void) | undefined {
    const [, id, level, use = ''] = /^(l\d+) level(\d)(.*)$/.exec(wordList) ?? [];
    if (id) {
      this.#endLine();
      const item: Item = { blocks: [], marker: '', number: 0 };
      const close = this.#open(frame(item.blocks));
      return () => {
        close();
        this.#addWordItem(item, id + use, Number(level));
      };
    }
    // Without them, it can be one more paragraph of the item before it.
    if (!/^MsoListParagraph/.test(element.className)) return undefined;
    const item = this.#openWordLists().at(-1)?.list.items.at(-1);
    if (!item) return undefined;
    this.#endLine();
    return this.#open(frame(item.blocks));
  }

  #top(): Frame {
    return this.#frames.at(-1) ?? frame(this.#pasted.blocks);
  }

  #add(block: Block): void {
    block.gap = this.#gap;
    this.#gap = 0;
    const { list, blocks } = this.#top();
    if (!list) {
      blocks.push(block);
      return;
    }
    // Something directly in a list belongs to the item before it.
    if (list.items.length === 0) list.items.push({ blocks: [], marker: '', number: 0 });
    list.items.at(-1)?.blocks.push(block);
  }

  #addList(look: Readonly<Look>, tag: string): List {
    const list: List = { kind: 'list', gap: 0, ...kindOf(look, tag === 'ol'), items: [] };
    this.#add(list);
    return list;
  }

  /** The marker stands in the paragraph itself. In a heading it stays a part of the text. */
  #addWordMarker(text: string, look: Readonly<Look>): void {
    const marker = text.trim().slice(0, 40);
    if (look.heading > 0) this.#addText(`${marker} `, look);
    else this.#wordMarker = marker;
  }

  /** Word's lists that are still open where the next line goes. Any other line ends them. */
  #openWordLists(): Frame['word'] {
    const top = this.#top();
    if (top.blocks.at(-1) !== top.word[0]?.list) top.word = [];
    return top.word;
  }

  /** Puts a paragraph of Word that is the item of a list where it belongs. */
  #addWordItem(item: Item, id: string, level: number): void {
    const marker = this.#wordMarker;
    this.#wordMarker = '';
    const open = this.#openWordLists();
    // After a jump over a level, coming back by one step goes on in the same list.
    let deeper: (typeof open)[number] | undefined;
    while ((open.at(-1)?.level ?? 0) > level) deeper = open.pop();
    const same = open.at(-1)?.level === level ? open.pop() : deeper && { ...deeper, level };
    const read = readMarker(marker, same?.list.numberStyle);
    item.marker = read ? marker : '•';
    item.number = read?.number ?? 0;
    if (same && same.id === id && same.list.isNumbered === (read !== undefined)) {
      same.list.items.push(item);
      open.push(same);
      return;
    }
    const list: List = {
      kind: 'list',
      gap: 0,
      isNumbered: read !== undefined,
      numberStyle: read?.style ?? '1',
      items: [item],
    };
    const outer = open.at(-1)?.list.items.at(-1);
    (outer?.blocks ?? this.#top().blocks).push(list);
    open.push({ level, id, list });
  }

  #addText(data: string, look: Readonly<Look>): void {
    if (look.isFiller) {
      for (const [, spaces, words = ''] of data.matchAll(/([ \u00a0]+)|([^ \u00a0]+)/g)) {
        if (spaces) this.#addSpaces(' '.repeat(spaces.length), look);
        else this.#addFolded(words, look);
      }
    } else if (look.space === 'fold') {
      this.#addFolded(data, look);
    } else {
      const lines = data.split(/\r\n|[\r\n]/);
      lines.forEach((line, index) => {
        if (index > 0) this.#breakLine();
        if (look.space === 'lines') this.#addFolded(line, look);
        else this.#addKept(line, look);
      });
    }
  }

  #addFolded(data: string, look: Readonly<Look>): void {
    const text = data.replace(/[ \t\r\n\f]+/g, ' ');
    if (text.startsWith(' ')) this.#addSpaces('', look);
    const words = text.trim() === text ? text : text.replace(/^ | $/g, '');
    if (!words) return;
    this.#append({ text: words, look });
    if (text.endsWith(' ')) this.#addSpaces('', look);
  }

  #addKept(data: string, look: Readonly<Look>): void {
    for (const [, spaces, words] of data.matchAll(/([ \t]+)|([^ \t]+)/g)) {
      if (spaces) this.#addSpaces(spaces, look);
      if (words) this.#append({ text: words, look });
    }
  }

  /** Spaces that are kept, or a space that is folded together with those beside it. */
  #addSpaces(kept: string, look: Readonly<Look>): void {
    const before = this.#spaces;
    this.#spaces = {
      kept: before.kept + kept,
      isFolded: before.isFolded || !kept,
      look: before === noSpaces ? look : before.look,
    };
  }

  #addPicture(element: Element, look: Readonly<Look>): void {
    const address = element.getAttribute('src')?.trim() ?? '';
    if (!this.#keepsPictures || !isPictureData(address)) return;
    const picture: Picture = {
      address,
      alt: element.getAttribute('alt') ?? '',
      width: integer(element, 'width'),
      height: integer(element, 'height'),
    };
    this.#append({ text: '', look, picture });
  }

  #append(run: Run): void {
    this.#line ??= this.#startLine();
    const { runs } = this.#line;
    const spaces = { text: this.#takeSpaces(runs.length === 0), look: this.#spaces.look };
    this.#spaces = noSpaces;
    for (const one of spaces.text ? [spaces, run] : [run]) {
      const last = runs.at(-1);
      if (last?.look === one.look && !last.picture && !run.picture) last.text += one.text;
      else runs.push({ ...one });
    }

    const { look } = run;
    if (look.isLink) return;
    const { colors, highlights } = this.#pasted;
    colors.set(look.color, (colors.get(look.color) ?? 0) + run.text.length);
    highlights.set(look.highlight, (highlights.get(look.highlight) ?? 0) + run.text.length);
  }

  /** The spaces before a text, written so that no browser folds those that have to stay. */
  #takeSpaces(isAtStart: boolean): string {
    const { kept, isFolded } = this.#spaces;
    if (!kept) return isFolded && !isAtStart ? ' ' : '';
    if (kept.includes('\t')) return kept.replaceAll(' ', '\u00a0').replaceAll('\t', keptTab);
    const count = kept.length + (isFolded && !isAtStart ? 1 : 0);
    if (count === 1) return isAtStart ? '\u00a0' : ' ';
    return `${'\u00a0'.repeat(count - 1)} `;
  }

  #startLine(): Line {
    const line: Line = {
      kind: 'line',
      gap: 0,
      runs: [],
      block: this.#block,
      marker: '',
      indent: 0,
    };
    this.#add(line);
    return line;
  }

  #breakLine(): void {
    this.#line ??= this.#startLine();
    this.#endLine();
  }

  #endLine(isAtEnd = false): void {
    const line = this.#line;
    // At the end of a piece of a line, a space goes before what stands behind the cursor.
    if (line && isAtEnd && !line.block && this.#spaces.kept) {
      const last = line.runs.at(-1);
      if (last) last.text += '\u00a0'.repeat(this.#spaces.kept.length);
    }
    this.#line = undefined;
    this.#spaces = noSpaces;
    // Programs write an empty line as one with a space that is not folded.
    if (line?.runs.every(({ text, picture }) => !picture && !/[^ \t\u00a0]/.test(text))) {
      line.runs = [];
    }
  }
}

const noSpaces = { kept: '', isFolded: false, look: plainLook };

/** How the items of a list are marked. The tag of the list decides where its style does not. */
const kindOf = ({ listStyle }: Readonly<Look>, isNumbered: boolean) => ({
  isNumbered: isNumbering(listStyle) ?? isNumbered,
  numberStyle: numberStyle(listStyle),
});

const frame = (blocks: Block[]): Frame => ({ blocks, next: 1, step: 1, word: [] });

/**
 * A tab between two spaces that are not folded. A mail program folds a lone tab into a space, and
 * the editor takes it away beside a link. Between these, a gap stays to be seen.
 */
export const keptTab = '\u00a0\t\u00a0';

/** Whether a table only puts things below each other. */
export const isLayout = ({ rows }: Table) => rows.every(({ length }) => length <= 1);

function integer(element: Element, name: string): number | undefined {
  const [digits] = /^\s*[+-]?\d{1,7}/.exec(element.getAttribute(name) ?? '') ?? [];
  return digits === undefined ? undefined : Number(digits);
}

const isCheckBox = (element: Element) =>
  element.localName === 'img' && element.getAttribute('aria-roledescription') === 'checkbox';
