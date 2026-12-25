import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { defaultPasting, type PastingChoices } from '../../src/shared/pasting.ts';
import { launchApp } from './app.ts';
import { hostile } from './hostile.ts';
import { pastedSamples } from './pasted.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;
const requests: string[] = [];

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-pasting-'));
  app = await launchApp(userData);
  window = await app.firstWindow();
  await window.evaluate("import('app://macmail/testHooks.js')");
  window.on('request', (request) => requests.push(request.url()));
});
test.afterAll(async () => {
  await app.close();
  rmSync(userData, { recursive: true });
});

const kinds = Object.keys(defaultPasting) as (keyof PastingChoices)[];
const everything = Object.fromEntries(
  kinds.map((kind) => [kind, true]),
) as unknown as PastingChoices;

interface Cleaned {
  html: string;
  /** What the result is made of, such as `a`, `a[href]` and `style: color`, without repeats. */
  parts: string[];
  /** Whether a browser that reads the result again finds the same elements. */
  isStable: boolean;
  milliseconds: number;
}

/** What src/renderer/testHooks.ts puts into the window. */
declare global {
  var testHooks: { clean(html: string, choices: PastingChoices): Cleaned };
}

const clean = (html: string, choices: Partial<PastingChoices> = {}): Promise<Cleaned> =>
  window.evaluate(([html, choices]) => testHooks.clean(html, choices), [
    html,
    { ...defaultPasting, ...choices },
  ] as const);

/** The result as text, with `~` for a space that is not folded and `→` for a tab. */
const cleaned = async (html: string, choices: Partial<PastingChoices> = {}): Promise<string> =>
  (await clean(html, choices)).html.replaceAll('&nbsp;', '~').replaceAll('\t', '→');

/** What the defaults may leave, and what each choice may add to it. */
const usualParts = ['a', 'a[href]', 'br', 'div', 'li', 'ul'];
const partsOf: Record<keyof PastingChoices, string[]> = {
  links: ['a', 'a[href]'],
  bulletedLists: ['li', 'ul'],
  numberedLists: ['li', 'li[value]', 'ol', 'ol[start]', 'ol[type]'],
  bold: ['b'],
  italic: ['i'],
  underline: ['u'],
  strikethrough: ['s'],
  headings: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
  quotes: ['blockquote'],
  tables: ['table', 'tbody', 'td', 'td[colspan]', 'td[rowspan]', 'tr'],
  pictures: ['img', 'img[alt]', 'img[height]', 'img[src]', 'img[width]'],
  textColor: ['span', 'style: color'],
  highlight: ['span', 'style: background-color'],
  font: ['span', 'style: font-family'],
  fontSize: ['span', 'style: font-size'],
  spacing: ['style: line-height', 'style: margin-top'],
  alignment: ['style: text-align'],
};

/** The samples that have each kind, as a reader sees it. */
const samplesWith: Record<keyof PastingChoices, string[]> = {
  links: [
    ...['a web page', 'a Gmail message', 'Google Docs', 'Word for Mac', 'Apple Notes'],
    ...['Google Sheets', 'a chat', 'HTML by hand', 'this app'],
  ],
  bulletedLists: [
    ...['a web page', 'a Gmail message', 'Google Docs', 'Word for Mac', 'Apple Notes', 'a chat'],
    'HTML by hand',
  ],
  numberedLists: ['a web page', 'Google Docs', 'Word for Mac', 'Apple Notes', 'HTML by hand'],
  bold: [
    ...['a web page', 'a Gmail message', 'Google Docs', 'Word for Mac', 'Apple Notes', 'Excel'],
    ...['Google Sheets', 'a chat', 'HTML by hand'],
  ],
  italic: [
    ...['a web page', 'Google Docs', 'Word for Mac', 'Apple Notes', 'Excel', 'a chat'],
    ...['a code editor', 'HTML by hand'],
  ],
  underline: ['Google Docs', 'Word for Mac'],
  strikethrough: ['a web page', 'Google Docs', 'Word for Mac'],
  headings: ['a web page', 'Google Docs', 'Word for Mac', 'HTML by hand'],
  quotes: ['a web page', 'a Gmail message'],
  tables: ['Google Docs', 'Excel', 'Google Sheets'],
  pictures: ['a web page'],
  textColor: [
    ...['a web page', 'a Gmail message', 'Google Docs', 'Word for Mac', 'Excel', 'Google Sheets'],
    ...['a chat', 'a code editor'],
  ],
  highlight: ['a web page', 'Google Docs', 'Word for Mac'],
  font: pastedSamples.map(({ name }) => name),
  fontSize: pastedSamples.map(({ name }) => name),
  spacing: ['a web page', 'Google Docs', 'Word for Mac', 'a code editor', 'HTML by hand'],
  alignment: ['a web page', 'Google Docs', 'Word for Mac', 'HTML by hand'],
};

