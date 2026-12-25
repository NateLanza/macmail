import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  allAccounts,
  type ConversationMessage,
  type FilingPlace,
  type ListQuery,
  type ListRow,
  type Mailbox,
  type RowIds,
} from '../../shared/lists.ts';
import type { Address, FolderRole, FoundMessage } from '../../shared/mail.ts';
import { toMatch } from './search.ts';
import { readSummary } from './views.ts';

const isFlagged = `instr(flags, '\\Flagged') > 0`;

/** A message in a list, as SQLite gives it: id, date, uid, conversation. */
type Entry = [id: number, date: number, uid: number, conversation: number];

/** In the order of a list. In one of several folders a message can come more than once. */
export function readList(database: DatabaseSync, query: ListQuery): RowIds[] {
  const entries = readEntries(database, query);
  // The parts are in order already, and sorting those is quick.
  entries.sort((a, b) => b[1] - a[1] || b[2] - a[2] || a[0] - b[0]);
  const rows = query.isByConversation ? byConversation(entries) : single(entries);
  return query.filters.length > 0 ? filtered(database, query, rows) : rows;
}

function single(entries: readonly Entry[]): RowIds[] {
  return [...new Set(entries.map(([id]) => id))];
}

function byConversation(entries: readonly Entry[]): RowIds[] {
  const seen = new Set<number>();
  const at = new Map<number, number>();
  const rows: RowIds[] = [];
  for (const [id, , , conversation] of entries) {
    if (seen.has(id)) continue;
    seen.add(id);
    const index = at.get(conversation);
    const row = index === undefined ? undefined : rows[index];
    if (index === undefined) at.set(conversation, rows.push(id) - 1);
    else if (Array.isArray(row)) row.push(id);
    else if (row !== undefined) rows[index] = [row, id];
  }
  return rows;
}

/** A row fits when for every filter one of its messages does. */
function filtered(database: DatabaseSync, query: ListQuery, rows: readonly RowIds[]): RowIds[] {
  const json = JSON.stringify(rows.flat());
  const matching = query.filters.map((filter) =>
    filter === 'attachments'
      ? readIds(
          database,
          `SELECT id FROM messages WHERE has_attachments = 1
            AND id IN (SELECT value FROM json_each(?))`,
          json,
        )
      : readIds(
          database,
          `SELECT message_id FROM (
            SELECT message_id, flags FROM json_each(?1) CROSS JOIN placements
              ON message_id = value AND is_hidden = 0
            UNION ALL
            SELECT message_id, flags FROM json_each(?1) CROSS JOIN shown ON message_id = value
          ) WHERE ${filter === 'flagged' ? isFlagged : `instr(flags, '\\Seen') = 0`}`,
          json,
        ),
  );
  const kept = new Set(query.kept);
  return rows.filter((row) => {
    const ids = typeof row === 'number' ? [row] : row;
    return matching.every((set) => ids.some((id) => set.has(id))) || ids.some((id) => kept.has(id));
  });
}

function readIds(database: DatabaseSync, sql: string, ...values: SQLInputValue[]): Set<number> {
  const statement = database.prepare(sql);
  statement.setReturnArrays(true);
  return new Set((statement.all(...values) as unknown as [number][]).map(([id]) => id));
}

function readEntries(database: DatabaseSync, query: ListQuery): Entry[] {
  const folders = wantedFolders(database, query);
  if (query.text !== null) return readMatches(database, query, folders);
  const isStarred = isFlaggedMailbox(query);
  const placements = isStarred
    ? `placements INDEXED BY placements_flagged WHERE ${isFlagged} AND`
    : 'placements WHERE';
  const statement = database.prepare(`
    SELECT message_id, date, uid, COALESCE(conversation_id, -message_id) FROM (
      SELECT message_id, date, uid FROM ${placements} is_hidden = 0 AND folder_id = ?1
      UNION ALL
      SELECT message_id, date, uid FROM shown
      WHERE folder_id = ?1 ${isStarred ? `AND ${isFlagged}` : ''}
      ORDER BY date DESC, uid DESC
    ) LEFT JOIN conversation_members USING (message_id)`);
  // An array for each row, because an object for each takes twice as long.
  statement.setReturnArrays(true);
  return folders.flatMap((folder) => statement.all(folder) as unknown as Entry[]);
}

