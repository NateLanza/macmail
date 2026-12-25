import makeSquire, { type Squire as SquireEditor } from 'squire-rte/dist/squire-raw.mjs';
import type { PastingChoices } from '../shared/pasting.ts';
import { isPictureData } from '../shared/pictures.ts';
import { textChoices, type WritingCommandName, writingCommands } from '../shared/writing.ts';
import { cleanPaste } from './cleanPaste.ts';
import { asItems, dress, forEditor, inBlocks } from './editorHtml.ts';
import type { Format } from './format.ts';
import { scopeOf } from './frameScope.ts';
import { inertPage } from './inertPage.ts';
import { isMac } from './page.ts';
import { textToHtml } from './plainText.ts';
import { isQuote } from './quotes.ts';
import { isShortcut } from './shortcuts.ts';
import { everything } from './storedText.ts';

interface Host {
  pasting(): PastingChoices;
  onChanged(): void;
  onFormat(format: Format): void;
  /** A shortcut that is not for the text alone. */
  onCommand(name: WritingCommandName): void;
  /** Files that were pasted or dropped. Those that are pictures go to `insertPictures`. */
  onFiles(files: readonly File[]): void;
  /** Keeps a picture that came inside a paste, and says under which address it is shown. */
  keepPicture(data: string): string | undefined;
}

interface ShownPicture {
  address: string;
  name: string;
  width: number;
  height: number;
}

interface History {
  canUndo: boolean;
  canRedo: boolean;
}

type PasteKind = 'as-set' | 'plain' | 'formatted';

/** In pixels. */
const indentStep = 40;
const widestPicture = 640;

const tags = { bold: 'B', italic: 'I', underline: 'U', strikethrough: 'S' } as const;
/** The styles that Squire keeps in elements of these classes. */
const spans = {
  font: ['font', 'font-family', 'fontFamily', textChoices.fonts],
  size: ['size', 'font-size', 'fontSize', textChoices.sizes],
  color: ['color', 'color', 'color', textChoices.colors],
  highlight: ['highlight', 'background-color', 'backgroundColor', textChoices.highlights],
} as const;
type SpanName = keyof typeof spans;

/** The shortcuts of Squire that would do something other than the menus say. */
const unwanted = [
  'Shift-5',
  'Shift-6',
  'Shift-7',
  'Shift-8',
  'Shift-9',
  'd',
  '[',
  ']',
  'b',
  'i',
  'u',
];

/**
 * The text of the message, in a frame where no script runs. Squire works on it from here. What
 * gets into the text from outside passes `cleanPaste` first, also when Squire itself takes it.
 */
export class TextEditor {
  readonly root: HTMLElement;
  readonly #page: Document;
  readonly #window: Window;
  readonly #host: Host;
  readonly #squire: SquireEditor & { begin(content: Node): void };
  /** What Squire is about to put into the text, which is clean already. */
  #ready: DocumentFragment | undefined;
  #nextPaste: PasteKind = 'as-set';
  #history: History = { canUndo: false, canRedo: false };

  constructor(frame: HTMLIFrameElement, host: Host) {
    const page = frame.contentDocument;
    const root = page?.getElementById('text');
    if (!page?.defaultView || !root) throw new Error('The frame has no text');
    this.root = root;
    this.#page = page;
    this.#window = page.defaultView;
    this.#host = host;
    root.role = 'textbox';
    root.ariaLabel = 'Message text';
    root.ariaMultiLine = 'true';
    this.#squire = this.#makeEditor();
    this.#listen();
  }

  /** Replaces the whole text. This is not a change, and cannot be undone. */
  load(content: DocumentFragment): void {
    this.#squire.begin(this.#page.adoptNode(inBlocks(forEditor(content))));
    this.#window.scrollTo(0, 0);
    this.#tellFormat();
  }

  /** For a change that the user has asked for elsewhere in the window. It can be undone. */
  change(work: (root: HTMLElement) => void): void {
    this.#squire.saveUndoState();
    work(this.root);
  }

  focus(): void {
    this.#window.focus();
    this.#squire.focus();
  }