test.describe('what programs copy', () => {
  for (const { name, html, result } of pastedSamples) {
    test(`${name} leaves text, lines, links and bulleted lists`, async () => {
      const { html: written, parts, isStable } = await clean(html);
      expect(written.replace(/(?=<(?:div|ul|li))/g, '\n')).toBe(
        result.replace(/(?=<(?:div|ul|li))/g, '\n'),
      );
      expect(parts.filter((part) => !usualParts.includes(part))).toEqual([]);
      expect(isStable).toBe(true);
    });
  }

  for (const kind of kinds) {
    test(`the choice ${kind} adds its own formatting and nothing else`, async () => {
      const without = Object.fromEntries(kinds.map((one) => [one, false]));
      const found: string[] = [];
      for (const { name, html } of pastedSamples) {
        const alone = await clean(html, { ...without, [kind]: true });
        const plain = ['br', 'div', ...partsOf[kind]];
        expect(alone.parts.filter((part) => !plain.includes(part))).toEqual([]);

        const added = await clean(html, { [kind]: true });
        const allowed = [...usualParts, ...partsOf[kind]];
        expect(added.parts.filter((part) => !allowed.includes(part))).toEqual([]);
        if (alone.parts.some((part) => partsOf[kind].includes(part))) found.push(name);
      }
      expect(found).toEqual(samplesWith[kind]);
    });
  }

  test('no choice loses a word', async () => {
    const words = (html: string) => html.replace(/<[^>]*>|&nbsp;|\s/g, '');
    for (const { html, result } of pastedSamples) {
      const { html: written } = await clean(html, { ...everything, numberedLists: false });
      expect(words(written)).toBe(words(result));
    }
  });
});

test('with everything on, a text keeps all its kinds', async () => {
  const html = `<h2>Title</h2>
    <p style="text-align: center; line-height: 150%; margin: 0 0 10px">
      <a href="https://example.com/">link</a> <b>b</b> <em>i</em> <ins>u</ins> <strike>s</strike>
      <span style="color: #c00">c</span> <mark>h</mark> <font face="Georgia, serif">f</font>
      <span style="font-size: 15pt">z</span></p>
    <ul><li>one</ul><ol start="2"><li>two</ol><blockquote>q</blockquote>
    <table><tr><td colspan="2">1<tr><td>2<td><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="dot" width="9"></table>`;
  expect(await cleaned(html, everything)).toBe(
    [
      '<h2>Title</h2>',
      '<div style="text-align: center; line-height: 1.5; margin-top: 19.92px;">',
      '<a href="https://example.com/">link</a> <b>b</b> <i>i</i> <u>u</u> <s>s</s> ',
      '<span style="color: rgb(204, 0, 0);">c</span> ',
      '<span style="background-color: rgb(255, 255, 0);">h</span> ',
      '<span style="font-family: Georgia, serif;">f</span> ',
      '<span style="font-size: 20px;">z</span></div>',
      '<ul style="margin-top: 10px;"><li>one</li></ul><ol start="2"><li>two</li></ol>',
      '<blockquote><div>q</div></blockquote>',
      '<table><tbody><tr><td colspan="2">1</td></tr><tr><td>2</td><td>',
      '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="dot" width="9">',
      '</td></tr></tbody></table>',
    ].join(''),
  );
});

/** Each is a name, a source, what it becomes, and the choices if they are not the defaults. */
type Case = [name: string, html: string, result: string, choices?: Partial<PastingChoices>];

