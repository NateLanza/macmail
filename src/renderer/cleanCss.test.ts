import { expect, test } from 'vitest';
import { cleanCss, isRemote, namesRemote, withoutTags } from './cleanCss.ts';

const picture = 'data:image/png;base64,AAAA';
const clean = (style: string) => cleanCss(style, new Map([['logo@example.com', picture]]));

test.each([
  ['a { color: red; margin: 0 auto }', 'a { color: red; margin: 0 auto }'],
  ['a > b::before { content: "\\201C url(x)" }', 'a > b::before { content: "\\201C url(x)" }'],
  ['a { width: calc((1px + 2px) * 3) }', 'a { width: calc((1px + 2px) * 3) }'],
  [`a { background: url(${picture}) }`, `a { background: url("${picture}") }`],
  ['a { background: url(cid:logo%40example.com) }', `a { background: url("${picture}") }`],
  ["a { background: url( 'CID:logo@example.com' ) }", `a { background: url("${picture}") }`],
  ['a { background: url(cid:other) #fff }', 'a { background: none #fff }'],
  ['a { background: url(data:image/svg+xml,http://x.example) }', 'a { background: none }'],
  ['a { background: url(local.png) }', 'a { background: none }'],
])('keeps what is in the message: %s', (style, css) => {
  expect(clean(style)).toEqual({ css, remote: 0 });
});

test.each([
  'url(https://t.example/a)',
  'url("https://t.example/a")',
  "url( 'https://t.example/a' )",
  'url(//t.example/a)',
  'url(\\\\\\\\t.example/a)',
  'url("https://t.example/a',
  'URL(HTTPS://t.example/a)',
  'u\\72l(https://t.example/a)',
  '\\75 rl(https://t.example/a)',
  '\\000075RL(https://t.example/a)',
  'url(h\\74tps://t.example/a)',
  'image-set("https://t.example/a" 1x, "https://t.example/b" 2x)',
  '-webkit-image-set(url(https://t.example/a) 1x, url(https://t.example/b) 2x)',
  'image-set(linear-gradient(red, blue) 1x, "https://t.example/a" 2x)',
  'src("https://t.example/a")',
])('takes out and counts: %s', (value) => {
  const { css, remote } = clean(`a { background: ${value}; color: red }`);
  expect(css).toMatch(/^a \{ background: none/);
  expect(css).not.toMatch(/example|http/i);
  expect(remote).toBe(1);
});

test.each([
  '@import "https://t.example/a.css";',
  '@import url(https://t.example/a.css) screen;',
  '@import url("https://t.example/a;b.css") layer(x) supports(display: grid);',
  '@IMPORT//t.example/a.css;',
  "@\\69mport 'https://t.example/a.css';",
  '@import/**/"//t.example/a.css";',
])('takes out and counts: %s', (rule) => {
  expect(clean(`${rule} b { color: red }`).css.trim()).toBe('b { color: red }');
});

test('an import without an end takes the rest with it', () => {
  expect(clean('@import "https://t.example/a.css"')).toEqual({ css: '', remote: 1 });
});

test('counts each address once, fonts too', () => {
  const { css, remote } = clean(`
    @import 'https://t.example/1.css';
    @font-face { font-family: a; src: url(https://t.example/2.woff) format("woff") }
    a { background: url(https://t.example/3.png), url(https://t.example/4.png) }`);
  expect(remote).toBe(4);
  expect(css).not.toContain('example');
});

test('comments go, and so do the signs that hide a style from old browsers', () => {
  expect(clean('<!-- a { color: red } --> /* </style><script> */ b {}').css).not.toMatch(/[<>*]/);
  // What is left must not join up to a new tag.
  expect(clean('<<!--/style>').css).toBe('< /style>');
  expect(clean('</* */style>').css).toBe('< style>');
  expect(clean('a { background: url/**/(https://t.example/a) }').remote).toBe(0);
});

test('the colors that a message has for the dark do not come', () => {
  expect(clean('@media (prefers-color-scheme: dark) { a { color: white } }').css).toBe(
    '@media (no-color-scheme: dark) { a { color: white } }',
  );
});

test('long and broken styles take no time', () => {
  const started = performance.now();
  for (const piece of ['url(', '@import ', '/*', '"', '\\', 'image-set(', 'a', '((((', '<!--']) {
    clean(piece.repeat(200_000));
  }
  expect(performance.now() - started).toBeLessThan(5_000);
});

test('tells addresses of other computers from others', () => {
  for (const address of ['http://a', ' HTTPS:a', '//a', '\\\\a', '/\\a', 'ht\ntps://a']) {
    expect(isRemote(address)).toBe(true);
  }
  for (const address of ['a.png', '/a.png', 'cid:a', 'file:///a', 'data:image/png,//a']) {
    expect(isRemote(address)).toBe(false);
  }
  expect(namesRemote('a.png 1x, https://t.example/a 2x')).toBe(true);
  expect(namesRemote('a.png 1x')).toBe(false);
});

test('no style can end early, and its escapes stay what they are', () => {
  expect(withoutTags('a { content: "</style><img>" }')).toBe(
    String.raw`a { content: "\3c /style>\3c img>" }`,
  );
  expect(withoutTags(String.raw`.a\<b, .c\\ { content: "\\</style>\"" }`)).toBe(
    String.raw`.a\3c b, .c\\ { content: "\\\3c /style>\"" }`,
  );
  for (const css of ['p { color: red }', '@media (width < 600px) { p { color: red } }']) {
    expect(withoutTags(css)).toBe(css);
  }
});

test('a style with brackets deep inside others is left out, whatever stands between them', () => {
  const usual =
    '@media all { @supports (color: red) { a:not(.b) { width: calc((1px + 2px) * 2) } } }';
  expect(clean(usual.repeat(1_000)).css).toBe(usual.repeat(1_000));
  for (const one of [
    'a{',
    'a{b:"}";',
    "a{b:'}';",
    'a{b:\\};',
    'a{b:url("}");',
    'a{b:[}];',
    'x(',
    '[',
  ]) {
    expect(clean(one.repeat(1_000)).css, one).toBe('');
  }
  // A text ends with its line.
  expect(clean(`a{b:"\n${'a{'.repeat(1_000)}`).css).toBe('');
});

test('an escaped bracket is a part of a name, and what comes after too many is still counted', () => {
  const names = String.raw`.a\( { color: red } .b\[ { color: red } .c\{ { color: red } `.repeat(
    200,
  );
  expect(clean(names).css).toBe(names);
  const left = String.raw`a { background: image-set(\( 1x) } p { color: red }`;
  expect(clean(left).css).toBe('a { background: none } p { color: red }');
  const deep = `${'a{'.repeat(200)}background: url(https://t.example/a.png)`;
  expect(clean(deep)).toEqual({ css: '', remote: 1 });
  const addresses = new Set<string>();
  cleanCss(deep, undefined, addresses);
  expect(addresses.size).toBe(0);
});
