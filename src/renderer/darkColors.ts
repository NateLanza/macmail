/**
 * Turns the colors of a message around for a dark window, while `cleanHtml` cleans it. Only how
 * light a color is changes, and its hue stays. The browser reads the styles, which knows every way
 * to write a color, and it does the arithmetic too: `l`, `c` and `h` are those of the color that
 * the message has.
 */

import { decodeEscapes } from './cleanCss.ts';

/**
 * How light each kind of color becomes. White becomes the color of the window. What can be read in
 * light mode can be read here too: no background is lighter than 0.49, and no text is darker than
 * 0.66. A bright background with a strong color is a little lighter than a gray one, so that a
 * yellow highlight stands out. `docs/facts.md` says how that was measured.
 */
const lightness = {
  background: 'min(l, 1.235 - l + c * max(0, 2.67 * l - 2.27), 0.49)',
  text: 'max(l, min(0.94, 1.32 - l))',
  line: 'clamp(0.2, 1.235 - l, 0.93)',
} as const;
type Kind = keyof typeof lightness;

/**
 * Near black and near white there is less room for a strong color. One that is too strong would be
 * cut off by the screen, and that gives another hue. So a color gets weaker by as much as it comes
 * nearer to one of them. The text is short, because a message can have it many thousand times.
 */
const strength: Record<Kind, string> = {
  background: `c * ${lightness.background} / l`,
  text: `c * (1 - ${lightness.text}) / (1 - l)`,
  line: `c * min(1, ${lightness.line} / l, (1 - ${lightness.line}) / (1 - l))`,
};

const turned = (color: string, kind: Kind) =>
  `oklch(from ${color} ${lightness[kind]} calc(${strength[kind]}) h)`;

const kinds = new Map<string, Kind>([
  ...['background-color', 'background-image', 'text-shadow'].map((name) => [name, 'background']),
  ...['color', '-webkit-text-fill-color', '-webkit-text-stroke-color', 'text-emphasis-color'].map(
    (name) => [name, 'text'],
  ),
] as [string, Kind][]);
const lines = /^(?:border-.+|outline|column-rule|text-decoration)-color$/;

/** These follow another color, which is turned around itself. */
const followers = ['inherit', 'initial', 'unset', 'revert', 'currentcolor', 'transparent'];

/** Whether it is a color of its own. */
export const isColor = (value: string) =>
  !followers.includes(value.toLowerCase()) && CSS.supports('color', value);

const isColorName = (name: string) => /^[a-z]+$/i.test(name) && isColor(name);

/** A bracket with others inside it, as deep as anybody would write them. */
const bracket = Array.from({ length: 8 }).reduce<string>(
  (inside) => String.raw`\((?:[^()]|${inside})*\)`,
  String.raw`\([^()]*\)`,
);

/** The name of a function that a style sheet defines itself. */
const ownFunction = String.raw`(?<![\w\-\u0080-\uffff\\.])--[\w\-\u0080-\uffff\\.]+`;

/**
 * The colors in a value as the browser writes it, and what could only look like one. What a variable
 * stands for is not known here, but the browser knows it when it does the arithmetic. When it is no
 * color, the whole value counts for nothing, and the page is behind the text.
 */
const colors = new RegExp(
  [
    String.raw`"[^"\\]*(?:\\.[^"\\]*)*"`,
    String.raw`(?<color>#[\da-f]+|(?:${ownFunction}|\b(?:rgba?|hsla?|hwb|(?:ok)?lab|(?:ok)?lch|color(?:-mix)?|light-dark|contrast-color|var|env|if|attr))${bracket})`,
    String.raw`(?<name>[\w-]+)`,
  ].join('|'),
  'gis',
);

const turnValue = (value: string, kind: Kind) =>
  value.replace(colors, (part, color?: string, name?: string) =>
    color || (name && isColorName(name)) ? turned(part, kind) : part,
  );

/** Such a value is not known before the page is drawn, and the browser keeps it as it is written. */
const open = new RegExp(String.raw`(?:${ownFunction}|\b(?:var|env|if|attr))\(`, 'i');
const isOpen = (value: string) => open.test(value);

/** Escapes of letters are written out, so that `v\61r(` is `var(`. */
const writtenValue = (style: CSSStyleDeclaration, name: string) =>
  style.getPropertyValue(name).replace(/\\(?:[\da-f]{1,6}\s?|.)/gis, (written) => {
    const character = decodeEscapes(written);
    return /^[a-z-]$/i.test(character) ? character : written;
  });