const cases: Record<string, Case[]> = {
  'lines and paragraphs': [
    [
      'blocks and breaks are lines',
      '<div>a</div><div>b<br>c</div>d',
      '<div>a</div><div>b</div><div>c</div><div>d</div>',
    ],
    [
      'blocks inside blocks make no lines',
      '<div><div>a</div><section><div>b</div></section></div>',
      '<div>a</div><div>b</div>',
    ],
    [
      'a span that is a block is a line',
      '<span>a</span><span style="display:block">b</span>',
      '<div>a</div><div>b</div>',
    ],
    [
      'a paragraph in a line is none',
      '<div>a <p style="display:inline">b</p> c</div>',
      '<div>a b c</div>',
    ],
    [
      'paragraphs are set apart',
      '<p>a</p><p>b</p><div>c</div>',
      '<div>a</div><div><br></div><div>b</div><div><br></div><div>c</div>',
    ],
    [
      'a margin of zero sets nothing apart',
      '<p style="margin:0">a</p><p style="margin:0">b</p>',
      '<div>a</div><div>b</div>',
    ],
    [
      'a margin on one side is enough',
      '<style>.x{margin:0 0 8pt}.y{margin:0cm 0cm .0001pt}</style><p class=x>a<p class=y>b<p class=y>c',
      '<div>a</div><div><br></div><div>b</div><div>c</div>',
    ],
    [
      'the margins of a page are not those of its divs',
      '<div style="margin:20px">a</div><div>b</div>',
      '<div>a</div><div>b</div>',
    ],
    [
      'empty lines stay, however they are written',
      '<div>a</div><div><br></div><div>b</div><p style="margin:0">&nbsp;</p><div>c<br><br>d</div>',
      '<div>a</div><div><br></div><div>b</div><div><br></div><div>c</div><div><br></div><div>d</div>',
    ],
    [
      'two empty lines stay two',
      '<div>a</div><br><br><div>b</div>',
      '<div>a</div><div><br></div><div><br></div><div>b</div>',
    ],
    [
      'an empty line between paragraphs stays one',
      '<p>a</p><p><br></p><p>b</p>',
      '<div>a</div><div><br></div><div>b</div>',
    ],
    [
      'paragraphs without anything in them are not seen',
      '<div>a</div><div></div><div> </div><div>b</div>',
      '<div>a</div><div>b</div>',
    ],
    ['no empty lines at the ends', '<br><p><br></p><p>a</p><div>&nbsp;</div><br>', '<div>a</div>'],
    [
      'a margin before a list and after it',
      '<p>a</p><ul><li><p>b</p><p>c</p></li></ul><div>d</div>',
      '<div>a</div><ul><li><div>b</div><div>c</div></li></ul><div>d</div>',
    ],
    [
      'the same margins when the list is only lines',
      '<p>a</p><ul><li><p>b</p></li></ul><div>d</div>',
      '<div>a</div><div><br></div><div>• b</div><div><br></div><div>d</div>',
      { bulletedLists: false },
    ],
    [
      'quotes that are off are lines',
      '<p>a</p><blockquote><p>b</p>c</blockquote>',
      '<div>a</div><div><br></div><div>b</div><div><br></div><div>c</div>',
    ],
    [
      'the space of a paragraph',
      '<p>a</p><p style="line-height:18pt">b</p>',
      '<div>a</div><div style="line-height: 24px; margin-top: 16px;">b</div>',
      { spacing: true },
    ],
  ],
  spaces: [
    [
      'spaces and breaks of the source are folded',
      '<div>  a \n\t b<b> c </b> d  </div>',
      '<div>a b c d</div>',
    ],
    [
      'the spaces of pre stay',
      '<pre>a  b\n   c\n\n d</pre>',
      '<div>a~ b</div><div>~~ c</div><div><br></div><div>~d</div>',
    ],
    [
      'pre-wrap in a span',
      '<div><span style="white-space:pre-wrap">a   b\nc</span></div>',
      '<div>a~~ b</div><div>c</div>',
    ],
    [
      'pre-line keeps lines and folds spaces',
      '<div style="white-space:pre-line">a   b\nc</div>',
      '<div>a b</div><div>c</div>',
    ],
    ['a tab of pre stays a tab', '<pre>a\tb</pre>', '<div>a~→~b</div>'],
    ['a space that somebody typed stays', '<div>10&nbsp;km</div>', '<div>10~km</div>'],
    [
      'one filler is one space',
      '<div>a<span class="Apple-converted-space">&nbsp;</span>b<span style="mso-spacerun:yes">&nbsp;</span>c</div>',
      '<div>a b c</div>',
    ],
    [
      'two fillers stay two',
      '<div>a<span class="Apple-converted-space">&nbsp; </span>b</div>',
      '<div>a~ b</div>',
    ],
    [
      'zero-width characters stay',
      '<div>\u{1f469}\u200d\u{1f4bb} a\u200cb\u200b</div>',
      '<div>\u{1f469}\u200d\u{1f4bb} a\u200cb\u200b</div>',
    ],
  ],
  'a piece of a line': [
    ['stays without a block', '<meta charset="utf-8"><span>just <b>this</b></span>', 'just this'],
    [
      'with a link and a break of the copying program',
      '<a href="https://example.com/a">x</a> y<br class="Apple-interchange-newline">',
      '<a href="https://example.com/a">x</a> y',
    ],
    ['keeps the spaces at its ends', '<span style="white-space:pre-wrap"> a </span>', '~a~'],
    ['a whole line is a block', '<div>a</div>', '<div>a</div>'],
    ['two lines are blocks', 'a<br>b', '<div>a</div><div>b</div>'],
    ['nothing at all', '', ''],
  ],
  links: [
    [
      'to web and mail addresses only',
      '<a href="http://a.example/">1</a> <a href="mailto:a@example.com">2</a> <a href="ftp://a.example/">3</a> <a href="/b">4</a> <a href="#c">5</a> <a href=" java\nscript:x">6</a> <a href="tel:1">7</a>',
      '<a href="http://a.example/">1</a> <a href="mailto:a@example.com">2</a> 3 4 5 6 7',
    ],
    [
      'without a text are dropped',
      'a<a href="https://a.example/"></a><a href="https://a.example/"> </a><a href="https://a.example/"><img src="https://a.example/b.png"></a>b',
      'a b',
    ],
    [
      'around blocks are in each of them',
      '<a href="https://a.example/"><div>a</div><div>b<br>c</div></a>',
      '<div><a href="https://a.example/">a</a></div><div><a href="https://a.example/">b</a></div><div><a href="https://a.example/">c</a></div>',
    ],
    [
      'off leave their text',
      '<div><a href="https://a.example/">a</a> b</div>',
      '<div>a b</div>',
      { links: false },
    ],
    [
      'beside each other stay two',
      '<a href="https://a.example/">a</a><a href="https://b.example/">b</a>',
      '<a href="https://a.example/">a</a><a href="https://b.example/">b</a>',
    ],
  ],
  'bulleted lists': [
    [
      'nested between the items',
      '<ul><li>a</li><ul><li>b</li></ul><li>c</li></ul>',
      '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>',
    ],
    ['nested before any item', '<ul><ul><li>a</li></ul></ul>', '<ul><li>a</li></ul>'],
    [
      'text after a nested list',
      '<ul><li>a<ul><li>b</li></ul>c</li></ul>',
      '<ul><li><div>a</div><ul><li>b</li></ul><div>c</div></li></ul>',
    ],
    ['an item without its list', '<li>a</li><li>b</li>', '<ul><li>a</li><li>b</li></ul>'],
    ['an empty item stays', '<ul><li>a</li><li></li></ul>', '<ul><li>a</li><li><br></li></ul>'],
    ['a list without items goes', '<div>a</div><ul></ul>', '<div>a</div>'],
    [
      'off are lines with bullets',
      '<ul><li>a<ul><li>b</li></ul></li><li><p>c</p><p>d</p></li></ul>',
      '<div>• a</div><div>~~~~• b</div><div>• c</div><div>~~~~d</div>',
      { bulletedLists: false },
    ],
    [
      'the style says what a list is',
      '<ol style="list-style-type:disc"><li>a</ol><ul style="list-style-type:decimal"><li>b</ul>',
      '<ul><li>a</li></ul><div>1. b</div>',
    ],
  ],
  'the lists of Word': [
    [
      'depth, kinds and paragraphs',
      wordList([1, '·', 'a'], [3, 'o', 'b'], [2, '§', 'c'], [1, '·', 'd']) +
        '<p class="MsoListParagraph" style="margin:0">more</p>',
      '<ul><li>a<ul><li>b</li><li>c</li></ul></li><li><div>d</div><div>more</div></li></ul>',
    ],
    [
      'numbers inside bullets',
      wordList([1, '·', 'a'], [2, 'i.', 'b'], [2, 'ii.', 'c'], [1, '·', 'd']),
      '<ul><li><div>a</div><div>i. b</div><div>ii. c</div></li><li>d</li></ul>',
    ],
    [
      'numbers that are kept',
      wordList([1, '3)', 'a'], [2, 'a.', 'b'], [2, 'b.', 'c'], [1, '5)', 'd']),
      '<ol start="3"><li>a<ol type="a"><li>b</li><li>c</li></ol></li><li value="5">d</li></ol>',
      { numberedLists: true },
    ],
    [
      'a paragraph ends the list',
      `${wordList([1, '1.', 'a'])}<p style="margin:0">b</p>${wordList([1, '2.', 'c'])}`,
      '<ol><li>a</li></ol><div>b</div><ol start="2"><li>c</li></ol>',
      { numberedLists: true },
    ],
    [
      'a heading keeps its number as text',
      '<h1 style="margin:0;mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">1.<span>&nbsp;&nbsp; </span></span>a</h1>',
      '<div>1. a</div>',
    ],
  ],
  'numbered lists as lines': [
    [
      'start, value and reversed',
      '<ol start="4"><li>a</li><li value="9">b</li><li>c</li></ol><ol reversed><li>d</li><li>e</li></ol>',
      '<div>4. a</div><div>9. b</div><div>10. c</div><div>2. d</div><div>1. e</div>',
    ],
    [
      'letters and Roman numerals',
      '<ol type="A"><li>a</ol><ol style="list-style-type:lower-roman" start="4"><li>b</ol><ol style="list-style:lower-latin"><li>c</ol>',
      '<div>A. a</div><div>iv. b</div><div>a. c</div>',
    ],
    [
      'nested ones are set in',
      '<ol><li>a<ol type="a"><li>b<ol><li>c</ol></ol></li><li>d</li></ol>',
      '<div>1. a</div><div>~~~~a. b</div><div>~~~~~~~~1. c</div><div>2. d</div>',
    ],
    [
      'inside a bulleted list',
      '<ul><li>a<ol><li>b</li><li>c</li></ol></li></ul>',
      '<ul><li><div>a</div><div>1. b</div><div>2. c</div></li></ul>',
    ],
    [
      'an item that begins with a list, and one with nothing in it',
      '<ol><li><ol type="a"><li>b</li></ol></li><li><ul><li>c</li></ul></li><li></li></ol>',
      '<div>1. a. b</div><div>2.</div><ul><li>c</li></ul><div>3.</div>',
    ],
    [
      'without numbers in the source',
      '<ol style="list-style:none"><li>a</li><li><ul><li>b</li></ul></li></ol>',
      '<div>a</div><ul><li>b</li></ul>',
    ],
    [
      'around a bulleted list',
      '<ol><li>a<ul><li>b</li></ul></li><li>c</li></ol>',
      '<div>1. a</div><ul><li>b</li></ul><div>2. c</div>',
    ],
    [
      'on they keep their numbers',
      '<ol start="4" type="i"><li>a</li><li value="9">b</li></ol>',
      '<ol start="4" type="i"><li>a</li><li value="9">b</li></ol>',
      { numberedLists: true },
    ],
  ],
  tables: [
    [
      'rows are lines with tabs',
      '<table><tr><th>a</th><th>b</th></tr><tr><td><p>c</p><p>d<br>e</p></td><td><ul><li>f</li></ul></td></tr></table>',
      '<div>a~→~b</div><div>c d e~→~• f</div>',
    ],
    [
      'empty cells and rows',
      '<table><tr><td></td><td>a</td><td></td></tr><tr><td></td><td></td></tr><tr><td>b</td><td>c</td></tr><tr><td></td><td>&nbsp;</td></tr></table>',
      '<div>~→~a</div><div><br></div><div>b~→~c</div>',
    ],
    [
      'a table for the layout is lines',
      '<table><tr><td><h1>a</h1><ul><li>b</li></ul></td></tr><tr><td><table><tr><td>c</td><td>d</td></tr></table></td></tr></table>',
      '<div>a</div><ul><li>b</li></ul><div>c~→~d</div>',
    ],
    [
      'on they are plain',
      '<table border="1" style="color:red"><caption>t</caption><tr><th rowspan="2" bgcolor="red"><b>a</b></th><td colspan="2"></td></tr><tr><td>b<br>c</td></tr></table>',
      '<div>t</div><table><tbody><tr><td rowspan="2">a</td><td colspan="2"><br></td></tr><tr><td><div>b</div><div>c</div></td></tr></tbody></table>',
      { tables: true },
    ],
  ],
  'names that were changed for the parser': [
    [
      'styles are found, and a text about them is left alone',
      '<p title=">">my style = x <b class="a"style="font-weight:400">b</b><i a="<" style="font-weight:700">c</i></p>',
      '<div>my style = x b<b>c</b></div>',
      { bold: true },
    ],
    [
      'formatting with many attributes',
      `${'<b id="x">b</b>c'.repeat(60)}`,
      `${'<b>b</b>c'.repeat(60)}`,
      { bold: true },
    ],
  ],
  'what nobody saw': [
    [
      'hidden elements',
      '<style>.x{display:none}</style><div>a<span class=x>1</span><span style="visibility:hidden">2<i style="visibility:visible">b</i></span><span hidden>3</span><span style="mso-hide:all">4</span></div><div style="display:none">5</div><ul style="visibility:hidden"><li>6</li></ul>',
      '<div>ab</div>',
    ],
    [
      'code, comments and forms',
      '<title>1</title><script>2</script><style>3</style><template>4</template><!-- 5 --><div>a<noscript>6</noscript><button>7</button><select><option>8</option></select><textarea>9</textarea><input value="10"><iframe>11</iframe><object>12</object><svg><text>13</text></svg></div>',
      '<div>a</div>',
    ],
  ],
  formatting: [
    [
      'bold as a browser finds it',
      '<b style="font-weight:normal">a<span style="font-weight:600">b</span></b><b>c<span style="font-weight:400">d</span></b><style>.x{font:bold 12px a}#y{font-weight:400!important}</style><i class="x">e</i><i class="x" id="y">f</i>',
      'a<b>bc</b>d<b>e</b>f',
      { bold: true },
    ],
    [
      'a rule that is more exact wins',
      '<style>p.x{font-weight:400}.x{font-weight:700}p{font-weight:700}div p{font-weight:700}</style><p class="x">a</p>',
      '<div>a</div>',
      { bold: true },
    ],
    ['bold of a heading that is off', '<h1>a</h1>', '<div><b>a</b></div>', { bold: true }],
    [
      'a heading that is kept is bold by itself',
      '<h1>a <b>b</b></h1>',
      '<h1>a b</h1>',
      { bold: true, headings: true, fontSize: true },
    ],
    [
      'the line and the blue of a link are its own',
      '<u>a</u> <a href="https://a.example/" style="color:#1155cc"><u>b</u></a>',
      '<u>a</u> <a href="https://a.example/">b</a>',
      { underline: true, textColor: true },
    ],
    [
      'colors that say nothing',
      '<body style="color:#222"><span style="color:#000">a</span><span style="color:windowtext">b</span><span style="color:var(--x)">c</span><span style="background:#fff">d</span><span style="background:transparent">e</span><span style="color:#fff">f</span></body>',
      'abcdef',
      { textColor: true, highlight: true },
    ],
    [
      'a highlight in and around another',
      '<span style="background:#ffff00">a<i style="background-color:rgba(9,9,9,0)">b</i><i style="background:#fff">c</i></span><span style="background:rgb(0 0 255 / 50%)">d</span>',
      '<span style="background-color: rgb(255, 255, 0);">ab</span>c<span style="background-color: rgb(128, 128, 255);">d</span>',
      { highlight: true },
    ],
    [
      'the gray that most of a dark page has',
      '<div style="color:#ddd">most of the text <span style="color:hsl(0 100% 50%)">red</span></div>',
      '<div>most of the text <span style="color: rgb(255, 0, 0);">red</span></div>',
      { textColor: true },
    ],
    [
      'a text that is all red',
      '<span style="color:oklch(0.628 0.2577 29.23)">red</span>',
      '<span style="color: rgb(255, 0, 0);">red</span>',
      { textColor: true },
    ],
    [
      'fonts and sizes',
      '<span style="font:italic 12pt/2 \'Times New Roman\', serif">a</span><small>b</small><font size="5">c</font>',
      '<span style="font-family: &quot;Times New Roman&quot;, serif; font-size: 16px;">a</span><span style="font-size: 13.33px;">b</span><span style="font-size: 24px;">c</span>',
      { font: true, fontSize: true },
    ],
    [
      'pictures that are data',
      '<img src="data:image/png;base64,AAAA" alt="a" width="5" height="6" class="x" onerror="x"><img src="data:image/svg+xml,x"><img src="https://a.example/b.png" alt="b"><img src="cid:x">',
      '<img src="data:image/png;base64,AAAA" alt="a" width="5" height="6">',
      { pictures: true },
    ],
  ],
};

