import { expect, test } from 'vitest';
import { defaultPasting, pastingChoices } from './pasting.ts';

test('only links and bulleted lists are kept by default', () => {
  const kept = Object.entries(defaultPasting).flatMap(([kind, isOn]) => (isOn ? [kind] : []));
  expect(kept).toEqual(['links', 'bulletedLists']);
});

test('a missing choice gets its default, and the others stay', () => {
  expect(pastingChoices.parse({})).toEqual(defaultPasting);
  expect(pastingChoices.parse({ links: false, bold: true })).toEqual({
    ...defaultPasting,
    links: false,
    bold: true,
  });
});

test('a choice is yes or no, and unknown ones are left out', () => {
  expect(pastingChoices.safeParse({ bold: 'yes' }).success).toBe(false);
  expect(pastingChoices.parse({ blink: true })).toEqual(defaultPasting);
});
