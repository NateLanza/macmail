import { expect, test } from 'vitest';
import {
  afterChange,
  extendTo,
  missingPart,
  newTop,
  nothing,
  only,
  type Selection,
  selectAll,
  step,
  toggle,
} from './selection.ts';

const order = [10, 20, 30, 40, 50];
const ids = ({ selected }: Selection) => [...selected];
const none = new Set<number>();

test('a range goes from where it began to the message, in both directions', () => {
  const down = extendTo(only(20), order, 40);
  expect(ids(down)).toEqual([20, 30, 40]);
  const up = extendTo(down, order, 10);
  expect(ids(up)).toEqual([10, 20]);
  expect(up).toMatchObject({ anchor: 20, cursor: 10 });
  expect(ids(extendTo(nothing, order, 30))).toEqual([30]);
  expect(ids(extendTo(only(99), order, 30))).toEqual([30]);
});

test('one message is added or taken out, and the next range begins there', () => {
  const two = toggle(only(10), 40);
  expect(ids(two)).toEqual([10, 40]);
  expect(ids(toggle(two, 10))).toEqual([40]);
  expect(ids(extendTo(two, order, 50))).toEqual([40, 50]);
});

test('the arrow keys stop at both ends', () => {
  expect(ids(step(only(20), order, 1, false))).toEqual([30]);
  expect(ids(step(only(50), order, 1, false))).toEqual([50]);
  expect(ids(step(only(10), order, -1, false))).toEqual([10]);
  expect(ids(step(nothing, order, 1, false))).toEqual([10]);
  expect(step(nothing, [], 1, false)).toBe(nothing);
});

test('with Shift the arrow keys make a range longer and shorter', () => {
  const three = step(step(only(20), order, 1, true), order, 1, true);
  expect(ids(three)).toEqual([20, 30, 40]);
  expect(ids(step(three, order, -1, true))).toEqual([20, 30]);
});

test('all are selected, and the cursor stays', () => {
  const all = selectAll(only(30), order);
  expect(ids(all)).toEqual(order);
  expect(all.cursor).toBe(30);
});

test('after filing, the next one below is selected, or at the end the one above', () => {
  const after = (selected: number[], left: number[]) =>
    ids(
      afterChange(
        { selected: new Set(selected), anchor: selected[0], cursor: selected[0] },
        order,
        left,
        new Set(selected),
      ),
    );
  expect(after([20], [10, 30, 40, 50])).toEqual([30]);
  expect(after([20, 30], [10, 40, 50])).toEqual([40]);
  // Not the message between them, but the next below all of them.
  expect(after([20, 40], [10, 30, 50])).toEqual([50]);
  expect(after([50], [10, 20, 30, 40])).toEqual([40]);
  expect(after([30, 50], [10, 20, 40])).toEqual([40]);
  expect(after(order, [])).toEqual([]);
  // The next one went away at the same time.
  expect(after([20], [10, 40, 50])).toEqual([40]);
});

test('what stays in the list stays selected, whatever comes and goes', () => {
  const selection = only(30);
  expect(afterChange(selection, order, [5, ...order], none)).toBe(selection);
  // Someone who marks a message as read has filed nothing away.
  expect(afterChange(selection, order, order, new Set([30]))).toBe(selection);
  const some = { selected: new Set([20, 30]), anchor: 20, cursor: 20 };
  const left = afterChange(some, order, [10, 30, 40, 50], new Set([20]));
  expect(left).toEqual({ selected: new Set([30]), anchor: 30, cursor: 30 });
});

test('a message that went away by itself leaves nothing selected, and the keys go on from there', () => {
  const left = afterChange(only(30), order, [10, 20, 40, 50], none);
  expect(ids(left)).toEqual([]);
  expect(left.cursor).toBe(40);
  expect(ids(step(left, [10, 20, 40, 50], 1, false))).toEqual([40]);
});

test('what the user looks at stays in its place', () => {
  expect(newTop(order, [1, 2, ...order], 2)).toBe(4);
  expect(newTop(order, [10, 20, 40, 50], 2)).toBe(2);
  expect(newTop(order, [40, 50], 1)).toBe(0);
  expect(newTop(order, [10], 4)).toBe(0);
  expect(newTop(order, [], 4)).toBe(0);
  expect(newTop(order, [1, ...order], -1)).toBe(0);
});

test('only the part that is missing is read, and never too much at once', () => {
  const many = Array.from({ length: 10_000 }, (_, index) => index);
  const there = (from: number, to: number) => (id: number) => id >= from && id < to;
  expect(missingPart(many, () => false, 0, 20)).toEqual({ offset: 0, limit: 121 });
  expect(missingPart(many, () => false, 5_000, 5_020)).toEqual({ offset: 4_900, limit: 221 });
  expect(missingPart(many, there(0, 200), 150, 170)).toEqual({ offset: 200, limit: 71 });
  expect(missingPart(many, there(0, 200), 0, 20)).toBeUndefined();
  expect(missingPart(many, there(0, 200), 150, 170, 0)).toBeUndefined();
  expect(missingPart(many, () => false, 0, 9_999)?.limit).toBe(1_000);
  expect(missingPart([], () => false, 0, 20)).toBeUndefined();
});