  run(name: WritingCommandName, value = ''): void {
    const squire = this.#squire;
    switch (name) {
      case 'undo':
        squire.undo();
        break;
      case 'redo':
        squire.redo();
        break;
      case 'bold':
      case 'italic':
      case 'underline':
      case 'strikethrough': {
        const tag = { tag: tags[name] };
        if (squire.hasFormat(tag.tag)) squire.changeFormat(null, tag);
        else squire.changeFormat(tag, null);
        break;
      }
      case 'font':
      case 'size':
      case 'color':
      case 'highlight': {
        const [className, style] = spans[name];
        const add = { class: className, style: `${style}: ${value}` };
        const remove = { tag: 'SPAN', attributes: { class: className } };
        squire.changeFormat(value ? { tag: 'SPAN', attributes: add } : null, remove);
        break;
      }
      case 'align-left':
      case 'align-center':
      case 'align-right':
        squire.setTextAlignment(name.slice('align-'.length));
        break;
      case 'bulleted':
        if (this.#nearest('UL, OL')?.nodeName === 'UL') squire.removeList();
        else squire.makeUnorderedList();
        break;
      case 'numbered':
        if (this.#nearest('UL, OL')?.nodeName === 'OL') squire.removeList();
        else squire.makeOrderedList();
        break;
      case 'indent':
        if (this.#nearest('UL, OL')) squire.increaseListLevel();
        else this.#moveIn(indentStep);
        break;
      case 'outdent':
        if (this.#nearest('UL, OL')) squire.decreaseListLevel();
        else this.#moveIn(-indentStep);
        break;
      case 'quote':
        if (this.#nearest('BLOCKQUOTE')) squire.decreaseQuoteLevel();
        else squire.increaseQuoteLevel();
        break;
      case 'link':
        this.#link(value);
        break;
      case 'clear':
        squire.removeAllFormatting();
        squire.forEachBlock((block) => {
          if (block.closest('[data-quote]')) return;
          block.removeAttribute('style');
          block.removeAttribute('class');
        }, true);
        squire.focus();
        break;
      default:
        return;
    }
    this.#tellFormat();
  }

  /** To be followed by a paste. */
  pasteNext(kind: PasteKind): void {
    this.#nextPaste = kind;
    this.focus();
  }

  insertPictures(pictures: readonly ShownPicture[]): void {
    const content = inertPage.createDocumentFragment();
    for (const { address, name, width, height } of pictures) {
      const picture = inertPage.createElement('img');
      picture.setAttribute('src', address);
      picture.setAttribute('alt', name);
      // As it is, or as wide as a mail is on most screens.
      const part = Math.min(1, widestPicture / width);
      picture.setAttribute('width', String(Math.round(width * part)));
      picture.setAttribute('height', String(Math.round(height * part)));
      content.append(picture);
    }
    this.#insert(content);
  }

  #makeEditor() {
    const { Squire, removeZWS } = makeSquire(scopeOf(this.#page));
    const page = this.#page;

    class Editor extends Squire {
      /** Puts a text into the editor as if it had always been there. */
      begin(content: Node): void {
        // Its handles would be a part of the text.
        this._imageResizer.destroy();
        this._ignoreChange = true;
        this._root.replaceChildren(content);
        if (!this._root.firstElementChild) this._root.append(this.createDefaultBlock());
        this._undoIndex = -1;
        this._undoStack.length = 0;
        this._undoStackLength = 0;
        this._isInUndoState = false;
        const range = page.createRange();
        range.setStart(this._root.firstElementChild ?? this._root, 0);
        this.saveUndoState(range);
        this.setSelection(range);
        this._updatePath(range, true);
      }

      /** Squire would take these signs, and what is around them, out of the quotes too. */
      protected override _removeZWS(): void {
        if (!this._mayHaveZWS) return;
        for (const child of this._root.children) if (!isQuote(child)) removeZWS(child);
        this._mayHaveZWS = false;
      }

      /** For undo. Squire would add line breaks to the empty parts of a quote. */
      protected override _setRawHTML(html: string): this {
        this._root.innerHTML = html;
        if (!this._root.firstElementChild) this._root.append(this.createDefaultBlock());
        this._ignoreChange = true;
        return this;
      }
    }

    const editor = new Editor(this.root, {
      addLinks: false,
      // Each step back is the whole text. Of a long one there are fewer.
      undo: { documentSizeThreshold: 100_000, undoLimit: 100 },
      tagAttributes: {},
      sanitizeToDOMFragment: (html) => {
        const ready = this.#ready ?? this.#prepare(html, this.#host.pasting());
        this.#ready = undefined;
        return ready;
      },
      didError: (error) => reportError(error),
    });
    return editor;
  }

  #listen(): void {
    const squire = this.#squire;
    // Pasting is done here, from the clipboard to the text.
    squire.removeEventListener('paste');
    for (const key of unwanted) squire.setKeyHandler(`${isMac ? 'Meta' : 'Ctrl'}-${key}`, () => {});
    // They move through the text, as in every other window, and not to its ends.
    for (const key of ['PageUp', 'PageDown']) squire.setKeyHandler(key, () => {});
    squire.addEventListener('input', () => {
      this.#host.onChanged();
      this.#tellFormat();
      requestAnimationFrame(() => this.#showCursor());
    });
    for (const type of ['pathChange', 'select', 'cursor']) {
      squire.addEventListener(type, () => this.#tellFormat());
    }
    squire.addEventListener('undoStateChange', (event) => {
      this.#history = (event as CustomEvent<History>).detail;
      this.#tellFormat();
    });
    const page = this.#page;
    page.addEventListener('keydown', (event) => this.#pressed(event), true);
    page.addEventListener('paste', (event) => this.#pasted(event), true);
    page.addEventListener('dragover', (event) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    });
    page.addEventListener('drop', (event) => this.#dropped(event), true);
    // The user puts the cursor into a link, and never follows it here.
    for (const type of ['click', 'auxclick']) {
      page.addEventListener(type, (event) => event.preventDefault(), true);
    }
  }

  #pressed(event: KeyboardEvent): void {
    if (event.isComposing) return;
    const isTab = event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey;
    const inList = isTab && this.#nearest('UL, OL') !== null;
    const command = writingCommands.find(
      (one) => 'shortcut' in one && isShortcut(event, one.shortcut, isMac),
    );
    if (inList) this.run(event.shiftKey ? 'outdent' : 'indent');
    else if (command) this.#host.onCommand(command.name);
    else {
      // Squire makes nothing of it outside of a list, and then it leads to the next control.
      if (isTab) event.stopImmediatePropagation();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  #pasted(event: ClipboardEvent): void {
    event.preventDefault();
    event.stopImmediatePropagation();
    const kind = this.#nextPaste;
    this.#nextPaste = 'as-set';
    const data = event.clipboardData;
    if (!data) return;
    const html = data.getData('text/html');
    const text = data.getData('text/plain');
    if (kind === 'plain') {
      this.#insert(this.#prepare(text ? asLine(text) : html, noFormatting));
      return;
    }
    const choices = kind === 'formatted' ? everything : this.#host.pasting();
    const content = html ? this.#prepare(html, choices) : undefined;
    // A copied picture often comes with HTML that only says where it was.
    if (content && hasSomething(content)) this.#insert(content);
    else if (data.files.length > 0) this.#host.onFiles([...data.files]);
    else if (text) this.#insert(this.#prepare(asLine(text), choices));
  }

  /** What is not a file is moved by Squire, which asks `#prepare` for what it puts in. */
  #dropped(event: DragEvent): void {
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const place = this.#page.caretPositionFromPoint(event.clientX, event.clientY);
    if (place && this.root.contains(place.offsetNode)) {
      const range = this.#page.createRange();
      range.setStart(place.offsetNode, place.offset);
      this.#squire.setSelection(range);
    }
    this.#host.onFiles(files);
  }

  /** The only way from the HTML of another program, or of another place in the text, into it. */
  #prepare(html: string, choices: PastingChoices): DocumentFragment {
    if (!html) return this.#page.createDocumentFragment();
    const cleaned = cleanPaste(html, choices);
    for (const picture of cleaned.querySelectorAll('img')) {
      const data = picture.getAttribute('src') ?? '';
      const address = isPictureData(data) ? this.#host.keepPicture(data) : undefined;
      if (address) picture.setAttribute('src', address);
      else picture.remove();
    }
    const content = forEditor(cleaned);
    const list = this.#nearest('UL, OL');
    if (list && !list.closest('[data-quote]')) asItems(content, list.localName);
    dress(content, this.#look());
    return this.#page.adoptNode(content);
  }

  #insert(content: DocumentFragment): void {
    this.focus();
    this.#ready = this.#page.adoptNode(content);
    this.#squire.insertHTML('ready', true);
  }

  /** What the text at the cursor looks like, as empty elements. */
  #look(): HTMLElement[] {
    const look: HTMLElement[] = [];
    let node: Node | null = this.#squire.getSelection().startContainer;
    for (; node && node !== this.root; node = node.parentNode) {
      if (/^(?:B|I|U|S|SPAN)$/.test(node.nodeName)) {
        look.unshift(node.cloneNode(false) as HTMLElement);
      }
    }
    return look;
  }

  #link(address: string): void {
    const squire = this.#squire;
    const link = this.#nearest('A');
    if (link && squire.getSelection().collapsed) {
      const range = this.#page.createRange();
      range.selectNodeContents(link);
      squire.setSelection(range);
    }
    if (address) squire.makeLink(address);
    else squire.removeLink();
  }

  #moveIn(step: number): void {
    this.#squire.forEachBlock((block) => {
      const left = (Number.parseFloat(block.style.marginLeft) || 0) + step;
      block.style.marginLeft = left > 0 ? `${left}px` : '';
      if (!block.getAttribute('style')) block.removeAttribute('style');
    }, true);
    this.#squire.focus();
  }

  /** The closest of these elements around the selection. */
  #nearest(selector: string): HTMLElement | null {
    const { commonAncestorContainer: node } = this.#squire.getSelection();
    const element = (node.nodeType === 1 ? node : node.parentElement) as Element | null;
    const found = element?.closest<HTMLElement>(selector);
    return found && this.root.contains(found) ? found : null;
  }

  #tellFormat(): void {
    const squire = this.#squire;
    const info = squire.getFontInfo();
    const style = (name: SpanName): string => {
      const [, , key, choices] = spans[name];
      const value = info[key] ?? '';
      return choices.find((one) => written(one.value) === value)?.value ?? value;
    };
    let align: Format['align'] = 'left';
    squire.forEachBlock((block) => {
      const { textAlign } = block.style;
      if (textAlign === 'center' || textAlign === 'right') align = textAlign;
      return true;
    }, false);
    const list = this.#nearest('UL, OL')?.nodeName;
    this.#host.onFormat({
      bold: squire.hasFormat('B'),
      italic: squire.hasFormat('I'),
      underline: squire.hasFormat('U'),
      strikethrough: squire.hasFormat('S'),
      font: style('font'),
      size: style('size'),
      color: style('color'),
      highlight: style('highlight'),
      align,
      list: list === 'UL' ? 'bulleted' : list === 'OL' ? 'numbered' : null,
      isQuote: this.#nearest('BLOCKQUOTE') !== null,
      link: this.#nearest('A')?.getAttribute('href') ?? '',
      ...this.#history,
    });
  }

  /** Squire makes new lines by itself, so the browser does not follow the cursor to them. */
  #showCursor(): void {
    const range = this.#squire.getSelection();
    const node = range.startContainer;
    const element = (node.nodeType === 1 ? node : node.parentElement) as Element | null;
    const { bottom, top } = range.getClientRects()[0] ?? element?.getBoundingClientRect() ?? {};
    if (bottom === undefined || top === undefined) return;
    const { innerHeight } = this.#window;
    if (bottom > innerHeight - 12) this.#window.scrollBy(0, bottom - innerHeight + 24);
    else if (top < 0) this.#window.scrollBy(0, top - 12);
  }
}

const noFormatting = Object.fromEntries(
  Object.keys(everything).map((kind) => [kind, false]),
) as unknown as PastingChoices;

/** In an element that stands in a line, so that one line of text goes into the line at the cursor. */
const asLine = (text: string) =>
  textToHtml(text)
    .replace(/^<div/, '<span')
    .replace(/<\/div>$/, '</span>');

const hasSomething = (content: DocumentFragment) =>
  content.querySelector('img') !== null || Boolean(content.textContent?.trim());

/** A color as the browser writes it. */
function written(value: string): string {
  const [, red = '', green = '', blue = ''] = /^#(..)(..)(..)$/.exec(value) ?? [];
  if (!red) return value;
  return `rgb(${[red, green, blue].map((part) => Number.parseInt(part, 16)).join(', ')})`;
}
