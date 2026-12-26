/** Finds what the elements of copied HTML look like, as far as pasting can keep it. */
import { cleanCss } from './cleanCss.ts';

/** What an element hands on to what is inside it. */
export interface Look {
  weight: number;
  isItalic: boolean;
  isUnderlined: boolean;
  isStruck: boolean;
  /** Colors and fonts are as they were written. Undefined when the source does not say. */
  color: string | undefined;
  highlight: string | undefined;
  font: string | undefined;
  /** In pixels. */
  size: number | undefined;
  /** A number stands for so many times the size of the text. */
  lineHeight: string | undefined;
  align: 'right' | 'center' | 'justify' | undefined;
  /** What happens to spaces and line breaks. `lines` folds the spaces and keeps the breaks. */
  space: 'fold' | 'keep' | 'lines';
  listStyle: string;
  isHidden: boolean;
  /** The spaces in it are there only so that a browser does not fold them. */
  isFiller: boolean;
  /** 1 to 6, or 0. */
  heading: number;
  isLink: boolean;
  /** Where the link leads, if it may lead there. */
  href: string | undefined;
}

/** What concerns the element alone. */
export interface Box {
  isBlock: boolean;
  /** The space above and below a paragraph or heading, in pixels. 0 for everything else. */
  top: number;
  bottom: number;
  /** Word's `mso-list`, such as `l0 level1 lfo1` for an item and `ignore` for its marker. */
  wordList: string;
}

export const plainLook: Readonly<Look> = {
  weight: 400,
  isItalic: false,
  isUnderlined: false,
  isStruck: false,
  color: undefined,
  highlight: undefined,
  font: undefined,
  size: undefined,
  lineHeight: undefined,
  align: undefined,
  space: 'fold',
  listStyle: 'disc',
  isHidden: false,
  isFiller: false,
  heading: 0,
  isLink: false,
  href: undefined,
};

const properties = [
  'display',
  'visibility',
  'white-space-collapse',
  'font-weight',
  'font-style',
  'text-decoration-line',
  'color',
  'background-color',
  'font-family',
  'font-size',
  'line-height',
  'text-align',
  'margin-top',
  'margin-bottom',
  'list-style-type',
  '--mso-list',
  '--mso-hide',
  '--mso-spacerun',
] as const;

type Written = Partial<Record<(typeof properties)[number], string>>;

/** The rules of a browser itself. `body` and `html` are not blocks here: they hold everything. */
const browserRules = `
  address, article, aside, blockquote, caption, center, dd, details, dialog, dir, div, dl, dt,
  fieldset, figcaption, figure, footer, form, h1, h2, h3, h4, h5, h6, header, hgroup, hr, legend,
  li, listing, main, menu, nav, ol, p, plaintext, pre, search, section, summary, table, tbody, td,
  tfoot, th, thead, tr, ul, xmp { display: block }
  b, strong { font-weight: bolder }
  address, cite, dfn, em, i, var { font-style: italic }
  u, ins { text-decoration: underline }
  s, strike, del { text-decoration: line-through }
  mark { background-color: yellow; color: black }
  code, kbd, samp, tt { font-family: monospace }
  listing, plaintext, pre, xmp { font-family: monospace; white-space: pre }
  big { font-size: larger }
  small, sub, sup { font-size: smaller }
  p { margin: 1em 0 }
  h1 { margin: .67em 0; font-size: 2em; font-weight: bold }
  h2 { margin: .83em 0; font-size: 1.5em; font-weight: bold }
  h3 { margin: 1em 0; font-size: 1.17em; font-weight: bold }
  h4 { margin: 1.33em 0; font-weight: bold }
  h5 { margin: 1.67em 0; font-size: .83em; font-weight: bold }
  h6 { margin: 2.33em 0; font-size: .67em; font-weight: bold }
  center, caption { text-align: center }
  th { text-align: center; font-weight: bold }
  dir, menu, ul { list-style-type: disc }
  ol { list-style-type: decimal }`;

interface Rule {
  tag: string;
  id: string;
  classes: string[];
  /** Which rule wins: the more exact one, and the later one of two that are alike. */
  weight: number;
  order: number;
  style: CSSStyleDeclaration;
}

/**
 * How many times a rule is compared with an element, at most. Only a source that was made to be
 * slow gets there, and then the rest of it looks plain.
 */
const mostComparisons = 2_000_000;

/** What styles say, in the order in which one wins over the other. */
interface Sheets {
  browser: Written;
  usual: Written;
  important: Written;
}
const nothing: Sheets = { browser: {}, usual: {}, important: {} };

interface Style {
  look: Readonly<Look>;
  box: Readonly<Box>;
}

/** What the `style` attributes are called in the source, where they could be renamed. */
export const styleName = 'data-pasted-style';

