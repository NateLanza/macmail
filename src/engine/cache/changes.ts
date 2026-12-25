import type { DatabaseSync } from 'node:sqlite';
import type { MailAction } from '../../shared/mail.ts';
import {
  type ChangeKind,
  flagText,
  isBin,
  isDeleted,
  layOver,
  type Roles,
  readFlags,
  readRoles,
  readStep,
  type Step,
  type View,
} from './overlay.ts';
import { transaction } from './schema.ts';

/** An errand is what the app itself does to a message, such as marking it as answered. */
export type ActionName = MailAction['type'] | 'undo' | 'errand';

/** What makes a message the same one, whatever its number. */
export interface Identity {
  /** X-GM-MSGID. It is enough by itself. Null for other providers. */
  gmailId: string | null;
  /** The Message-ID header. */
  headerId: string | null;
  size: number;
  date: number;
}

/** Enough to find a message again after the cache was made anew. */
export interface MessageReference extends Identity {
  /** Where it was. It can have been moved since. */
  path: string;
}

/** A message as the user sees it, with the changes that wait. */
export interface SeenMessage extends Identity, View {
  id: number;
  account: string;
}

export interface NewChange extends Step {
  action: ActionName;
  message: SeenMessage;
}

export interface WaitingChange extends Step, Identity {
  id: number;
  action: ActionName;
  messageId: number;
  uid: number | null;
  uidValidity: number | null;
  /** Whether the server may have been asked already. */
  isTried: boolean;
  /** See `copied_from` in the schema. */
  copiedFrom: number | null;
}

/** Where a message arrived. */
export interface Arrival {
  uid: number;
  uidValidity: number;
}

/** As many as fit in one command. Their numbers must not make a line longer than 8,000 bytes. */
const mostTogether = 500;

/**
 * The user's changes in `cache.db`, from the moment they are asked for until a check has seen
 * them on the server. Methods that can change what the user sees return the folders' paths.
 */
export class ChangeList {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  roles(account: string): Roles {
    return readRoles(this.#database, account);
  }

  /** Undefined when the user sees the message in no folder. */
  look(messageId: number): SeenMessage | undefined {
    const row = this.#database.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
    const places = this.#database
      .prepare(`
        SELECT path, flags FROM (
          SELECT folder_id, flags FROM placements WHERE message_id = ?1 AND is_hidden = 0
          UNION ALL
          SELECT folder_id, flags FROM shown WHERE message_id = ?1
        ) JOIN folders ON folders.id = folder_id
        ORDER BY path`)
      .all(messageId);
    if (!row || places.length === 0) return undefined;
    return {
      id: messageId,
      account: String(row.account),
      ...readIdentity(row),
      paths: new Set(places.map(({ path }) => String(path))),
      flags: readFlags(places[0]?.flags),
    };
  }

  /**
   * The message that this was, if the cache has it. Of several that are alike, such as copies in
   * two folders, the one that is still where it was.
   */
  find(account: string, message: MessageReference): SeenMessage | undefined {
    const { gmailId, headerId, size, date, path } = message;
    const rows =
      gmailId !== null
        ? this.#database
            .prepare('SELECT id FROM messages WHERE account = ? AND gmail_id = ?')
            .all(account, gmailId)
        : this.#database
            .prepare(`
              SELECT id FROM messages
              WHERE account = ?1 AND gmail_id IS NULL AND header_id IS ?2 AND size = ?3
                AND (header_id IS NOT NULL OR date = ?4)
              ORDER BY date = ?4 DESC, id`)
            .all(account, headerId, size, date);
    const seen = rows.flatMap(({ id }) => this.look(Number(id)) ?? []);
    return seen.find(({ paths }) => paths.has(path)) ?? seen[0];
  }

  /** Whether the server has not confirmed all that was asked for about the message. */
  isWaiting(messageId: number): boolean {
    const row = this.#database
      .prepare('SELECT 1 FROM changes WHERE message_id = ? AND is_done = 0 LIMIT 1')
      .get(messageId);
    return row !== undefined;
  }

  /** Whether changes wait that take place in one of these folders or bring something there. */
  isWaitingIn(account: string, paths: readonly string[]): boolean {
    const row = this.#database
      .prepare(`
        SELECT 1 FROM changes, json_each(?2) AS wanted
        WHERE account = ?1 AND is_done = 0 AND wanted.value IN (changes.path, target) LIMIT 1`)
      .get(account, JSON.stringify(paths));
    return row !== undefined;
  }

