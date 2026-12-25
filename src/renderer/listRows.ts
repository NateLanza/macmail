import type { RowIds } from '../shared/lists.ts';
import type { Selection } from './selection.ts';

/** The rows of a list. A row goes by the id of its newest message. */
export interface ListRows {
  order: readonly number[];
  /** The messages of the rows that have more than one, newest first. */
  members: ReadonlyMap<number, readonly number[]>;
  /** How many messages all rows have. */
  total: number;
}

export const noRows: ListRows = { order: [], members: new Map(), total: 0 };

export function toRows(list: readonly RowIds[]): ListRows {
  const members = new Map<number, readonly number[]>();
  let total = 0;
  const order = list.flatMap((row) => {
    if (typeof row === 'number') {
      total += 1;
      return row;
    }
    const [newest] = row;
    if (newest === undefined) return [];
    total += row.length;
    if (row.length > 1) members.set(newest, row);
    return newest;
  });
  return { order, members, total };
}

/** The messages of these rows. */
export const messagesOf = (
  { members }: Pick<ListRows, 'members'>,
  keys: readonly number[],
): number[] => keys.flatMap((key) => members.get(key) ?? key);

/** Says for a message which row has it. */
export function rowFinder({ order, members }: Omit<ListRows, 'total'>) {
  const rows = new Map(order.map((key) => [key, key]));
  for (const [key, ids] of members) for (const id of ids) rows.set(id, key);
  return (id: number) => rows.get(id);
}

/**
 * The same rows in a list that was read again. A conversation that has got a new message, or lost
 * its newest one, goes by another id then.
 */
export function followRows(
  selection: Selection,
  before: Omit<ListRows, 'total'>,
  after: Omit<ListRows, 'total'>,
): Selection {
  const { selected, anchor, cursor } = selection;
  if (cursor === undefined && selected.size === 0) return selection;
  const there = new Set(after.order);
  const keys = [...selected, anchor, cursor];
  if (keys.every((key) => key === undefined || there.has(key))) return selection;
  const rowWith = rowFinder(after);
  const follow = (key: number) =>
    messagesOf(before, [key]).flatMap((id) => rowWith(id) ?? [])[0] ?? key;
  return {
    selected: new Set([...selected].map(follow)),
    anchor: anchor === undefined ? undefined : follow(anchor),
    cursor: cursor === undefined ? undefined : follow(cursor),
  };
}
