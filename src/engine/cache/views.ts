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
      total: Number(row.total),
      unread: Number(row.unread),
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
    .prepare('SELECT COUNT(*) AS total FROM placements WHERE folder_id = ?')
    .get(id);
  // The rows before the page are skipped in the index alone, before anything else is read.
  const rows = database
    .prepare(`
      SELECT messages.*, placements.flags
      FROM (
        SELECT uid, date FROM placements WHERE folder_id = ?1
        ORDER BY date DESC, uid DESC LIMIT ?2 OFFSET ?3
      ) AS page
      JOIN placements ON placements.folder_id = ?1 AND placements.uid = page.uid
      JOIN messages ON messages.id = placements.message_id
      ORDER BY page.date DESC, page.uid DESC`)
    .all(id, limit, offset);
  return { total: Number(count?.total), messages: rows.map(readSummary) };
}

export function readDetails(database: DatabaseSync, id: number): MessageDetails | undefined {
  const row = database
    .prepare(`
      SELECT messages.*,
        EXISTS (SELECT 1 FROM bodies WHERE bodies.message_id = messages.id) AS downloaded
      FROM messages WHERE id = ?`)
    .get(id);
  const places = database
    .prepare(`
      SELECT path, flags FROM placements JOIN folders ON folders.id = folder_id
      WHERE message_id = ? ORDER BY path`)
    .all(id);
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
    folders: places.map(({ path }) => String(path)),
    downloaded: row.downloaded === 1,
  };
}

function readSummary(row: Row): MessageSummary {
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
