import type { DatabaseSync } from 'node:sqlite';
import type { Address, FolderRole, MailFolder } from '../../shared/mail.ts';
import { transaction } from './schema.ts';

export type FolderInfo = Omit<MailFolder, 'total' | 'unread'>;

/** What a server says about a folder without opening it. */
export interface FolderState {
  uidValidity: number;
  uidNext: number;
  /** Null when the server does not number its changes (CONDSTORE). */
  highestModseq: string | null;
  total: number;
  unread: number;
}

export interface CachedFolder extends FolderInfo {
  id: number;
  /** As of the last time its messages were brought up to date. Null before the first time. */
  state: FolderState | null;
}

/** The parts of a message that never change. */
export interface Headers {
  size: number;
  hasAttachments: boolean;
  subject: string;
  from: Address[];
  to: Address[];
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
  sentAt: number | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
}

export interface FolderMessage {
  uid: number;
  flags: Iterable<string>;
  /** X-GM-MSGID, null for other providers. */
  gmailId: string | null;
  date: number;
  /** Left out for a Gmail message that is in the cache already. */
  headers?: Headers;
}

export interface Place {
  messageId: number;
  gmailId: string | null;
  folderId: number;
  uid: number;
  size: number;
}

/** \Recent is about the connection and not about the message. */
const flagText = (flags: Iterable<string>) =>
  [...flags]
    .filter((flag) => flag !== '\\Recent')
    .sort()
    .join(' ');

/** Everything the download code reads from and writes to `cache.db`. */
export class Cache {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  folders(account: string): CachedFolder[] {
    const rows = this.#database
      .prepare('SELECT * FROM folders WHERE account = ? ORDER BY id')
      .all(account);
    return rows.map((row) => ({
      id: Number(row.id),
      path: String(row.path),
      name: String(row.name),
      delimiter: String(row.delimiter),
      role: row.role as FolderRole | null,
      selectable: row.selectable === 1,
      state:
        row.uid_validity === null
          ? null
          : {
              uidValidity: Number(row.uid_validity),
              uidNext: Number(row.uid_next),
              highestModseq: row.highest_modseq as string | null,
              total: Number(row.total),
              unread: Number(row.unread),
            },
    }));
  }

  /**
   * Makes the folder list match the server's. A folder that is gone takes its messages' places with
   * it. Returns the paths of the folders that were added, changed or removed.
   */
  saveFolders(account: string, folders: readonly FolderInfo[]): string[] {
    const before = new Map(this.folders(account).map((folder) => [folder.path, folder]));
    const wanted = new Set(folders.map(({ path }) => path));
    const gone = [...before.keys()].filter((path) => !wanted.has(path));
    const changed = folders.filter((folder) => {
      const old = before.get(folder.path);
      return (
        !old ||
        old.name !== folder.name ||
        old.delimiter !== folder.delimiter ||
        old.role !== folder.role ||
        old.selectable !== folder.selectable
      );
    });
    if (gone.length + changed.length === 0) return [];

    const remove = this.#database.prepare('DELETE FROM folders WHERE account = ? AND path = ?');
    const save = this.#database.prepare(`
      INSERT INTO folders (account, path, name, delimiter, role, selectable)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (account, path) DO UPDATE SET
        name = excluded.name, delimiter = excluded.delimiter,
        role = excluded.role, selectable = excluded.selectable`);
    transaction(this.#database, () => {
      for (const path of gone) remove.run(account, path);
      for (const { path, name, delimiter, role, selectable } of changed) {
        save.run(account, path, name, delimiter, role, Number(selectable));
      }
    });
    return [...gone, ...changed.map(({ path }) => path)];
  }

  saveState(folderId: number, state: FolderState): void {
    this.#database
      .prepare(`
        UPDATE folders
        SET uid_validity = ?, uid_next = ?, highest_modseq = ?, total = ?, unread = ?
        WHERE id = ?`)
      .run(
        state.uidValidity,
        state.uidNext,
        state.highestModseq,
        state.total,
        state.unread,
        folderId,
      );
  }

  uids(folderId: number): number[] {
    return this.#database
      .prepare('SELECT uid FROM placements WHERE folder_id = ? ORDER BY uid')
      .all(folderId)
      .map((row) => Number(row.uid));
  }

  /** Which of these Gmail messages the cache has, from any folder. */
  knownGmailIds(account: string, ids: readonly string[]): Set<string> {
    const find = this.#database.prepare(
      'SELECT 1 FROM messages WHERE account = ? AND gmail_id = ?',
    );
    return new Set(ids.filter((id) => find.get(account, id)));
  }

  addMessages(account: string, folderId: number, messages: readonly FolderMessage[]): void {
    transaction(this.#database, () => this.#place(account, folderId, messages));
  }

  /** Puts a folder's new contents in the place of the old in one step, so no reader sees both. */
  replaceFolder(
    account: string,
    folderId: number,
    messages: readonly FolderMessage[],
    state: FolderState,
  ): void {
    transaction(this.#database, () => {
      this.#database.prepare('DELETE FROM placements WHERE folder_id = ?').run(folderId);
      this.#place(account, folderId, messages);
      this.saveState(folderId, state);
    });
  }

  #place(account: string, folderId: number, messages: readonly FolderMessage[]): void {
    const updateFlags = this.#database.prepare(
      'UPDATE placements SET flags = ? WHERE folder_id = ? AND uid = ?',
    );
    const findGmail = this.#database.prepare(
      'SELECT id, date FROM messages WHERE account = ? AND gmail_id = ?',
    );
    const addMessage = this.#database.prepare(`
      INSERT INTO messages (
        account, gmail_id, date, size, has_attachments, subject, sender, recipients, cc, bcc,
        reply_to, sent_at, header_id, in_reply_to, reference_ids
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const addPlace = this.#database.prepare(
      'INSERT INTO placements (folder_id, uid, message_id, date, flags) VALUES (?, ?, ?, ?, ?)',
    );
    for (const { uid, flags, gmailId, date, headers } of messages) {
      const text = flagText(flags);
      if (updateFlags.run(text, folderId, uid).changes) continue;
      const known = gmailId === null ? undefined : findGmail.get(account, gmailId);
      if (known) {
        addPlace.run(folderId, uid, Number(known.id), Number(known.date), text);
        continue;
      }
      if (!headers) throw new Error('A message without headers is not in the cache');
      const { lastInsertRowid } = addMessage.run(
        account,
        gmailId,
        date,
        headers.size,
        Number(headers.hasAttachments),
        headers.subject,
        JSON.stringify(headers.from),
        JSON.stringify(headers.to),
        JSON.stringify(headers.cc),
        JSON.stringify(headers.bcc),
        JSON.stringify(headers.replyTo),
        headers.sentAt,
        headers.messageId,
        headers.inReplyTo,
        headers.references.join(' '),
      );
      addPlace.run(folderId, uid, lastInsertRowid, date, text);
    }
  }