function readMatches(database: DatabaseSync, query: ListQuery, folders: number[]): Entry[] {
  const match = toMatch(query.text ?? '');
  if (match === undefined) return [];
  const and = isFlaggedMailbox(query) ? `AND ${isFlagged}` : '';
  // The matches come first in the joins: SQLite cannot know how many there will be.
  const statement = database.prepare(`
    WITH matching AS MATERIALIZED (
      SELECT rowid AS id FROM search WHERE search MATCH ?1
      UNION SELECT value FROM json_each(?2)
    ),
    wanted AS MATERIALIZED (SELECT value AS id FROM json_each(?3))
    SELECT message_id, date, uid, COALESCE(conversation_id, -message_id) FROM (
      SELECT message_id, date, uid
      FROM matching CROSS JOIN placements ON message_id = matching.id AND is_hidden = 0
      WHERE folder_id IN wanted ${and}
      UNION ALL
      SELECT message_id, date, uid
      FROM shown WHERE message_id IN matching AND folder_id IN wanted ${and}
    ) LEFT JOIN conversation_members USING (message_id)`);
  statement.setReturnArrays(true);
  const found = JSON.stringify(query.found);
  return statement.all(match, found, JSON.stringify(folders)) as unknown as Entry[];
}

const isFlaggedMailbox = ({ account, folder, isEverywhere }: ListQuery) =>
  !isEverywhere && account === allAccounts && folder === 'flagged';

/** The ids of the folders whose messages can be in the list. */
function wantedFolders(database: DatabaseSync, query: ListQuery): number[] {
  const { account, folder, isEverywhere } = query;
  const isAnywhere = isEverywhere || isFlaggedMailbox(query);
  const rows = isAnywhere
    ? database
        .prepare("SELECT id FROM folders WHERE role IS NULL OR role NOT IN ('trash', 'junk')")
        .all()
    : account === allAccounts
      ? database.prepare('SELECT id FROM folders WHERE role = ?').all(folder)
      : database
          .prepare('SELECT id FROM folders WHERE account = ? AND path = ?')
          .all(account, folder);
  return rows.map(({ id }) => Number(id));
}

/** How many messages are in the mailbox of all flagged ones. */
export function countFlagged(database: DatabaseSync): number {
  const row = database
    .prepare(`
      WITH wanted AS (
        SELECT id FROM folders WHERE role IS NULL OR role NOT IN ('trash', 'junk')
      )
      SELECT COUNT(DISTINCT message_id) AS count FROM (
        SELECT message_id FROM placements INDEXED BY placements_flagged
        WHERE is_hidden = 0 AND ${isFlagged} AND folder_id IN wanted
        UNION ALL
        SELECT message_id FROM shown WHERE ${isFlagged} AND folder_id IN wanted
      )`)
    .get();
  return Number(row?.count);
}

/** Those of the messages that the user sees anywhere, with the folders that hold them. */
export function readFound(
  database: DatabaseSync,
  ids: readonly number[],
): Map<number, FoundMessage> {
  const json = JSON.stringify(ids);
  const places = Map.groupBy(
    database
      .prepare(`
        SELECT message_id, path, flags FROM (
          SELECT message_id, folder_id, flags FROM json_each(?1) CROSS JOIN placements
            ON message_id = value AND is_hidden = 0
          UNION ALL
          SELECT message_id, folder_id, flags FROM json_each(?1) CROSS JOIN shown ON message_id = value
        ) JOIN folders ON folders.id = folder_id
        ORDER BY path`)
      .all(json),
    ({ message_id }) => Number(message_id),
  );
  const rows = database
    .prepare('SELECT messages.* FROM json_each(?) CROSS JOIN messages ON messages.id = value')
    .all(json);
  return new Map(
    rows.flatMap((row): [number, FoundMessage][] => {
      const id = Number(row.id);
      const holding = places.get(id);
      if (!holding) return [];
      const folders = [...new Set(holding.map(({ path }) => String(path)))];
      const summary = readSummary({ ...row, flags: holding[0]?.flags });
      return [[id, { ...summary, account: String(row.account), folders }]];
    }),
  );
}

/** Left out are rows of which no message is there any more. */
export function readRows(database: DatabaseSync, rows: readonly number[][]): ListRow[] {
  const found = readFound(database, rows.flat());
  return rows.flatMap((ids): ListRow[] => {
    const messages = ids.flatMap((id) => found.get(id) ?? []);
    const [newest] = messages;
    if (!newest) return [];
    if (messages.length === 1) return [{ ...newest, count: 1 }];
    return [
      {
        ...newest,
        from: people(messages.map(({ from }) => from)),
        to: people(messages.map(({ to }) => to)),
        unread: messages.some(({ unread }) => unread),
        flagged: messages.some(({ flagged }) => flagged),
        hasAttachments: messages.some(({ hasAttachments }) => hasAttachments),
        size: messages.reduce((sum, { size }) => sum + size, 0),
        count: messages.length,
      },
    ];
  });
}

/** As many as anyone could read in a row. */
const mostPeople = 20;