export class PastedStyles {
  /** By a class, an id or a tag that an element must have, so that few have to be compared. */
  #rules = new Map<string, Rule[]>();
  #comparisons = 0;
  #order = 0;
  #byName = new Map<string, Sheets>();
  #byText = new Map<string, Sheets>();
  /** Most elements look like another one in the same place. */
  #known = new WeakMap<Readonly<Look>, Map<string, Style | undefined>>();
  #probe: CSSStyleDeclaration;

  constructor(source: Document) {
    this.#probe = source.createElement('span').style;
    this.#addRules(browserRules, -10);
    for (const { media, textContent } of source.querySelectorAll('style')) {
      if (!media || /\b(?:all|screen)\b/i.test(media)) this.#addRules(textContent, 0);
    }
  }

  #addRules(css: string, weight: number): void {
    const sheet = new CSSStyleSheet();
    // It loads nothing: imports are left out, and no page uses the sheet.
    sheet.replaceSync(keepWord(cleanCss(css).css));
    for (const rule of sheet.cssRules) {
      if (!(rule instanceof CSSStyleRule)) continue;
      for (const selector of rule.selectorText.split(',')) {
        const found = /^([\w-]*|\*)((?:[.#][\w-]+)*)$/.exec(selector.trim());
        if (!found) continue;
        const [, tag = '', names = ''] = found;
        const classes = names.match(/\.[\w-]+/g)?.map((name) => name.slice(1)) ?? [];
        const ids = names.match(/#[\w-]+/g) ?? [];
        const own: Rule = {
          tag: tag === '*' ? '' : tag.toLowerCase(),
          id: ids[0]?.slice(1) ?? '',
          classes,
          weight: weight + ids.length * 10_000 + classes.length * 100 + (/\w/.test(tag) ? 1 : 0),
          order: this.#order,
          style: rule.style,
        };
        this.#order += 1;
        const key = classes[0] ? `.${classes[0]}` : (ids[0] ?? own.tag);
        const others = this.#rules.get(key);
        if (others) others.push(own);
        else this.#rules.set(key, [own]);
      }
    }
  }

  /** Undefined for an element that is not shown. */
  of(element: Element, tag: string, parent: Readonly<Look>): Style | undefined {
    const id = this.#rules.has(`#${element.id}`) ? element.id : '';
    const className = element.getAttribute('class') ?? '';
    const text = element.getAttribute(styleName) ?? element.getAttribute('style') ?? '';
    const said = attributes(element, tag);

    let known = this.#known.get(parent);
    if (!known) {
      known = new Map();
      this.#known.set(parent, known);
    }
    const key = [tag, id, className, text, ...Object.entries(said).flat()].join('\n');
    let style = known.get(key);
    if (!style && !known.has(key)) {
      const rules = this.#named(tag, id, className);
      const own = text ? this.#written(text) : nothing;
      const written = {
        ...rules.browser,
        ...said,
        ...rules.usual,
        ...own.usual,
        ...rules.important,
        ...own.important,
      };
      if (/\bApple-converted-space\b/.test(className)) written['--mso-spacerun'] = 'yes';
      style = findStyle(written, tag, parent);
      known.set(key, style);
    }
    return style;
  }

  /** What the rules say about elements with this tag, id and class. */
  #named(tag: string, id: string, className: string): Sheets {
    const name = `${tag}#${id}.${className}`;
    const known = this.#byName.get(name);
    if (known) return known;
    const classes = new Set(className.split(/\s+/));
    const keys = ['', tag, ...(id ? [`#${id}`] : []), ...[...classes].map((one) => `.${one}`)];
    const found: Rule[] = [];
    for (const key of keys) {
      for (const rule of this.#rules.get(key) ?? []) {
        this.#comparisons += 1;
        if (this.#comparisons > mostComparisons) break;
        const isMeant =
          (!rule.tag || rule.tag === tag) &&
          (!rule.id || rule.id === id) &&
          rule.classes.every((one) => classes.has(one));
        if (isMeant) found.push(rule);
      }
    }
    found.sort((one, other) => one.weight - other.weight || one.order - other.order);
    const result: Sheets = { browser: {}, usual: {}, important: {} };
    for (const { style, weight } of found) read(style, result, weight < 0);
    this.#byName.set(name, result);
    return result;
  }

  #written(text: string): Sheets {
    const known = this.#byText.get(text);
    if (known) return known;
    // The style is set from here and not by the source, so the page's policy does not mind.
    this.#probe.cssText = keepWord(cleanCss(text).css);
    const result: Sheets = { browser: {}, usual: {}, important: {} };
    read(this.#probe, result);
    this.#byText.set(text, result);
    return result;
  }
}

/** A browser forgets properties that it does not know, unless they are named as one's own. */
const keepWord = (css: string) => css.replace(/(?<![\w-])mso-/gi, '--mso-');

function read(style: CSSStyleDeclaration, into: Sheets, isBrowser = false): void {
  for (const property of properties) {
    let value = style.getPropertyValue(property);
    let name: string = property;
    if (!value && property.startsWith('margin-')) {
      name = property === 'margin-top' ? 'margin-block-start' : 'margin-block-end';
      value = style.getPropertyValue(name);
    }
    if (!value) continue;
    const isImportant = style.getPropertyPriority(name) === 'important';
    const sheet = isBrowser ? into.browser : isImportant ? into.important : into.usual;
    sheet[property] = property === 'font-family' ? value : value.trim().toLowerCase();
  }
}

const fontSizes = ['10px', '13px', '16px', '18px', '24px', '32px', '48px'];
const listStyles: Record<string, string> = {
  '1': 'decimal',
  a: 'lower-alpha',
  A: 'upper-alpha',
  i: 'lower-roman',
  I: 'upper-roman',
};

/** What HTML says without CSS. */
function attributes(element: Element, tag: string): Written {
  const written: Written = {};
  if (element.hasAttribute('hidden')) written.display = 'none';
  if (tag === 'dialog' && !element.hasAttribute('open')) written.display = 'none';
  const align = element.getAttribute('align')?.toLowerCase();
  if (align && tag !== 'table' && tag !== 'img') written['text-align'] = align;
  if (tag === 'font') {
    const color = element.getAttribute('color')?.trim().toLowerCase();
    if (color) written.color = /^[\da-f]{6}$/.test(color) ? `#${color}` : color;
    const face = element.getAttribute('face');
    if (face) written['font-family'] = face;
    const size = element.getAttribute('size')?.trim() ?? '';
    const step = Number.parseInt(size, 10);
    if (step) {
      const index = /^[+-]/.test(size) ? step + 2 : step - 1;
      written['font-size'] = fontSizes[Math.min(Math.max(index, 0), 6)] ?? '';
    }
  }
  if (tag === 'ol' || tag === 'ul' || tag === 'li') {
    const type = element.getAttribute('type') ?? '';
    const listStyle = listStyles[type] ?? type.toLowerCase();
    if (listStyle) written['list-style-type'] = listStyle;
  }
  return written;
}

function findStyle(written: Written, tag: string, parent: Readonly<Look>): Style | undefined {
  const display = written.display ?? 'inline';
  if (display === 'none' || written['--mso-hide'] === 'all') return undefined;
  const isBlock = !/^(?:inline|contents|ruby)/.test(display);
  const look = apply(written, parent, isBlock);
  const box: Box = { isBlock, top: 0, bottom: 0, wordList: written['--mso-list'] ?? '' };
  const level = /^h([1-6])$/.exec(tag)?.[1];
  if (level) look.heading = Number(level);
  if (isBlock && (level || tag === 'p')) {
    const size = look.size ?? usualSize;
    box.top = margin(written['margin-top'], size);
    box.bottom = margin(written['margin-bottom'], size);
  }
  return { look, box };
}

function apply(written: Written, parent: Readonly<Look>, isBlock: boolean): Look {
  const look: Look = { ...parent };
  /** Undefined also for a value that means the one of the element around. */
  const given = (property: keyof Written) => {
    const value = written[property];
    return value && !/^(?:inherit|unset|revert|revert-layer)$|var\(/.test(value)
      ? value
      : undefined;
  };

  const weight = given('font-weight');
  if (weight) look.weight = readWeight(weight, parent.weight);
  const slant = given('font-style');
  if (slant) look.isItalic = /^(?:italic|oblique)/.test(slant);
  // A line that is drawn through or under an element goes on inside it, whatever is said there.
  const lines = given('text-decoration-line') ?? '';
  if (lines.includes('underline')) look.isUnderlined = true;
  if (lines.includes('line-through')) look.isStruck = true;

  const color = given('color');
  if (color && color !== 'currentcolor') look.color = color === 'initial' ? undefined : color;
  const background = given('background-color');
  const isClear =
    !background || /^(?:initial|transparent|rgba\(.*, 0\)|.*\/ 0\))$/.test(background);
  // The background of a block, a cell or a page is no highlight.
  if (!isBlock && !isClear) look.highlight = background;

  const font = given('font-family');
  if (font) look.font = font === 'initial' ? undefined : font;
  const size = given('font-size');
  if (size) look.size = readSize(size, parent.size ?? usualSize) ?? parent.size;
  const height = given('line-height');
  if (height) look.lineHeight = readLineHeight(height, look.size ?? usualSize);
  const align = given('text-align');
  if (align) {
    look.align = (['right', 'center', 'justify'] as const).find((one) => align.endsWith(one));
    if (align === 'end') look.align = 'right';
  }

  const space = given('white-space-collapse');
  if (space) {
    const isKept = space.startsWith('preserve') || space === 'break-spaces';
    look.space = space === 'preserve-breaks' ? 'lines' : isKept ? 'keep' : 'fold';
  }
  const listStyle = given('list-style-type');
  if (listStyle) look.listStyle = listStyle;
  const visibility = given('visibility');
  if (visibility) look.isHidden = /^(?:hidden|collapse)$/.test(visibility);
  if (written['--mso-spacerun'] === 'yes') look.isFiller = true;
  return look;
}

function readWeight(value: string, parent: number): number {
  if (value === 'bold') return 700;
  if (value === 'bolder') return parent < 350 ? 400 : parent < 550 ? 700 : 900;
  if (value === 'lighter') return parent < 550 ? 100 : parent < 750 ? 400 : 700;
  return Number.parseFloat(value) || 400;
}

const usualSize = 16;
const units: Record<string, number> = {
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 9.6 / 2.54,
  q: 2.4 / 2.54,
  rem: usualSize,
};
const sizeNames: Record<string, number> = {
  'xx-small': 9,
  'x-small': 10,
  small: 13,
  medium: 16,
  large: 18,
  'x-large': 24,
  'xx-large': 32,
  'xxx-large': 48,
};

/** A length in pixels. Undefined for what depends on the window or has to be computed. */
function readLength(value: string, em: number): number | undefined {
  const [, number = '', unit = ''] = /^([+-]?[\d.]+(?:e[+-]?\d+)?)([a-z%]*)$/.exec(value) ?? [];
  const amount = Number.parseFloat(number);
  if (amount === 0) return 0;
  const inPixels = { em, '%': em / 100, ex: em / 2, ch: em / 2 }[unit] ?? units[unit];
  return Number.isFinite(amount) && inPixels ? amount * inPixels : undefined;
}

function readSize(value: string, parent: number): number | undefined {
  if (value === 'larger') return parent * 1.2;
  if (value === 'smaller') return parent / 1.2;
  const size = sizeNames[value] ?? readLength(value, parent);
  return size && size > 0 && size < 1_000 ? size : undefined;
}

function readLineHeight(value: string, size: number): string | undefined {
  const isFactor = /^[\d.]+$/.test(value);
  const height = isFactor ? Number(value) * size : readLength(value, size);
  if (!height || height < 0 || height > 1_000) return undefined;
  return isFactor || /(?:%|em)$/.test(value) ? short(height / size) : `${short(height)}px`;
}

/** Word writes a margin of .0001 points where it means none. */
function margin(value: string | undefined, size: number): number {
  const space = value ? readLength(value, size) : 0;
  return space && space >= 0.5 && space < 1_000 ? space : 0;
}

/** Without the many digits that converting a unit gives. */
export const short = (number: number) => String(Math.round(number * 100) / 100);

export interface Color {
  red: number;
  green: number;
  blue: number;
}

/**
 * Turns colors in any notation into plain ones. A color that lets the paper shine through becomes
 * what it looks like on white.
 */
export class ColorReader {
  #known = new Map<string, Color | undefined>();
  #canvas: CanvasRenderingContext2D | null = null;

  read(value: string): Color | undefined {
    if (this.#known.has(value)) return this.#known.get(value);
    const plain = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(value);
    let color: Color | undefined;
    if (plain) {
      const [red = 0, green = 0, blue = 0, alpha = 1] = plain
        .slice(1)
        .flatMap((part) => part ?? [])
        .map(Number);
      color = onWhite(red, green, blue, alpha);
    } else if (value !== 'windowtext' && value !== 'canvastext' && this.#known.size < 2_000) {
      // Slower, so it is not done for more colors than a person would use.
      color = this.#paint(value);
    }
    this.#known.set(value, color);
    return color;
  }

  /** Lets the browser paint a dot in the color. A value that is none paints it black. */
  #paint(value: string): Color | undefined {
    this.#canvas ??= document
      .createElement('canvas')
      .getContext('2d', { willReadFrequently: true });
    if (!this.#canvas) return undefined;
    this.#canvas.clearRect(0, 0, 1, 1);
    this.#canvas.fillStyle = '#000000';
    this.#canvas.fillStyle = value;
    this.#canvas.fillRect(0, 0, 1, 1);
    const [red = 0, green = 0, blue = 0, alpha = 0] = this.#canvas.getImageData(0, 0, 1, 1).data;
    return onWhite(red, green, blue, alpha / 255);
  }
}

function onWhite(red: number, green: number, blue: number, alpha: number): Color {
  const mix = (part: number) => Math.min(255, Math.round(part * alpha + 255 * (1 - alpha)));
  return { red: mix(red), green: mix(green), blue: mix(blue) };
}