/** Items as Word writes them: the level, the marker and the text. */
function wordList(...items: [level: number, marker: string, text: string][]): string {
  return items
    .map(
      ([level, marker, text]) =>
        `<p class="MsoListParagraph" style="margin:0;mso-list:l0 level${level} lfo1"><![if !supportLists]><span style="mso-list:Ignore">${marker}<span>&nbsp;&nbsp; </span></span><![endif]>${text}</p>\n`,
    )
    .join('');
}

for (const [group, list] of Object.entries(cases)) {
  test.describe(group, () => {
    for (const [name, html, result, choices] of list) {
      test(name, async () => {
        expect(await cleaned(html, choices)).toBe(result);
      });
    }
  });
}

const allowedParts = new Set(['br', 'div', ...Object.values(partsOf).flat()]);
const mark = 'window.hacked=1';
const far = 'https://evil.test';
const waysAround = [
  `<span style="font-family:'a&quot;;background:url(${far}/1)//'">x</span>`,
  `<span style="font-family:a}*{background:url(${far}/2)}">x</span>`,
  `<font face="&quot;><img src=x onerror=${mark}>" color="url(${far}/3)" size="9e9">x</font>`,
  `<span style="color:var(--x, url(${far}/4));--x:url(${far}/5);background-color:image-set('${far}/6' 1x)">x</span>`,
  `<style>@import '${far}/7';@font-face{font-family:a;src:url(${far}/8)}*{font-family:a;background:url(${far}/9);color:expression(${mark})}</style>x`,
  `<ol start="1e9" type="javascript:x"><li value="&quot;onclick=${mark}">x</li></ol>`,
  `<table><tr><td colspan="99999999999" rowspan="-5" onclick="${mark}">x</td><td>y</td></tr></table>`,
  `<img src="data:image/png,x" alt="&quot;><script>${mark}</script>" width="javascript:x" srcset="${far}/10 1x">`,
  `<img src=" data:image/svg+xml,<svg onload=${mark}>"><img src="data:text/html,<script>${mark}</script>">`,
  `<a href="https://a.example/&quot;onclick=&quot;${mark}">x</a><a href="data:text/html,x">y</a>`,
  `<a href="&#x6a;avascript&colon;${mark}">x</a><a xlink:href="javascript:${mark}" href="\u0001javascript:x">y</a>`,
  `<svg><a xlink:href="javascript:${mark}"><text>x</text></a><foreignObject><p>y</p></foreignObject></svg>`,
  `<p id="attributes" name="cloneNode" class="constructor __proto__" style="constructor:x">x</p>`,
  `&lt;script&gt;${mark}&lt;/script&gt;&lt;img src=x onerror=${mark}&gt;`,
  `<p class=MsoListParagraph style="mso-list:l0 level9 lfo1"><span style="mso-list:Ignore">&lt;img src=x onerror=${mark}&gt;</span>x</p>`,
];

