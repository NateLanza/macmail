import { expect, test } from 'vitest';
import { type Area, placeBeside, placeFree, placeOver } from './placement.ts';

/** With a menu bar of 30 points, as on a Mac. */
const display = (x: number, y: number, width: number, height: number): Area => ({
  bounds: { x, y, width, height },
  workArea: { x, y: y + 30, width, height: height - 30 },
});
const primary = display(0, 0, 1_440, 900);
const right = display(1_440, -200, 1_920, 1_080);
const left = display(-1_920, 0, 1_920, 1_080);
const above = display(0, -1_080, 1_920, 1_080);
const size = { width: 780, height: 640 };

test.each([
  ['the primary display', primary, { x: 200, y: 100, width: 1_000, height: 700 }, [310, 130]],
  ['one at the right', right, { x: 1_800, y: 0, width: 1_100, height: 720 }, [1_960, 40]],
  ['one at the left', left, { x: -1_500, y: 200, width: 1_100, height: 720 }, [-1_340, 240]],
  ['one above', above, { x: 100, y: -900, width: 1_100, height: 720 }, [260, -860]],
])('a window opens in the middle over its own, on %s', (_, area, over, [x, y]) => {
  const displays = [primary, right, left, above].filter((one) => one === area || one === primary);
  const place = placeOver(size, over, displays);
  expect(place).toEqual({ x, y, ...size });
});

test('it opens on the display with the most of a window that is on two of them', () => {
  const over = { x: 1_300, y: 100, width: 1_100, height: 720 };
  expect(placeOver(size, over, [primary, right])).toEqual({ x: 1_460, y: 140, ...size });
  // Its middle is on the primary display, and it is moved until it is there as a whole.
  const before = { x: 800, y: 100, width: 1_100, height: 720 };
  expect(placeOver(size, before, [primary, right])).toEqual({ x: 660, y: 140, ...size });
});

test('it stays below the menu bar and inside the display when its own window is in a corner', () => {
  const upper = { x: -300, y: 30, width: 400, height: 300 };
  expect(placeOver(size, upper, [primary])).toEqual({ x: 0, y: 30, ...size });
  const lower = { x: 1_300, y: 800, width: 400, height: 300 };
  expect(placeOver(size, lower, [primary])).toEqual({ x: 660, y: 260, ...size });
});

test('it gets no larger than what the display has room for', () => {
  const small = display(1_440, 0, 700, 500);
  const over = { x: 1_500, y: 50, width: 500, height: 400 };
  const place = { x: 1_440, y: 30, width: 700, height: 470 };
  expect(placeOver(size, over, [primary, small])).toEqual(place);
  expect(placeBeside(size, over, [primary, small], 24)).toEqual(place);
});

test('for a window that no display shows, the nearest one is taken', () => {
  const gone = { x: 4_000, y: 100, width: 800, height: 600 };
  expect(placeOver(size, gone, [primary, right])?.x).toBe(1_440 + 1_920 - 780);
  expect(placeOver(size, gone, [])).toBeUndefined();
  expect(placeBeside(size, gone, [], 24)).toBeUndefined();
});

test('the next one is a step away, and begins again at the other side at the edge', () => {
  const first = { x: 1_960, y: 40, ...size };
  expect(placeBeside(size, first, [primary, right], 24)).toEqual({ x: 1_984, y: 64, ...size });
  const last = { x: 2_570, y: 200, ...size };
  expect(placeBeside(size, last, [primary, right], 24)).toEqual({ x: 1_440, y: 224, ...size });
  const low = { x: 2_570, y: 230, ...size };
  expect(placeBeside(size, low, [primary, right], 24)).toEqual({ x: 1_440, y: -170, ...size });
});

test('no place has a minus zero, which Electron does not take', () => {
  const over = { x: -0.5, y: 200, width: 780, height: 640 };
  const flat = { bounds: primary.bounds, workArea: { x: -100, y: 0, width: 2_000, height: 900 } };
  expect(Object.is(placeOver(size, over, [flat])?.x, 0)).toBe(true);
});

test('it goes on while one of its kind stands there, and ends on a display without room', () => {
  const place = { x: 310, y: 130, ...size };
  const at = (steps: number) => ({ x: 310 + steps * 24, y: 130 + steps * 24, ...size });
  expect(placeFree(place, [], [primary], 24)).toEqual(place);
  expect(placeFree(place, [at(3)], [primary], 24)).toEqual(place);
  expect(placeFree(place, [at(1), at(0)], [primary], 24)).toEqual(at(2));
  // Moved by the user, but by less than one can see.
  expect(placeFree(place, [{ ...at(0), x: 312 }], [primary], 24)).toEqual(at(1));
  // Low, so the third begins again at the top, and not where the first is.
  const low = display(0, 0, 1_024, 700);
  const top = { x: 0, y: 30, ...size };
  const second = { x: 24, y: 54, ...size };
  expect(placeFree(top, [top], [low], 24)).toEqual(second);
  expect(placeFree(top, [top, second], [low], 24)).toEqual({ ...top, x: 48 });
  const tiny = display(0, 0, 780, 670);
  const only = { x: 0, y: 30, ...size };
  expect(placeFree(only, [only, only], [tiny], 24)).toEqual(only);
});
