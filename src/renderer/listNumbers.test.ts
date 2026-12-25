import { expect, test } from 'vitest';
import { isNumbering, numberStyle, readMarker, writeNumber } from './listNumbers.ts';

test.each([
  [1, 'i'],
  [4, 'iv'],
  [9, 'ix'],
  [14, 'xiv'],
  [40, 'xl'],
  [90, 'xc'],
  [400, 'cd'],
  [1994, 'mcmxciv'],
  [3999, 'mmmcmxcix'],
])('%i is written %s in Roman numerals', (number, text) => {
  expect(writeNumber(number, 'i')).toBe(text);
  expect(writeNumber(number, 'I')).toBe(text.toUpperCase());
});

test.each([
  [1, 'a'],
  [26, 'z'],
  [27, 'aa'],
  [52, 'az'],
  [703, 'aaa'],
])('%i is written %s in letters', (number, text) => {
  expect(writeNumber(number, 'a')).toBe(text);
  expect(writeNumber(number, 'A')).toBe(text.toUpperCase());
});

test('what letters and numerals cannot say is written as a number', () => {
  expect(writeNumber(0, 'a')).toBe('0');
  expect(writeNumber(-3, 'I')).toBe('-3');
  expect(writeNumber(4000, 'i')).toBe('4000');
  expect(writeNumber(7, '1')).toBe('7');
});

test('the names of CSS say how a list counts, or that it does not', () => {
  expect(['lower-latin', 'upper-roman', 'decimal', 'hebrew'].map(numberStyle)).toEqual([
    'a',
    'I',
    '1',
    '1',
  ]);
  expect(['decimal-leading-zero', 'upper-alpha'].map(isNumbering)).toEqual([true, true]);
  expect(['disc', 'square'].map(isNumbering)).toEqual([false, false]);
  expect(['none', '"- "', 'constructor'].map(isNumbering)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
});

test.each([
  ['3.', 3, '1'],
  ['12)', 12, '1'],
  ['(4)', 4, '1'],
  ['7', 7, '1'],
  ['1.2.', 2, '1'],
  ['2.b)', 2, 'a'],
  ['a.', 1, 'a'],
  ['(C)', 3, 'A'],
  ['bb.', 28, 'a'],
  ['i.', 1, 'i'],
  ['IV.', 4, 'I'],
  ['xii)', 12, 'i'],
  ['  5.\u00a0\u00a0 ', 5, '1'],
])('the marker %s is a number', (marker, number, style) => {
  expect(readMarker(marker)).toEqual({ number, style });
});

test('a letter that is also a numeral follows the items before it', () => {
  expect(readMarker('i.', 'a')).toEqual({ number: 9, style: 'a' });
  expect(readMarker('c.', 'i')).toEqual({ number: 100, style: 'i' });
  expect(readMarker('d.')).toEqual({ number: 4, style: 'a' });
});

test.each(['·', 'o', '§', '•', '-', '–', '', 'Note.', '...', '.'])(
  'the marker %s is a bullet',
  (marker) => {
    expect(readMarker(marker)).toBeUndefined();
  },
);

test('a marker that was made to be slow is read at once', () => {
  const start = performance.now();
  readMarker(`${'1.'.repeat(100_000)}!`);
  readMarker(`${'a'.repeat(100_000)}!`);
  expect(performance.now() - start).toBeLessThan(500);
});