test('nothing hostile is left, whatever is kept', async () => {
  requests.length = 0;
  const samples = [...hostile.map(({ html }) => html), ...waysAround];
  for (const html of samples) {
    for (const choices of [everything, defaultPasting]) {
      const { html: written, parts, isStable } = await clean(html, choices);
      expect(parts.filter((part) => !allowedParts.has(part))).toEqual([]);
      expect(isStable).toBe(true);
      for (const [, address = ''] of written.matchAll(/<a href="([^"]*)"/g)) {
        expect(address).toMatch(/^(?:https?|mailto):/);
      }
      for (const [, address = ''] of written.matchAll(/<img src="([^"]*)"/g)) {
        expect(address).toMatch(/^data:image\/png[;,]/);
      }
      for (const [, style = ''] of written.matchAll(/<\w+ [^>]*style="([^"]*)"/g)) {
        expect(style).not.toMatch(/url|var|expression|evil|[<>{}\\]/);
      }
    }
  }
  await window.waitForTimeout(500);
  expect(requests.filter((address) => !address.startsWith('data:image/png'))).toEqual([]);
  expect(
    await window.evaluate(
      "'hacked' in window || document.documentElement.outerHTML.includes('hacked')",
    ),
  ).toBe(false);
});

test.describe('large and deep', () => {
  const sheet = `<style>.xl65{font-weight:700;color:red}</style><table>${`<tr>${'<td class=xl65 style="border:1px solid">12.5</td>'.repeat(10)}</tr>`.repeat(4_000)}</table>`;
  test('a spreadsheet of 2 MB takes less than a second', async () => {
    const lines = await clean(sheet);
    expect(lines.html).toBe(
      `<div>${Array(10).fill('12.5').join('&nbsp;\t&nbsp;')}</div>`.repeat(4_000),
    );
    expect(lines.milliseconds).toBeLessThan(1_000);
    const table = await clean(sheet, everything);
    expect(table.html.match(/<td><b><span style="color: rgb\(255, 0, 0\);">12.5</g)).toHaveLength(
      40_000,
    );
    expect(table.milliseconds).toBeLessThan(1_000);
  });

  for (const tag of [
    ...['div', 'b', 'font size=1', 'a href=https://a.example/'],
    ...['ul><li', 'ol><li', 'blockquote', 'table><tr><td'],
  ]) {
    test(`10,000 times <${tag}> inside each other takes less than a second`, async () => {
      for (const choices of [everything, defaultPasting]) {
        const { html, milliseconds } = await clean(`${`<${tag}>`.repeat(10_000)}x`, choices);
        expect(html.replace(/<[^>]*>/g, '')).toMatch(/^[•1. ]*x$/);
        expect(milliseconds).toBeLessThan(1_000);
      }
    });
  }

  // The browser's own parser would need minutes for the first three, or run out of memory.
  const slow: [name: string, html: string][] = [
    [
      'formatting that is never closed',
      `<p>${Array.from({ length: 2_000 }, (_, index) => `<b a${index}>`).join('')}</p>${'<p>x</p>'.repeat(20_000)}`,
    ],
    ['200,000 nested blocks', `${'<div>'.repeat(200_000)}x`],
    ['ends without a beginning', `${'<i>'.repeat(200_000)}${'</p>'.repeat(200_000)}x`],
    [
      'many rules for many classes',
      `<style>${Array.from({ length: 50_000 }, (_, index) => `.a.b${index}{color:red}`).join('')}</style>${Array.from({ length: 40_000 }, (_, index) => `<i class="a c${index}">x</i>`).join('')}`,
    ],
    [
      'many colors',
      Array.from(
        { length: 40_000 },
        (_, index) => `<i style="color:oklch(.5 .1 ${index / 200})">x</i>`,
      ).join(''),
    ],
  ];
  for (const [name, html] of slow) {
    test(`${name} cannot hold up the window`, async () => {
      const { html: written, milliseconds } = await clean(html, everything);
      expect(written).toContain('x');
      expect(milliseconds).toBeLessThan(5_000);
    });
  }
});