  /** Returns whether any flag was different. Messages that are not in the cache are left out. */
  saveFlags(folderId: number, messages: Iterable<{ uid: number; flags: Iterable<string> }>) {
    const save = this.#database.prepare(
      'UPDATE placements SET flags = ?1 WHERE folder_id = ?2 AND uid = ?3 AND flags <> ?1',
    );
    return transaction(this.#database, () => {
      let isChanged = false;
      for (const { uid, flags } of messages) {
        if (save.run(flagText(flags), folderId, uid).changes) isChanged = true;
      }
      return isChanged;
    });
  }

  removeUids(folderId: number, uids: readonly number[]): void {
    const remove = this.#database.prepare('DELETE FROM placements WHERE folder_id = ? AND uid = ?');
    transaction(this.#database, () => {
      for (const uid of uids) remove.run(folderId, uid);
    });
  }

  /**
   * Forgets messages that are in no folder any more. It is a step of its own, at the end of a
   * check, because a Gmail message that moves leaves one folder before it is seen in the next.
   */
  dropHomeless(account: string): void {
    this.#database
      .prepare(`
        DELETE FROM messages
        WHERE account = ? AND NOT EXISTS (SELECT 1 FROM placements WHERE message_id = messages.id)`)
      .run(account);
  }

  /** Where to find the newest messages since then whose bodies are not downloaded, newest first. */
  missingBodies(account: string, since: number): Place[] {
    const rows = this.#database
      .prepare(`
        SELECT messages.id, gmail_id, size, folder_id, MIN(uid) AS uid
        FROM messages JOIN placements ON message_id = messages.id
        WHERE account = ? AND messages.date >= ?
          AND NOT EXISTS (SELECT 1 FROM bodies WHERE bodies.message_id = messages.id)
        GROUP BY messages.id
        ORDER BY messages.date DESC`)
      .all(account, since);
    return rows.map(readPlace);
  }

  /** Every place a message has. */
  places(messageId: number): Place[] {
    const rows = this.#database
      .prepare(`
        SELECT messages.id, gmail_id, size, folder_id, uid
        FROM messages JOIN placements ON message_id = messages.id
        WHERE messages.id = ?`)
      .all(messageId);
    return rows.map(readPlace);
  }

  accountOf(messageId: number): string | undefined {
    const row = this.#database.prepare('SELECT account FROM messages WHERE id = ?').get(messageId);
    return row?.account as string | undefined;
  }

  body(messageId: number): Uint8Array | undefined {
    const row = this.#database
      .prepare('SELECT source FROM bodies WHERE message_id = ?')
      .get(messageId);
    return row?.source as Uint8Array | undefined;
  }

  saveBody(messageId: number, source: Uint8Array): void {
    // The message can have been removed while its body was on the way.
    this.#database
      .prepare(`
        INSERT OR REPLACE INTO bodies (message_id, source)
        SELECT id, ? FROM messages WHERE id = ?`)
      .run(source, messageId);
  }

  addDownload(account: string, minute: number, bytes: number, forgetBefore: number): void {
    transaction(this.#database, () => {
      this.#database
        .prepare(`
          INSERT INTO downloads (account, minute, bytes) VALUES (?, ?, ?)
          ON CONFLICT (account, minute) DO UPDATE SET bytes = bytes + excluded.bytes`)
        .run(account, minute, bytes);
      this.#database
        .prepare('DELETE FROM downloads WHERE account = ? AND minute < ?')
        .run(account, forgetBefore);
    });
  }

  /** What was downloaded from that minute on, oldest first. */
  downloads(account: string, from: number): { minute: number; bytes: number }[] {
    return this.#database
      .prepare(
        'SELECT minute, bytes FROM downloads WHERE account = ? AND minute >= ? ORDER BY minute',
      )
      .all(account, from)
      .map((row) => ({ minute: Number(row.minute), bytes: Number(row.bytes) }));
  }
}

const readPlace = (row: Record<string, unknown>): Place => ({
  messageId: Number(row.id),
  gmailId: row.gmail_id as string | null,
  folderId: Number(row.folder_id),
  uid: Number(row.uid),
  size: Number(row.size),
});