  /** Returns the ids of the new changes, in the same order. */
  add(account: string, changes: readonly NewChange[]): { ids: number[]; paths: string[] } {
    // Without a number when an earlier change that still waits takes the message into the folder or
    // out of it: then it gets another number there.
    const locate = this.#database.prepare(`
      SELECT uid, uid_validity FROM placements JOIN folders ON folders.id = folder_id
      WHERE account = ?1 AND folders.path = ?2 AND message_id = ?3 AND NOT EXISTS (
        SELECT 1 FROM changes
        WHERE message_id = ?3 AND is_done = 0 AND target IS NOT NULL AND ?2 IN (path, target)
      )`);
    const insert = this.#database.prepare(`
      INSERT INTO changes (
        account, action, kind, flag, message_id, path, uid_validity, uid, target,
        gmail_id, header_id, size, date, flags
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const ids: number[] = [];
    const paths = this.#write(account, () => {
      for (const { action, message, kind, flag, path, target } of changes) {
        const place = locate.get(account, path, message.id);
        const { lastInsertRowid } = insert.run(
          account,
          action,
          kind,
          flag,
          message.id,
          path,
          place?.uid_validity ?? null,
          place?.uid ?? null,
          target,
          message.gmailId,
          message.headerId,
          message.size,
          message.date,
          flagText(message.flags),
        );
        ids.push(Number(lastInsertRowid));
      }
    });
    return { ids, paths };
  }

  /** Whether the server has not heard of the change and nothing came after it. */
  isLastAndUntried(messageId: number, id: number): boolean {
    const row = this.#database
      .prepare('SELECT * FROM changes WHERE message_id = ? ORDER BY id DESC LIMIT 1')
      .get(messageId);
    return row?.id === id && row.is_tried === 0 && row.is_done === 0;
  }

