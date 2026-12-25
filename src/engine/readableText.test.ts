import { expect, test } from 'vitest';
import { htmlToText, readText } from './readableText.ts';

const words = (html: string) => htmlToText(html, 200_000).trim().split(/\s+/).join(' ');
const read = (lines: string[], most = 200_000) => readText(Buffer.from(lines.join('\r\n')), most);

test('blocks keep words apart, and marks inside a word do not', () => {
  expect(words('<p>One</p><p>two</p><ul><li>three<li>four</ul>five<br>six<td>seven')).toBe(
    'One two three four five six seven',
  );
  expect(words('<b>H</b>el<span class="x">lo</span> w<wbr>orld')).toBe('Hello world');
});

test('what a reader does not see is left out', () => {
  expect(words('<title>Tab</title><STYLE>p{a:"</p>"}</STYLE >a<script>1<2</script\n>b')).toBe(
    'a b',
  );
  expect(words('a<!-- <p>no</p> -->b<!-->c<!--[if !mso]><!-->d<!--<![endif]-->e<![x]>f')).toBe(
    'abcdef',
  );
  expect(words(`<a title="1 > 0" href='x?a="b">'>link</a><img alt=no><p x=a"b>end`)).toBe(
    'link end',
  );
});

test('a sign that begins no tag is text, and what is never closed ends the text', () => {
  expect(words('1 < 2 <3 a<')).toBe('1 < 2 <3 a<');
  expect(words('a<p title="no > no')).toBe('a');
  for (const open of ['<!--', '<script>', '<style>', '<p', '</p', '<!x']) {
    expect(words(`a ${open} no`), open).toBe('a');
  }
});

test('entities are decoded', () => {
  expect(
    words('caf&eacute; &Auml;rger &#8364;5 &#xe9;&#X65; Stra&szlig;e &omega;').normalize(),
  ).toBe('café Ärger €5 ée Straße ω');
  expect(words('a&nbsp;b&nbsp c&mdash;d in&shy;side &#138;koda')).toBe('a b c d inside Škoda');
  expect(words('R&D &constructor; &#99999999999; &#xd800; AT&amp;T')).toMatch(/^R&D \S AT T$/);
});

test('hostile HTML takes no longer than its length allows', () => {
  const start = performance.now();
  for (const piece of ['<', '<!--', '<a href="', '<script>', '<p a=', '&', '&#', '</', '<p "\'>']) {
    htmlToText(piece.repeat(200_000), 200_000);
  }
  expect(performance.now() - start).toBeLessThan(3000);
});

const parts = (type: string, ...contents: string[][]) => [
  `Content-Type: multipart/${type}; boundary=cut`,
  '',
  ...contents.flatMap((lines) => ['--cut', ...lines]),
  '--cut--',
  '',
];
const plain = (text: string) => ['Content-Type: text/plain', '', text];
const html = (text: string) => ['Content-Type: text/html', '', text];

test('the plain text is preferred, unless it is empty', async () => {
  const both = await read(parts('alternative', plain('Plain'), html('<p>Rich</p>')));
  expect(both.body.trim()).toBe('Plain');
  const empty = await read(parts('alternative', plain('  '), html('<p>Rich</p>')));
  expect(empty.body.trim()).toBe('Rich');
});

test('an HTML part with a plain footer is read without the addresses of its links', async () => {
  const link = html('<a href="https://hidden.example/">Shown</a>');
  const { body } = await read(parts('mixed', link, plain('Footer')));
  expect(body.split(/\s+/).filter(Boolean)).toEqual(['Shown', 'Footer']);
});

test('of an attached message only the name counts', async () => {
  const attached = [
    'Content-Type: message/rfc822; name="Old letter.eml"',
    '',
    'Subject: Inner',
    '',
    'Secret',
  ];
  const { body, attachments } = await read(parts('mixed', plain('Outer'), attached));
  expect(body.trim()).toBe('Outer');
  expect(attachments).toBe('Old letter.eml');
});

test('only the beginning of a very long text is read', async () => {
  expect((await read(plain('word '.repeat(1000)), 100)).body).toHaveLength(100);
  expect((await read(html('<p>word</p>'.repeat(1000)), 100)).body).toHaveLength(100);
});
