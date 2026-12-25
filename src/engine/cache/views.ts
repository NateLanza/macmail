import type { DatabaseSync } from 'node:sqlite';
import type {
  Address,
  FolderRole,
  MailFolder,
  MessageDetails,
  MessagePage,
  MessageSummary,
} from '../../shared/mail.ts';

type Row = Record<string, unknown>;

/** The folders of an account, by path. */
export function readFolders(database: DatabaseSync, account: string): MailFolder[] {
  return database
    .prepare('SELECT * FROM folders WHERE account = ? ORDER BY path')
    .all(account)
    .map((row) => ({
      path: String(row.path),
      name: String(row.name),
      delimiter: String(row.delimiter),
      role: row.role as FolderRole | null,
      selectable: row.selectable === 1,
      total: Math.max(0, Number(row.total) + Number(row.total_shift)),
      unread: Math.max(0, Number(row.unread) + Number(row.unread_shift)),
    }));
}

/** Part of a folder's messages, newest first. */
export function readPage(
  database: DatabaseSync,
  account: string,
  path: string,
  offset: number,
  limit: number,
): MessagePage {
  const folder = database
    .prepare('SELECT id FROM folders WHERE account = ? AND path = ?')
    .get(account, path);
  if (!folder) return { total: 0, messages: [] };
  const id = Number(folder.id);
  const count = database
    .prepare(`
      SELECT (SELECT COUNT(*) FROM placements WHERE folder_id = ?1 AND is_hidden = 0)
        + (SELECT COUNT(*) FROM shown WHERE folder_id = ?1) AS total`)
    .get(id);
  // The rows before the page are skipped in two indexes alone, before anything else is read.
  const rows = database
    .prepare(`
      SELECT messages.*, COALESCE(shown.flags, placements.flags) AS flags
      FROM (
        SELECT date, uid, 0 AS shown_id FROM placements WHERE folder_id = ?1 AND is_hidden = 0
        UNION ALL
        SELECT date, uid, message_id FROM shown WHERE folder_id = ?1
        ORDER BY date DESC, uid DESC LIMIT ?2 OFFSET ?3
      ) AS page
      LEFT JOIN shown ON shown.folder_id = ?1 AND shown.message_id = page.shown_id
      LEFT JOIN placements
        ON page.shown_id = 0 AND placements.folder_id = ?1 AND placements.uid = page.uid
      JOIN messages ON messages.id = COALESCE(shown.message_id, placements.message_id)
      ORDER BY page.date DESC, page.uid DESC, page.shown_id`)
    .all(id, limit, offset);
  return { total: Number(count?.total), messages: rows.map(readSummary) };
}

/** The ids of a folder's messages, in the order of its pages. */
export function readIds(database: DatabaseSync, account: string, path: string): number[] {
  return database
    .prepare(`
      SELECT message_id, date, uid, 0 AS shown_id FROM placements
      WHERE is_hidden = 0
        AND folder_id = (SELECT id FROM folders WHERE account = ?1 AND path = ?2)
      UNION ALL
      SELECT message_id, date, uid, message_id FROM shown
      WHERE folder_id = (SELECT id FROM folders WHERE account = ?1 AND path = ?2)
      ORDER BY date DESC, uid DESC, shown_id`)
    .all(account, path)
    .map((row) => Number(row.message_id));
}

export function readDetails(database: DatabaseSync, id: number): MessageDetails | undefined {
  const row = database
    .prepare(`
      SELECT messages.*,
        EXISTS (SELECT 1 FROM bodies WHERE bodies.message_id = messages.id) AS downloaded
      FROM messages WHERE id = ?`)
    .get(id);
  const places = readPlaces(database, id);
  const [place] = places;
  if (!row || !place) return undefined;
  return {
    ...readSummary({ ...row, flags: place.flags }),
    cc: readAddresses(row.cc),
    bcc: readAddresses(row.bcc),
    replyTo: readAddresses(row.reply_to),
    sentAt: row.sent_at as number | null,
    messageId: row.header_id as string | null,
    inReplyTo: row.in_reply_to as string | null,
    references: String(row.reference_ids).split(' ').filter(Boolean),
    folders: places.map(({ path }) => path),
    downloaded: row.downloaded === 1,
  };
}

/** The Message-IDs of those that have one, by the messages' own ids. */
export function readHeaderIds(database: DatabaseSync, ids: readonly number[]): Map<number, string> {
  const rows = database
    .prepare(`
      SELECT messages.id, header_id FROM json_each(?) JOIN messages ON messages.id = value
      WHERE header_id IS NOT NULL`)
    .all(JSON.stringify(ids));
  return new Map(rows.map((row) => [Number(row.id), String(row.header_id)]));
}

/** The folders in which the user sees a message, and its flags in each. */
export function readPlaces(database: DatabaseSync, id: number): { path: string; flags: string }[] {
  return database
    .prepare(`
      SELECT path, flags FROM (
        SELECT folder_id, flags FROM placements WHERE message_id = ?1 AND is_hidden = 0
        UNION ALL
        SELECT folder_id, flags FROM shown WHERE message_id = ?1
      ) JOIN folders ON folders.id = folder_id
      ORDER BY path`)
    .all(id)
    .map(({ path, flags }) => ({ path: String(path), flags: String(flags) }));
}

export function readSummary(row: Row): MessageSummary {
  const flags = new Set(String(row.flags).split(' '));
  return {
    id: Number(row.id),
    subject: String(row.subject),
    from: readAddresses(row.sender),
    to: readAddresses(row.recipients),
    date: Number(row.date),
    unread: !flags.has('\\Seen'),
    flagged: flags.has('\\Flagged'),
    answered: flags.has('\\Answered'),
    draft: flags.has('\\Draft'),
    hasAttachments: row.has_attachments === 1,
    size: Number(row.size),
  };
}

const readAddresses = (value: unknown): Address[] => JSON.parse(String(value));