function turnStyle(style: CSSStyleDeclaration): void {
  // The message is dark whatever it says about itself.
  style.removeProperty('color-scheme');
  const background = writtenValue(style, 'background-color');
  const whole = writtenValue(style, 'background');
  // A thick border in the color of its button is a part of the button.
  const isGround = (value: string) => value === background || value === whole;
  // These are not taken apart when their value is open.
  for (const name of ['background', 'border-color']) {
    const value = writtenValue(style, name);
    if (!isOpen(value)) continue;
    style.setProperty(
      name,
      turnValue(value, isGround(value) ? 'background' : 'line'),
      style.getPropertyPriority(name),
    );
  }
  for (const name of [...style]) {
    const value = writtenValue(style, name);
    const line = isGround(value) ? 'background' : 'line';
    const kind = kinds.get(name) ?? (lines.test(name) ? line : undefined);
    if (!kind) continue;
    const isWhole = name.endsWith('color') && isOpen(value);
    const dark = isWhole ? turned(value, kind) : turnValue(value, kind);
    if (dark !== value) style.setProperty(name, dark, style.getPropertyPriority(name));
  }
}

/** The style sheets here are never used for a page, so nothing that they name is loaded. */
export function darkSheet(css: string): string {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  const groups = [sheet.cssRules];
  // It grows while it is read: rules can be in others, such as those in `@media`.
  for (const rules of groups) {
    for (const rule of rules) {
      if ('style' in rule) turnStyle(rule.style as CSSStyleDeclaration);
      if ('cssRules' in rule) groups.push(rule.cssRules as CSSRuleList);
    }
  }
  return [...sheet.cssRules].map(({ cssText }) => cssText).join('\n');
}

/**
 * The same for `style` attributes. The policy of the window keeps the browser from reading them, but
 * not from reading a rule.
 */
export function darkDeclarations(css: string): string {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('p {}');
  const { style } = sheet.cssRules[0] as CSSStyleRule;
  // Only declarations are taken from it, so it cannot end the rule and begin another.
  style.cssText = css;
  turnStyle(style);
  return style.cssText;
}

/** What an old attribute stands for. Undefined for all that is not plainly a color. */
export function colorOf(written = ''): string | undefined {
  const value = written.trim();
  const [, digits] = /^#?([\da-f]{3}|[\da-f]{6})$/i.exec(value) ?? [];
  if (digits) return `#${digits}`;
  return isColorName(value) ? value : undefined;
}

/** On all others the browser takes no notice of `bgcolor`. */
const withGround = ':where(body, table, thead, tbody, tfoot, tr, td, th, colgroup, col, marquee)';

const ofBody = [
  ['text', ':where(body)'],
  ['link', ':where(a:link)'],
  ['vlink', ':where(a:visited)'],
  ['alink', ':where(a:active)'],
] as const;

/**
 * Rules in place of the attributes that give colors. They win over the attributes, and lose to every
 * rule of the message: they are in the first layer of all, without weight.
 */
export function createDarkAttributes() {
  const rules = new Set<string>();

  /** Reads the attribute, and takes it away when a rule for it cannot be made. */
  function read(element: Element, name: string): { color: string; is: string } | undefined {
    const written = element.getAttribute(name);
    if (written === null) return undefined;
    const value = written.trim();
    const color = colorOf(value);
    if (color === undefined) {
      element.removeAttribute(name);
      return undefined;
    }
    element.setAttribute(name, value);
    return { color, is: `[${name}="${value}"]` };
  }

  return {
    /** Texts are looked at too, because the cleaner asks about each of them. */
    look(element: Node): void {
      if (!(element instanceof Element)) return;
      const { localName } = element;
      const background = element.matches(withGround) ? read(element, 'bgcolor') : undefined;
      if (background) {
        const { color, is } = background;
        rules.add(
          `${withGround}:where(${is}) { background-color: ${turned(color, 'background')} }`,
        );
      }
      if (localName === 'body') {
        for (const [name, selector] of ofBody) {
          const text = read(element, name);
          if (text) rules.add(`${selector} { color: ${turned(text.color, 'text')} }`);
        }
      }
      if (localName !== 'font' && localName !== 'hr') return;
      const own = read(element, 'color');
      if (!own) return;
      const { color, is } = own;
      const line = turned(color, 'line');
      const look =
        localName === 'font'
          ? `color: ${turned(color, 'text')}`
          : `border-color: ${line}; background-color: ${line}`;
      rules.add(`:where(${localName}${is}) { ${look} }`);
    },

    /** To stand before everything else of the message. */
    html: () => (rules.size > 0 ? `<style>@layer { ${[...rules].join('\n')} }</style>` : ''),
  };
}
