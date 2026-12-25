import { expect, test } from 'vitest';
import { textToHtml } from './plainText.ts';

const inside = (text: string) =>
  textToHtml(text).replace(/^<div style="white-space: pre-wrap">(.*)<\/div>$/s, '$1');
const links = (text: string) =>
  [...textToHtml(text).matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].map(([, to, shown]) => [
    to,
    shown,
  ]);

test('keeps line breaks and spaces, and nothing becomes a tag', () => {
  expect(inside('  one\n\n\ttwo <b>&amp;</b> "three"')).toBe(
    '  one\n\n\ttwo &lt;b&gt;&amp;amp;&lt;/b&gt; &quot;three&quot;',
  );
});

test.each([
  ['See https://example.com/a?b=1&c=2.', 'https://example.com/a?b=1&amp;c=2'],
  ['(https://example.com/a)', 'https://example.com/a'],
  ['https://example.com/a_(b)', 'https://example.com/a_(b)'],
  ['(see https://example.com/a_(b)).', 'https://example.com/a_(b)'],
  ['<https://example.com/a>', 'https://example.com/a'],
  ['Is it HTTP://EXAMPLE.COM?!', 'HTTP://EXAMPLE.COM'],
])('finds the address in: %s', (text, address) => {
  expect(links(text)).toEqual([[address, address]]);
});

test('an address without its beginning still leads somewhere', () => {
  expect(links('www.example.com, please')).toEqual([['http://www.example.com', 'www.example.com']]);
});

test('finds mail addresses', () => {
  expect(links('Write to kim.o+x@mail.example.com.')).toEqual([
    ['mailto:kim.o+x@mail.example.com', 'kim.o+x@mail.example.com'],
  ]);
  expect(links('mailto:kim@example.com')).toEqual([['mailto:kim@example.com', 'kim@example.com']]);
  expect(links('grüße@bücher.example')).toEqual([
    ['mailto:grüße@bücher.example', 'grüße@bücher.example'],
  ]);
  expect(links('a@b, @kim, 5@6.7')).toEqual([]);
});

test('no other kind of address becomes a link', () => {
  expect(
    links('javascript:alert(1) file:///etc/hosts data:text/html,x xhttps://a.example'),
  ).toEqual([]);
  expect(links('https://example.com/"onclick="x')).toEqual([
    ['https://example.com/', 'https://example.com/'],
  ]);
});

test('long texts take no time', () => {
  const started = performance.now();
  for (const piece of ['a', 'a.', '@', 'a@', 'a@a.', 'http://', '(', ').', 'www.']) {
    textToHtml(piece.repeat(200_000));
  }
  expect(performance.now() - started).toBeLessThan(5_000);
});