  /** Takes back changes that the server has not heard of. */
  cancel(account: string, ids: readonly number[]): string[] {
    const remove = this.#database.prepare('DELETE FROM changes WHERE id = ?');
    return this.#write(account, () => {
      for (const id of ids) remove.run(id);
    });
  }

  /** The oldest changes that wait and can be asked for together. Empty when none wait. */
  next(account: string): number[] {
    const rows = this.#database
      .prepare('SELECT * FROM changes WHERE account = ? AND is_done = 0 ORDER BY id LIMIT ?')
      .all(account, mostTogether)
      .map(readChange);
    const sameCommand = ({ kind, flag, path, target, copiedFrom }: WaitingChange) =>
      JSON.stringify([kind, flag, path, target, copiedFrom]);
    const messages = new Set<number>();
    const ids: number[] = [];
    for (const change of rows) {
      if (rows[0] && sameCommand(change) !== sameCommand(rows[0])) break;
      if (messages.has(change.messageId)) break;
      messages.add(change.messageId);
      ids.push(change.id);
    }
    return ids;
  }

  /** Those of the changes that still wait, as they are now. */
  read(ids: readonly number[]): WaitingChange[] {
    const find = this.#database.prepare('SELECT * FROM changes WHERE id = ? AND is_done = 0');
    return ids.flatMap((id) => {
      const row = find.get(id);
      return row ? [readChange(row)] : [];
    });
  }

  /**
   * To be called right before the server is asked: from here on a change cannot be taken back.
   * Returns those that were not taken back until now.
   */
  markTried<C extends { change: WaitingChange }>(
    found: readonly C[],
    copiedFrom: number | null = null,
  ): C[] {
    const mark = this.#database.prepare(
      'UPDATE changes SET is_tried = 1, copied_from = ? WHERE id = ? AND is_done = 0',
    );
    return transaction(this.#database, () =>
      found.filter(({ change }) => mark.run(copiedFrom, change.id).changes > 0),
    );
  }

  /**
   * The server has made these changes. `arrivals` says where the messages are now, by change, as
   * far as that is known. `leavesDeleted` is for a server that cannot remove single messages: what
   * was taken away is still there, marked \Deleted.
   */
  finish(
    account: string,
    changes: readonly WaitingChange[],
    arrivals: ReadonlyMap<number, Arrival> = new Map(),
    leavesDeleted = false,
  ): string[] {
    const done = this.#database.prepare(
      'UPDATE changes SET is_done = 1 WHERE id = ? AND is_done = 0',
    );
    return this.#write(account, () => {
      const roles = this.roles(account);
      for (const change of changes) {
        if (done.run(change.id).changes === 0) continue;
        const arrival = arrivals.get(change.id);
        this.#apply(account, change, arrival, leavesDeleted, roles);
        if (!arrival) continue;
        for (const later of this.#followers(change)) {
          this.#relocate(later.id, later.path, arrival.uid, arrival.uidValidity);
        }
      }
    });
  }

  /**
   * Gives up changes. A later change to the same message acts on it where it is, or is given up
   * too when that would be wrong. Returns all that were given up.
   */
  drop(
    account: string,
    changes: readonly WaitingChange[],
  ): { dropped: WaitingChange[]; paths: string[] } {
    const remove = this.#database.prepare('DELETE FROM changes WHERE id = ? AND is_done = 0');
    const dropped: WaitingChange[] = [];
    const paths = this.#write(account, () => {
      for (const change of changes) {
        const followers = this.#followers(change);
        if (remove.run(change.id).changes === 0) continue;
        dropped.push(change);
        for (const later of followers) {
          if (later.kind === 'delete') {
            // It was allowed for the folder the message never reached, and for no other.
            remove.run(later.id);
            dropped.push(later);
          } else if (later.target === change.path) {
            // It was to go back to where it still is.
            remove.run(later.id);
          } else {
            this.#relocate(later.id, change.path, change.uid, change.uidValidity);
          }
        }
      }
    });
    return { dropped, paths };
  }

  /** The server has removed copies again that a check can have seen meanwhile. */
  forgetCopies(account: string, path: string, uids: readonly number[]): void {
    const remove = this.#database.prepare(`
      DELETE FROM placements
      WHERE uid = ? AND folder_id = (SELECT id FROM folders WHERE account = ? AND path = ?)`);
    this.#write(account, () => {
      for (const uid of uids) remove.run(uid, account, path);
    });
  }

  /** The changes the server has made and no check has seen. */
  done(account: string): number[] {
    return this.#database
      .prepare('SELECT id FROM changes WHERE account = ? AND is_done = 1')
      .all(account)
      .map((row) => Number(row.id));
  }

  /** After a check that began when these were done: what the server has now includes them. */
  forget(account: string, ids: readonly number[]): string[] {
    return ids.length > 0 ? this.cancel(account, ids) : [];
  }

  /** Whether that number in a folder belongs to another message than this one. */
  isOther(account: string, path: string, { uid, uidValidity }: Arrival, messageId: number) {
    const row = this.#database
      .prepare(`
        SELECT 1 FROM placements JOIN folders ON folders.id = folder_id
        WHERE account = ? AND path = ? AND uid_validity = ? AND uid = ? AND message_id <> ?`)
      .get(account, path, uidValidity, uid, messageId);
    return row !== undefined;
  }

  /** Later changes that were asked for in the folder this change was to bring the message to. */
  #followers(change: WaitingChange): WaitingChange[] {
    if (change.target === null) return [];
    const later = this.#database
      .prepare('SELECT * FROM changes WHERE message_id = ? AND id > ? AND is_done = 0 ORDER BY id')
      .all(change.messageId, change.id)
      .map(readChange);
    const followers: WaitingChange[] = [];
    for (const one of later) {
      if (one.path !== change.target || one.uid !== null) continue;
      followers.push(one);
      // After this one it is somewhere else, and what comes back later is not from here.
      if (one.kind === 'move') break;
    }
    return followers;
  }

  #relocate(id: number, path: string, uid: number | null, uidValidity: number | null): void {
    this.#database
      .prepare('UPDATE changes SET path = ?, uid = ?, uid_validity = ? WHERE id = ?')
      .run(path, uid, uidValidity, id);
  }

  /** Writes to the server's side of the cache what a change has done there. */
  #apply(
    account: string,
    change: WaitingChange,
    arrival: Arrival | undefined,
    leavesDeleted: boolean,
    roles: Roles,
  ): void {
    const { kind, flag, messageId, path, target, gmailId } = change;
    const isGmail = gmailId !== null;
    const places = this.#database
      .prepare(`
        SELECT folder_id, uid, flags, path FROM placements JOIN folders ON folders.id = folder_id
        WHERE message_id = ?`)
      .all(messageId);
    const setFlags = this.#database.prepare(
      'UPDATE placements SET flags = ?, is_hidden = ? WHERE folder_id = ? AND uid = ?',
    );
    if (flag !== null) {
      for (const place of places) {
        if (!isGmail && place.path !== path) continue;
        const flags = readFlags(place.flags);
        if (kind === 'add-flag') flags.add(flag);
        else flags.delete(flag);
        const text = flagText(flags);
        setFlags.run(text, isDeleted(text), Number(place.folder_id), Number(place.uid));
      }
      return;
    }

    const remove = this.#database.prepare('DELETE FROM placements WHERE folder_id = ? AND uid = ?');
    for (const place of places) {
      const isTaken =
        isGmail && isBin(target, roles)
          ? place.path !== target
          : place.path === path && kind !== 'copy' && !(isGmail && path === roles.get('all'));
      if (!isTaken) continue;
      const [folderId, uid] = [Number(place.folder_id), Number(place.uid)];
      if (leavesDeleted) {
        const flags = flagText([...readFlags(place.flags), '\\Deleted']);
        setFlags.run(flags, 1, folderId, uid);
        this.#database
          .prepare('UPDATE placements SET message_id = ? WHERE folder_id = ? AND uid = ?')
          .run(this.#duplicate(messageId), folderId, uid);
      } else {
        remove.run(folderId, uid);
      }
    }
    if (target === null || !arrival) return;
    const flags = readFlags(
      places[0]?.flags ??
        this.#database.prepare('SELECT flags FROM changes WHERE id = ?').get(change.id)?.flags,
    );
    flags.delete('\\Deleted');
    // A folder with other numbers is downloaded anew by the next check, which knows the message
    // by its identity.
    this.#database
      .prepare(`
        INSERT INTO placements (folder_id, uid, message_id, date, flags, is_hidden)
        SELECT folders.id, ?, messages.id, messages.date, ?, 0 FROM folders, messages
        WHERE folders.account = ? AND path = ? AND messages.id = ?
          AND (uid_validity IS NULL OR uid_validity = ?)
        ON CONFLICT DO UPDATE SET message_id = excluded.message_id`)
      .run(arrival.uid, flagText(flags), account, target, messageId, arrival.uidValidity);
  }

  /** What a move leaves behind is a message of its own. The one that moved keeps its id. */
  #duplicate(messageId: number): number | bigint {
    const { lastInsertRowid } = this.#database
      .prepare(`
        INSERT INTO messages (
          account, gmail_id, date, size, has_attachments, subject, sender, recipients, cc, bcc,
          reply_to, sent_at, header_id, in_reply_to, reference_ids
        )
        SELECT
          account, NULL, date, size, has_attachments, subject, sender, recipients, cc, bcc,
          reply_to, sent_at, header_id, in_reply_to, reference_ids
        FROM messages WHERE id = ?`)
      .run(messageId);
    this.#database
      .prepare(`
        INSERT INTO conversation_members (message_id, conversation_id)
        SELECT ?, conversation_id FROM conversation_members WHERE message_id = ?`)
      .run(lastInsertRowid, messageId);
    return lastInsertRowid;
  }

  #write(account: string, work: () => void): string[] {
    return transaction(this.#database, () => {
      work();
      return [...(layOver(this.#database).get(account) ?? [])];
    });
  }
}

const readIdentity = (row: Record<string, unknown>): Identity => ({
  gmailId: row.gmail_id as string | null,
  headerId: row.header_id as string | null,
  size: Number(row.size),
  date: Number(row.date),
});

const readChange = (row: Record<string, unknown>): WaitingChange => ({
  ...readStep(row),
  kind: row.kind as ChangeKind,
  ...readIdentity(row),
  id: Number(row.id),
  action: row.action as ActionName,
  messageId: Number(row.message_id),
  uid: row.uid as number | null,
  uidValidity: row.uid_validity as number | null,
  isTried: row.is_tried === 1,
  copiedFrom: row.copied_from as number | null,
});