/** Each address once, with those of the newest message first. */
function people(lists: readonly Address[][]): Address[] {
  const byAddress = new Map<string, Address>();
  for (const person of lists.flat()) {
    const key = person.address.toLowerCase() || person.name;
    if (!byAddress.has(key)) byAddress.set(key, person);
    if (byAddress.size === mostPeople) break;
  }
  return [...byAddress.values()];
}

/** Undefined when a message is not to be filed from there. */
type Rank = (role: FolderRole | null) => number | undefined;

/**
 * For a message that a search has found. A label or the Inbox comes before the places where Gmail
 * has everything, because leaving those means something else.
 */
const anywhere: Rank = (role) => {
  if (role === 'inbox') return 0;
  if (role === 'flagged') return 2;
  return role === 'all' ? 3 : 1;
};

/**
 * Where the messages of a list are filed from. In a mailbox of all accounts that is each account's
 * own folder of the kind, and elsewhere it depends on where the message is.
 */
export function placesToFile(
  database: DatabaseSync,
  { account, folder, isEverywhere }: Mailbox,
  ids: readonly number[],
): FilingPlace[] {
  if (account !== allAccounts && !isEverywhere) return [{ account, folder, ids: [...ids] }];
  const isByRole = !isEverywhere && folder !== 'flagged';
  const rank: Rank = isByRole ? (role) => (role === folder ? 0 : undefined) : anywhere;
  const places = new Map<string, FilingPlace>();
  for (const [id, { account, path }] of placesOf(database, ids, rank)) {
    const key = `${account}\n${path}`;
    const place = places.get(key) ?? { account, folder: path, ids: [] };
    place.ids.push(id);
    places.set(key, place);
  }
  return [...places.values()];
}

/** For each message the folder with the lowest rank, in the order of the ids. */
function placesOf(
  database: DatabaseSync,
  ids: readonly number[],
  rank: Rank,
): Map<number, { account: string; path: string }> {
  const rows = database
    .prepare(`
      SELECT message_id, account, path, role FROM (
        SELECT key, message_id, folder_id FROM json_each(?1) CROSS JOIN placements
          ON message_id = value AND is_hidden = 0
        UNION ALL
        SELECT key, message_id, folder_id FROM json_each(?1) CROSS JOIN shown ON message_id = value
      ) JOIN folders ON folders.id = folder_id
      ORDER BY key, path`)
    .all(JSON.stringify(ids));
  const best = new Map<number, { account: string; path: string; rank: number }>();
  for (const row of rows) {
    const id = Number(row.message_id);
    const its = rank(row.role as FolderRole | null);
    if (its === undefined || its >= (best.get(id)?.rank ?? Number.POSITIVE_INFINITY)) continue;
    best.set(id, { account: String(row.account), path: String(row.path), rank: its });
  }
  return best;
}

/**
 * The messages of a row, and those of the same conversation that are in Sent, oldest first. What
 * is in the list already is not there a second time as the copy in Sent.
 */
export function readConversation(
  database: DatabaseSync,
  query: Mailbox,
  ids: readonly number[],
): ConversationMessage[] {
  const context = database
    .prepare(`
      WITH asked AS (SELECT value AS id FROM json_each(?1)),
      own AS (
        SELECT DISTINCT conversation_id FROM conversation_members WHERE message_id IN asked
      ),
      sent AS (SELECT id, account FROM folders WHERE role = 'sent')
      SELECT messages.id FROM own
        CROSS JOIN conversation_members AS members USING (conversation_id)
        CROSS JOIN messages ON messages.id = members.message_id
      WHERE messages.id NOT IN asked
        AND EXISTS (
          SELECT 1 FROM sent WHERE sent.account = messages.account AND (
            EXISTS (
              SELECT 1 FROM placements
              WHERE message_id = messages.id AND folder_id = sent.id AND is_hidden = 0
            )
            OR EXISTS (SELECT 1 FROM shown WHERE message_id = messages.id AND folder_id = sent.id)
          )
        )
        AND (header_id IS NULL OR header_id NOT IN (
          SELECT header_id FROM messages WHERE id IN asked AND header_id IS NOT NULL
        ))`)
    .all(JSON.stringify(ids))
    .map(({ id }) => Number(id));
  const found = readFound(database, [...ids, ...context]);
  const folderOf = new Map(
    placesToFile(database, query, ids).flatMap(({ folder, ids: some }) =>
      some.map((id) => [id, folder] as const),
    ),
  );
  const inSent = placesOf(database, context, (role) => (role === 'sent' ? 0 : undefined));
  return [...found.values()]
    .map((message) => ({
      ...message,
      folder: folderOf.get(message.id) ?? inSent.get(message.id)?.path ?? '',
      isContext: !folderOf.has(message.id),
    }))
    .sort((a, b) => a.date - b.date || a.id - b.id);
}
