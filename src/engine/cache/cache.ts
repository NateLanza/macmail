import type { DatabaseSync } from 'node:sqlite';
import type { Address, FolderRole, MailFolder } from '../../shared/mail.ts';
import { conversationKeys, dropEmptyConversations, joinConversation } from './conversations.ts';
import { flagText, isDeleted, layOver, recount } from './overlay.ts';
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
  /** Whether it went to many, as a mailing list does. */
  isBulk?: boolean;
}

export interface FolderMessage {
  uid: number;
  flags: Iterable<string>;
  /** X-GM-MSGID, null for other providers. */
  gmailId: string | null;
  /** X-GM-THRID, when the server gives it. */
  threadId?: string | null;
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

/**
 * Everything the download code reads from and writes to `cache.db`. It deals in what the server
 * has. After each write the user's own changes are laid over the result again.
 */
export class Cache {
  readonly #database: DatabaseSync;
  readonly #onBody: () => void;

  /** `onBody` is called after a body was saved. */
  constructor(database: DatabaseSync, onBody: () => void = () => {}) {
    this.#database = database;
    this.#onBody = onBody;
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
      layOver(this.#database);
    });
    return [...gone, ...changed.map(({ path }) => path)];
  }

  /** After the server has renamed a folder, with those below it. Their messages stay as they are. */
  renameFolder(account: string, path: string, newPath: string): void {
    const folder = this.folders(account).find((one) => one.path === path);
    if (!folder) return;
    const { delimiter } = folder;
    // The first characters are compared, because LIKE would read signs in a name as wildcards.
    const rename = (table: string, column: string) =>
      this.#database
        .prepare(`
          UPDATE ${table} SET ${column} = ?1 || substr(${column}, length(?2) + 1)
          WHERE account = ?3 AND (
            ${column} = ?2 OR (?4 <> '' AND substr(${column}, 1, length(?2) + length(?4)) = ?2 || ?4)
          )`)
        .run(newPath, path, account, delimiter);
    transaction(this.#database, () => {
      rename('folders', 'path');
      // Those that the server has made and no check has seen yet.
      rename('changes', 'path');
      rename('changes', 'target');
      this.#database
        .prepare('UPDATE folders SET name = ? WHERE account = ? AND path = ?')
        .run(newPath.split(delimiter || '\0').at(-1) ?? newPath, account, newPath);
    });
  }

  /** To be called when the folder's messages in the cache are those of that state. */
  saveState(folderId: number, state: FolderState): void {
    transaction(this.#database, () => this.#saveState(folderId, state));
  }

  #saveState(folderId: number, state: FolderState): void {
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
    recount(this.#database, folderId);
  }

  uids(folderId: number): number[] {
    return this.#database
      .prepare('SELECT uid FROM placements WHERE folder_id = ? ORDER BY uid')
      .all(folderId)
      .map((row) => Number(row.uid));
  }

  /** Those of the messages with these numbers that the cache has, by number. */
  messagesAt(folderId: number, uids: readonly number[]): Map<number, { id: number; date: number }> {
    return new Map(
      this.#database
        .prepare(`
          SELECT uid, message_id, date FROM placements
          WHERE folder_id = ? AND uid IN (SELECT value FROM json_each(?))`)
        .all(folderId, JSON.stringify(uids))
        .map((row) => [Number(row.uid), { id: Number(row.message_id), date: Number(row.date) }]),
    );
  }

  /** Ids only grow, so every message that is saved later has a greater one. */
  lastMessageId(): number {
    return Number(this.#database.prepare('SELECT MAX(id) AS id FROM messages').get()?.id ?? 0);
  }

  /**
   * Of the messages that a check has seen in the Inbox for the first time, those that have come in.
   * The others were moved there: they were in the cache before `start` of the check, or, for a
   * server that gives its messages no name, are the copy of another one. Gmail can show a message
   * in All Mail a check earlier than in the Inbox, so there it counts from `earlier` on.
   */
  comeIn(ids: readonly number[], start: number, earlier: number): number[] {
    const find = this.#database.prepare(`
      SELECT 1 FROM messages
      WHERE id = ?1 AND (id > ?2 OR (gmail_id IS NOT NULL AND is_changed = 0 AND id > ?3))
        AND NOT EXISTS (
          SELECT 1 FROM messages AS other
          WHERE other.account = messages.account AND other.date = messages.date
            AND other.id <> messages.id AND other.gmail_id IS NULL
            AND other.header_id = messages.header_id
            -- What the user writes to this address of their own is new.
            AND NOT EXISTS (
              SELECT 1 FROM placements JOIN folders ON folders.id = folder_id
              WHERE message_id = other.id AND role = 'sent'
            )
        )`);
    return ids.filter((id) => find.get(id, start, earlier));
  }

  /** Whether a search here finds all that the server could find in the folder. */
  isWhole(folder: CachedFolder): boolean {
    const row = this.#database
      .prepare(`
        SELECT COUNT(*) AS there, COUNT(bodies.message_id) AS readable
        FROM placements LEFT JOIN bodies ON bodies.message_id = placements.message_id
        WHERE folder_id = ?`)
      .get(folder.id);
    return row?.there === row?.readable && Number(row?.there) === folder.state?.total;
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
      this.#saveState(folderId, state);
    });
  }

  #place(account: string, folderId: number, messages: readonly FolderMessage[]): void {
    const updateFlags = this.#database.prepare(
      'UPDATE placements SET flags = ?, is_hidden = ? WHERE folder_id = ? AND uid = ?',
    );
    // Either the folder was numbered anew while a change to the message was under way. Or the server
    // has begun to move the message and its answer is missing, so it can be in both folders. It
    // stays the same message, or the change would show on nothing or on one of two.
    const findChanged = this.#database.prepare(`
      SELECT messages.id, 1 AS is_changed
      FROM folders JOIN changes ON folders.path IN (changes.path, changes.target)
        CROSS JOIN messages ON messages.id = changes.message_id
      WHERE folders.id = ?1 AND messages.account = ?2 AND messages.gmail_id IS NULL
        AND messages.header_id IS ?3 AND messages.size = ?4 AND messages.date = ?5
        AND NOT EXISTS (
          SELECT 1 FROM placements WHERE message_id = messages.id AND (
            folder_id = folders.id OR folders.path IS NOT changes.target OR is_tried = 0
            OR ?6 < COALESCE(copied_from, uid_next, ?6 + 1)
          )
        )`);
    const findGmail = this.#database.prepare(
      'SELECT id, is_changed FROM messages WHERE account = ? AND gmail_id = ?',
    );
    const addMessage = this.#database.prepare(`
      INSERT INTO messages (
        account, gmail_id, date, size, has_attachments, subject, sender, recipients, cc, bcc,
        reply_to, sent_at, header_id, in_reply_to, reference_ids, is_bulk
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    // The server's count had it already, and what the user sees of it is counted elsewhere.
    const countHidden = this.#database.prepare(`
      UPDATE folders SET total_shift = total_shift - 1, unread_shift = unread_shift - ?
      WHERE id = ? AND uid_next > ?`);
    const addPlace = this.#database.prepare(
      `INSERT INTO placements (folder_id, uid, message_id, date, flags, is_hidden)
       SELECT ?, ?, id, date, ?, ? FROM messages WHERE id = ?`,
    );
    for (const { uid, flags, gmailId, threadId = null, date, headers } of messages) {
      const text = flagText(flags);
      if (updateFlags.run(text, isDeleted(text), folderId, uid).changes) continue;
      const known =
        gmailId !== null
          ? findGmail.get(account, gmailId)
          : headers &&
            !isDeleted(text) &&
            findChanged.get(folderId, account, headers.messageId, headers.size, date, uid);
      if ((known && known.is_changed === 1) || isDeleted(text)) {
        countHidden.run(Number(!text.includes('\\Seen')), folderId, uid);
      }
      if (known) {
        addPlace.run(folderId, uid, text, isDeleted(text), Number(known.id));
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
        Number(headers.isBulk ?? false),
      );
      addPlace.run(folderId, uid, text, isDeleted(text), lastInsertRowid);
      const keys = conversationKeys({ ...headers, threadId });
      joinConversation(this.#database, account, Number(lastInsertRowid), keys);
    }
    layOver(this.#database);
  }

  /** Returns whether any flag was different. Messages that are not in the cache are left out. */
  saveFlags(folderId: number, messages: Iterable<{ uid: number; flags: Iterable<string> }>) {
    const save = this.#database.prepare(
      `UPDATE placements SET flags = ?1, is_hidden = ?2
       WHERE folder_id = ?3 AND uid = ?4 AND flags <> ?1`,
    );
    return transaction(this.#database, () => {
      let isChanged = false;
      for (const { uid, flags } of messages) {
        const text = flagText(flags);
        if (save.run(text, isDeleted(text), folderId, uid).changes) isChanged = true;
      }
      if (isChanged) layOver(this.#database);
      return isChanged;
    });
  }

  removeUids(folderId: number, uids: readonly number[]): void {
    const remove = this.#database.prepare('DELETE FROM placements WHERE folder_id = ? AND uid = ?');
    transaction(this.#database, () => {
      for (const uid of uids) remove.run(folderId, uid);
      layOver(this.#database);
    });
  }

  /**
   * Forgets messages that are in no folder any more. It is a step of its own, at the end of a
   * check, because a Gmail message that moves leaves one folder before it is seen in the next.
   * A message with a change under way is kept, because the user still sees it.
   */
  dropHomeless(account: string): void {
    const { changes } = this.#database
      .prepare(`
        DELETE FROM messages
        WHERE account = ? AND is_changed = 0
          AND NOT EXISTS (SELECT 1 FROM placements WHERE message_id = messages.id)`)
      .run(account);
    if (changes > 0) dropEmptyConversations(this.#database, account);
  }

  /**
   * Where to find the messages since then whose bodies are not downloaded, newest first. Those that
   * the user does not see because they are marked \Deleted are left out.
   */
  missingBodies(account: string, since: number): Place[] {
    const rows = this.#database
      .prepare(`
        SELECT messages.id, gmail_id, size, folder_id, MIN(uid) AS uid
        FROM messages JOIN placements ON message_id = messages.id
        WHERE account = ? AND messages.date >= ? AND (is_hidden = 0 OR is_changed = 1)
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
    this.#onBody();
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
