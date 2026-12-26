import { expect, test } from 'vitest';
import { isTooDeep, withoutTags } from './darkColors.ts';

// What needs the browser's own reading of styles is tested in tests/e2e/darkMail.spec.ts.

test('no style can end early, and its escapes stay what they are', () => {
  expect(withoutTags('a { content: "</style><img>" }')).toBe(
    String.raw`a { content: "\3c /style>\3c img>" }`,
  );
  expect(withoutTags(String.raw`.a\<b, .c\\ { content: "\\</style>\"" }`)).toBe(
    String.raw`.a\3c b, .c\\ { content: "\\\3c /style>\"" }`,
  );
  expect(withoutTags('p { color: red }')).toBe('p { color: red }');
});

test('brackets deep inside others are noticed, whatever stands between them', () => {
  const usual =
    '@media all { @supports (color: red) { a:not(.b) { width: calc((1px + 2px) * 2) } } }';
  expect(isTooDeep(usual.repeat(1_000))).toBe(false);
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
    expect(isTooDeep(one.repeat(1_000)), one).toBe(true);
  }
  // A text ends with its line.
  expect(isTooDeep(`a{b:"\n${'a{'.repeat(1_000)}`)).toBe(true);
});
