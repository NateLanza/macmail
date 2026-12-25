import { expect, test } from 'vitest';
import { followRows, messagesOf, toRows } from './listRows.ts';
import { only } from './selection.ts';

test('a row goes by its newest message and stands for all of them', () => {
  const rows = toRows([9, [8, 5, 1], [7], []]);
  expect(rows.order).toEqual([9, 8, 7]);
  expect(rows.total).toBe(5);
  expect(messagesOf(rows, [8, 7])).toEqual([8, 5, 1, 7]);
});

test('what is selected stays selected when its conversation goes by another message', () => {
  const before = toRows([9, [8, 5, 1], 7]);
  const follow = (key: number, after: (number | number[])[]) => [
    ...followRows(only(key), before, toRows(after)).selected,
  ];
  // It gets a message, loses its newest one, and joins another.
  expect(follow(8, [[10, 8, 5, 1], 9, 7])).toEqual([10]);
  expect(follow(8, [9, 7, [5, 1]])).toEqual([5]);
  expect(
    follow(7, [
      [9, 7],
      [8, 5, 1],
    ]),
  ).toEqual([9]);
  // Nothing of it is there any more, so the list decides what comes next.
  expect(follow(8, [9, 7])).toEqual([8]);
});
