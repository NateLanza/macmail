import type { Rectangle, Size } from 'electron';

/** A display. The part of it that windows can use is without the menu bar and the Dock. */
export interface Area {
  bounds: Rectangle;
  workArea: Rectangle;
}

/**
 * Where a new window stands: over the middle of the window it belongs to, on the display with the
 * most of that window, and whole inside the part of it that windows can use. A window that is
 * larger than this part gets smaller. Undefined when there is no display.
 */
export function placeOver(
  { width, height }: Size,
  over: Rectangle,
  displays: readonly Area[],
): Rectangle | undefined {
  const area = displayOf(over, displays)?.workArea;
  if (!area) return undefined;
  const size = { width: Math.min(width, area.width), height: Math.min(height, area.height) };
  return {
    x: within(over.x + (over.width - size.width) / 2, area.x, area.width - size.width),
    y: within(over.y + (over.height - size.height) / 2, area.y, area.height - size.height),
    ...size,
  };
}

/**
 * A step to the right of a window of the same kind and below it. Where that would leave the display
 * at one side, it begins again at the other. So on a small display there is still room for some.
 */
export function placeBeside(
  size: Size,
  beside: Rectangle,
  displays: readonly Area[],
  step: number,
): Rectangle | undefined {
  const area = displayOf(beside, displays)?.workArea;
  if (!area) return undefined;
  const width = Math.min(size.width, area.width);
  const height = Math.min(size.height, area.height);
  const x = beside.x + step;
  const y = beside.y + step;
  const fitsX = x >= area.x && x + width <= area.x + area.width;
  const fitsY = y >= area.y && y + height <= area.y + area.height;
  return { x: fitsX ? x : area.x, y: fitsY ? y : area.y, width, height };
}

/**
 * Goes on with such steps while a window of the same kind stands there already, so that none lies
 * exactly over another.
 */
export function placeFree(
  place: Rectangle,
  taken: readonly Rectangle[],
  displays: readonly Area[],
  step: number,
): Rectangle {
  const isTaken = ({ x, y }: Rectangle) =>
    taken.some((one) => Math.max(Math.abs(one.x - x), Math.abs(one.y - y)) < step / 2);
  let free = place;
  // On a small display the steps can come back to where they began.
  for (let steps = 0; steps < taken.length && isTaken(free); steps += 1) {
    free = placeBeside(place, free, displays, step) ?? free;
  }
  return free;
}

/** The one with the most of the window, and for a window outside of all of them the nearest. */
function displayOf(window: Rectangle, displays: readonly Area[]): Area | undefined {
  const [most] = displays.toSorted(
    (a, b) =>
      shared(window, b.bounds) - shared(window, a.bounds) ||
      distance(window, a.bounds) - distance(window, b.bounds),
  );
  return most;
}

const overlap = (from: number, length: number, other: number, otherLength: number) =>
  Math.min(from + length, other + otherLength) - Math.max(from, other);

const shared = (a: Rectangle, b: Rectangle) =>
  Math.max(0, overlap(a.x, a.width, b.x, b.width)) *
  Math.max(0, overlap(a.y, a.height, b.y, b.height));

const distance = (a: Rectangle, b: Rectangle) =>
  Math.hypot(
    Math.max(0, -overlap(a.x, a.width, b.x, b.width)),
    Math.max(0, -overlap(a.y, a.height, b.y, b.height)),
  );

/** Never the minus zero that rounding can give: for Electron that is no place at all. */
const within = (value: number, least: number, room: number) =>
  Math.round(Math.max(least, Math.min(least + room, value))) || 0;
