/** What is chosen in a list of messages. Everything goes by id, because positions change. */
export interface Selection {
  selected: ReadonlySet<number>;
  /** Where a range begins that the Shift key extends. */
  anchor: number | undefined;
  /** Where the arrow keys go on from. */
  cursor: number | undefined;
}

export const nothing: Selection = { selected: new Set(), anchor: undefined, cursor: undefined };

export const only = (id: number): Selection => ({
  selected: new Set([id]),
  anchor: id,
  cursor: id,
});

type Order = readonly number[];

/** Both ends and all between them. */
function range(order: Order, from: number, to: number): Set<number> {
  const ends = [order.indexOf(from), order.indexOf(to)];
  if (ends.includes(-1)) return new Set([to]);
  return new Set(order.slice(Math.min(...ends), Math.max(...ends) + 1));
}

export function extendTo(selection: Selection, order: Order, id: number): Selection {
  const anchor = selection.anchor ?? selection.cursor ?? id;
  return { selected: range(order, anchor, id), anchor, cursor: id };
}

/** Adds one message, or takes it out. */
export function toggle({ selected }: Selection, id: number): Selection {
  const next = new Set(selected);
  if (!next.delete(id)) next.add(id);
  return { selected: next, anchor: id, cursor: id };
}

/** An arrow key: one step from the cursor, or with Shift the range up to there. */
export function step(
  selection: Selection,
  order: Order,
  by: 1 | -1,
  isExtending: boolean,
): Selection {
  const at = selection.cursor === undefined ? -1 : order.indexOf(selection.cursor);
  const isFresh = at === -1 || selection.selected.size === 0;
  const index = isFresh ? Math.max(0, at) : Math.min(order.length - 1, Math.max(0, at + by));
  const id = order[index];
  if (id === undefined) return selection;
  return isExtending ? extendTo(selection, order, id) : only(id);
}

export const selectAll = (selection: Selection, order: Order): Selection => ({
  selected: new Set(order),
  anchor: order[0],
  cursor: selection.cursor ?? order[0],
});

/**
 * The selection after the list was read again. When the user has filed the last of the selected
 * messages away (`filed`), the next one below them takes their place, or at the end the one above.
 * When they went away by themselves, nothing takes their place: a message that nobody asked for
 * would count as read.
 */
export function afterChange(
  selection: Selection,
  before: Order,
  after: Order,
  filed: ReadonlySet<number>,
): Selection {
  const { selected, anchor, cursor } = selection;
  if (cursor === undefined && selected.size === 0) return selection;
  const there = new Set(after);
  const left = [...selected].filter((id) => there.has(id));
  const isCursorThere = cursor === undefined || there.has(cursor);
  if (left.length === selected.size && isCursorThere) return selection;

  const isGone = (id: number) => selected.has(id) && !there.has(id);
  const from = selected.size > 0 ? before.findLastIndex(isGone) : before.indexOf(cursor ?? -1);
  const neighbour =
    before.slice(from + 1).find((id) => there.has(id)) ??
    before.slice(0, Math.max(0, from)).findLast((id) => there.has(id));
  if (left.length === 0 && neighbour !== undefined && [...selected].some((id) => filed.has(id))) {
    return only(neighbour);
  }
  const next = isCursorThere ? cursor : (left.at(-1) ?? neighbour);
  return {
    selected: new Set(left),
    anchor: anchor !== undefined && there.has(anchor) ? anchor : next,
    cursor: next,
  };
}

/**
 * Where the first visible message is after a change, so that what the user looks at stays in its
 * place. `top` is -1 for someone at the very top, who sees new mail come in.
 */
export function newTop(before: Order, after: Order, top: number): number {
  if (top < 0) return 0;
  const there = new Set(after);
  for (let index = top; index < before.length; index += 1) {
    const id = before[index];
    if (id !== undefined && there.has(id)) return after.indexOf(id);
  }
  return Math.max(0, Math.min(top, after.length - 1));
}

/** The part of a list that has to be read so that these rows and those near them are there. */
export function missingPart(
  order: Order,
  isThere: (id: number) => boolean,
  first: number,
  last: number,
  margin = 100,
): { offset: number; limit: number } | undefined {
  const from = Math.max(0, first - margin);
  const part = order.slice(from, last + margin + 1);
  const offset = part.findIndex((id) => !isThere(id));
  if (offset === -1) return undefined;
  const end = part.findLastIndex((id) => !isThere(id));
  return { offset: from + offset, limit: Math.min(1_000, end - offset + 1) };
}
