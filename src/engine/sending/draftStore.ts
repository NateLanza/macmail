import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import type { Draft, DraftFields, DraftFile, DraftSummary } from '../../shared/drafts.ts';
import type { Address } from '../../shared/mail.ts';
import type { OutgoingFile } from '../../shared/outbox.ts';
import type { MessageReference } from '../cache/changes.ts';
import { transaction } from '../database.ts';

/** The message that a draft answers or forwards, and the flag it gets once the draft was sent. */
export interface Original {
  account: string;
  flag: '\\Answered' | '$Forwarded';
  message: MessageReference;
}

export interface NewDraft {
  fields: DraftFields;
  files?: readonly OutgoingFile[];
  original?: Original | null;
  /** The message of another mail program that it is made from. */
  source?: MessageReference;
}

/** A draft as it is at one moment, for making a message of it. */
export interface DraftVersion extends Draft {
  version: number;
  changedAt: number;
}

/** What has to become of a draft's copies on the server. */
export type CopyTask =
  /** There is one, and it is like the draft. */
  | 'keep'
  /** One goes to Trash and the others are deleted. */
  | 'trash'
  | 'delete'
  /** Nothing yet: the message is still on its way, or the copy in the other account is not there. */
  | 'wait';

export interface CopyState {
  id: number;
  mark: string;
  task: CopyTask;
  isOpen: boolean;
  version: number;
  madeAt: number;
  changedAt: number;
  behindSince: number | null;
  /** The size of its files. */
  bytes: number;
  /** 0 when none is known to be there. */
  copyVersion: number;
  copyUid: number | null;
  copyUidValidity: number | null;
  copiedAt: number | null;
  leaving: string[];
}

export interface CopyPlace {
  version: number;
  uid: number | null;
  uidValidity: number | null;
}

export interface Errand {
  id: number;
  account: string;
  task: Original['flag'] | 'trash';
  message: MessageReference;
}

type Row = Record<string, SQLOutputValue>;

const isDraft = "state IN ('open', 'closed')";

/**
 * The drafts, in `outbox.db`. As in the outbox, each change is one write that names the state it
 * starts from. What is known of the copies goes by the draft's mark and not by its id: when the
 * draft moves to another account it gets a new mark, and the old one stays with the old copies.
 */
export class DraftStore {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  /** Spares those that have a window. */
  forgetUnchanged(open: readonly number[]): void {
    this.#run(
      `DELETE FROM drafts WHERE ${isDraft} AND version = 0
        AND id NOT IN (SELECT value FROM json_each(?))`,
      JSON.stringify(open),
    );
  }

  /** What the user writes from with an account, the usual address first. */
  addresses(account: string): Address[] {
    const row = this.#get('SELECT addresses FROM accounts WHERE id = ?', account);
    return row ? (JSON.parse(String(row.addresses)) as Address[]) : [];
  }

  saveAddresses(account: string, addresses: readonly Address[]): void {
    this.#run(
      `INSERT INTO accounts (id, addresses) VALUES (?, ?)
      ON CONFLICT DO UPDATE SET addresses = excluded.addresses`,
      account,
      JSON.stringify(addresses),
    );
  }

  add(draft: NewDraft, now: number): number {
    return transaction(this.#database, () => {
      const { fields, files = [], original = null, source } = draft;
      const id = insertDraft(this.#database, { fields, original, source, version: 0 }, now);
      for (const file of files) this.#insertFile(id, file);
      return id;
    });
  }

  /** Undefined when there is no such draft any more. */
  read(id: number): DraftVersion | undefined {
    const row = this.#get(`SELECT * FROM drafts WHERE id = ? AND ${isDraft}`, id);
    return row && this.#withFiles(row);
  }

  /** The same for its copy, also after it was discarded. */
  readForCopy(mark: string): DraftVersion | undefined {
    const row = this.#get('SELECT * FROM drafts WHERE mark = ? AND content IS NOT NULL', mark);
    return row && this.#withFiles(row);
  }

  summary(id: number): DraftSummary | undefined {
    const row = this.#get(`SELECT * FROM drafts WHERE id = ? AND ${isDraft}`, id);
    return row && toSummary(row);
  }

  /** The one that was changed last comes first. */
  list(): DraftSummary[] {
    return this.#all(`SELECT * FROM drafts WHERE ${isDraft} ORDER BY changed_at DESC, id DESC`).map(
      toSummary,
    );
  }

  /** What a copy on the server belongs to, by the mark in its header. */
  findByMark(mark: string): { id: number; isDraft: boolean } | undefined {
    const row = this.#get(
      `SELECT coalesce(live.id, own.id) AS id, coalesce(live.state, own.state) AS state
      FROM drafts AS own LEFT JOIN drafts AS live ON live.id = own.moved_to WHERE own.mark = ?`,
      mark,
    );
    return row && toFound(row);
  }

  /** What was made from a message of another program. */
  findBySource(
    account: string,
    message: MessageReference,
  ): { id: number; isDraft: boolean } | undefined {
    const row = this.#all(
      "SELECT * FROM drafts WHERE account = ? AND source IS NOT NULL AND state <> 'moved'",
      account,
    ).find(({ source }) => isSameMessage(JSON.parse(String(source)), message));
    return row && toFound(row);
  }

  /** A window shows it from now on. */
  open(id: number): boolean {
    return this.#isOne(`UPDATE drafts SET state = 'open' WHERE id = ? AND ${isDraft}`, id);
  }

  /** One that nobody has changed is thrown away. */
  close(id: number): boolean {
    return transaction(
      this.#database,
      () =>
        this.#isOne("DELETE FROM drafts WHERE id = ? AND state = 'open' AND version = 0", id) ||
        this.#isOne("UPDATE drafts SET state = 'closed' WHERE id = ? AND state = 'open'", id),
    );
  }

  /** It is on the disk when this returns. False when there is no such draft any more. */
  save(id: number, fields: DraftFields, now: number): boolean {
    return transaction(this.#database, () => {
      const row = this.#get(`SELECT * FROM drafts WHERE id = ? AND ${isDraft}`, id);
      if (!row) return false;
      if (row.account !== fields.account) this.#moveTo(row, fields.account);
      const content = JSON.stringify(fields);
      // One made from a message on the server is the same as that until something is different.
      if (content === row.content && (row.version !== 0 || row.source !== null)) return true;
      this.#run('UPDATE drafts SET content = ? WHERE id = ?', content, id);
      return this.#countChange(id, now);
    });
  }

  /** Returns the file's id. It is the one that is there already when the draft has this key. */
  addFile(id: number, file: OutgoingFile, key: string | null, now: number): number | undefined {
    return transaction(this.#database, () => {
      if (!this.#isThere(id)) return undefined;
      const known = this.#get('SELECT id FROM draft_files WHERE draft_id = ? AND key = ?', id, key);
      if (known) return Number(known.id);
      this.#countChange(id, now);
      return this.#insertFile(id, file, key);
    });
  }

  /** False when there is no such draft any more. */
  removeFile(id: number, fileId: number, now: number): boolean {
    return transaction(this.#database, () => {
      if (!this.#isThere(id)) return false;
      const wasThere = this.#isOne(
        'DELETE FROM draft_files WHERE id = ? AND draft_id = ?',
        fileId,
        id,
      );
      return !wasThere || this.#countChange(id, now);
    });
  }

  /** It stays until a copy is in Trash. One that nobody has changed needs none. */
  discard(id: number): boolean {
    return transaction(this.#database, () => {
      const unchanged = `id = ? AND ${isDraft} AND version = 0`;
      this.#releaseSource(unchanged, id);
      return (
        this.#isOne(`DELETE FROM drafts WHERE ${unchanged}`, id) ||
        this.#isOne(`UPDATE drafts SET state = 'discarded' WHERE id = ? AND ${isDraft}`, id)
      );
    });
  }

  /**
   * Nothing of it comes to Trash. As one that moved to no other account, its row stays until all
   * copies are deleted.
   */
  deleteForever(id: number): boolean {
    return transaction(this.#database, () => {
      this.#run('DELETE FROM draft_files WHERE draft_id = ?', id);
      return this.#isOne(
        `UPDATE drafts SET state = 'moved', content = NULL, moved_to = NULL
        WHERE id = ? AND ${isDraft}`,
        id,
      );
    });
  }

  /** All that is known of the copies of an account's drafts. */
  copies(account: string): CopyState[] {
    return this.#all(
      `SELECT drafts.*,
        (SELECT coalesce(sum(length(content)), 0) FROM draft_files WHERE draft_id = drafts.id)
          AS bytes,
        CASE
          WHEN drafts.state IN ('open', 'closed') THEN 'keep'
          WHEN drafts.state = 'discarded' THEN 'trash'
          WHEN accepted_at IS NOT NULL THEN 'delete'
          WHEN messages.state = 'given-up' THEN 'trash'
          WHEN drafts.state = 'moved' AND NOT EXISTS (
            SELECT 1 FROM drafts AS live WHERE live.id = drafts.moved_to AND live.copy_version = 0
          ) THEN 'delete'
          ELSE 'wait'
        END AS task
      FROM drafts LEFT JOIN messages ON messages.id = message_id
      WHERE drafts.account = ? ORDER BY drafts.id`,
      account,
    ).map((row) => ({
      id: Number(row.id),
      mark: String(row.mark),
      task: row.task as CopyTask,
      isOpen: row.state === 'open',
      version: Number(row.version),
      madeAt: Number(row.made_at),
      changedAt: Number(row.changed_at),
      behindSince: row.behind_since as number | null,
      bytes: Number(row.bytes),
      copyVersion: Number(row.copy_version),
      copyUid: row.copy_uid as number | null,
      copyUidValidity: row.copy_uid_validity as number | null,
      copiedAt: row.copied_at as number | null,
      leaving: JSON.parse(String(row.leaving)) as string[],
    }));
  }

  /** A copy is there, so what it was made from in another program can go. */
  noteCopy(mark: string, { version, uid, uidValidity }: CopyPlace, now: number): void {
    transaction(this.#database, () => {
      this.#run(
        `UPDATE drafts SET copy_version = ?1, copy_uid = ?2, copy_uid_validity = ?3, copied_at = ?4,
          behind_since = CASE WHEN version = ?1 THEN NULL ELSE ?4 END
        WHERE mark = ?5`,
        version,
        uid,
        uidValidity,
        now,
        mark,
      );
      this.#releaseSource('mark = ?', mark);
    });
  }

  /**
   * The copy is gone from the server. A draft without a window and without a change since that copy
   * goes too, because someone has deleted or edited it elsewhere. Every other one stays and counts
   * as not copied. Returns whether the draft went.
   */
  copyIsGone(mark: string, now: number): boolean {
    return transaction(this.#database, () => {
      const isDropped = this.#isOne(
        "DELETE FROM drafts WHERE mark = ? AND state = 'closed' AND version = copy_version",
        mark,
      );
      if (!isDropped) {
        this.#run(
          `UPDATE drafts SET copy_version = 0, copy_uid = NULL, copy_uid_validity = NULL,
            behind_since = coalesce(behind_since, ?)
          WHERE mark = ? AND ${isDraft}`,
          now,
          mark,
        );
      }
      return isDropped;
    });
  }

  noteLeaving(mark: string, gmailIds: readonly string[]): void {
    this.#run('UPDATE drafts SET leaving = ? WHERE mark = ?', JSON.stringify(gmailIds), mark);
  }

  /** Nothing of it is left to deal with on the server. */
  copiesAreDone(mark: string): void {
    transaction(this.#database, () => {
      // Not when the user has just taken the message back.
      const isOver = `mark = ? AND NOT ${isDraft}`;
      this.#releaseSource(isOver, mark);
      this.#run(`DELETE FROM drafts WHERE ${isOver}`, mark);
    });
  }

  errands(): Errand[] {
    return this.#all('SELECT * FROM errands ORDER BY id').map((row) => ({
      id: Number(row.id),
      account: String(row.account),
      task: row.task as Errand['task'],
      message: JSON.parse(String(row.message)) as MessageReference,
    }));
  }

  errandIsDone(id: number): void {
    this.#run('DELETE FROM errands WHERE id = ?', id);
  }

  /**
   * Deletes all that is here of an account but the history of what it sent. The copies on its
   * server stay there.
   */
  forgetAccount(account: string): void {
    transaction(this.#database, () => {
      this.#run('DELETE FROM drafts WHERE account = ?', account);
      this.#run('DELETE FROM errands WHERE account = ?', account);
      this.#run('DELETE FROM accounts WHERE id = ?', account);
      for (const table of ['drafts', 'messages']) {
        // What is written from another account can answer a message of this one.
        this.#run(`UPDATE ${table} SET original = NULL WHERE original ->> 'account' = ?`, account);
      }
      // Kept for a copy in Sent, which nobody makes any more.
      this.#run("UPDATE messages SET copy = 'none' WHERE account = ? AND copy = 'wanted'", account);
      this.#run(
        'DELETE FROM contents WHERE message_id IN (SELECT id FROM messages WHERE account = ?)',
        account,
      );
    });
  }

  /** What the draft leaves behind in the old account, until there is a copy in the new one. */
  #moveTo(row: Row, account: string): void {
    const id = Number(row.id);
    this.#run(
      `UPDATE drafts SET account = ?, mark = ?, copy_version = 0, copy_uid = NULL,
        copy_uid_validity = NULL, copied_at = NULL, leaving = '[]', source = NULL
      WHERE id = ?`,
      account,
      randomUUID(),
      id,
    );
    this.#run(
      `INSERT INTO drafts (account, mark, state, moved_to, version, made_at, changed_at,
        copy_version, copy_uid, copy_uid_validity, copied_at, leaving, source)
      VALUES (?, ?, 'moved', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...[row.account, row.mark, id, row.version, row.made_at, row.changed_at].map(toInput),
      ...[row.copy_version, row.copy_uid, row.copy_uid_validity, row.copied_at].map(toInput),
      ...[row.leaving, row.source].map(toInput),
    );
  }

  /** Only another program's message is meant, and that goes to Trash. */
  #releaseSource(where: string, ...values: SQLInputValue[]): void {
    this.#run(
      `INSERT INTO errands (account, task, message)
      SELECT account, 'trash', source FROM drafts WHERE source IS NOT NULL AND ${where}`,
      ...values,
    );
    this.#run(`UPDATE drafts SET source = NULL WHERE source IS NOT NULL AND ${where}`, ...values);
  }

  #isThere(id: number): boolean {
    return this.#get(`SELECT 1 FROM drafts WHERE id = ? AND ${isDraft}`, id) !== undefined;
  }

  #countChange(id: number, now: number): boolean {
    return this.#isOne(
      `UPDATE drafts SET version = version + 1, changed_at = ?1,
        behind_since = coalesce(behind_since, ?1)
      WHERE id = ?2 AND ${isDraft}`,
      now,
      id,
    );
  }

  #insertFile(
    id: number,
    { name, type, contentId, content }: OutgoingFile,
    key: string | null = null,
  ): number {
    return Number(
      this.#run(
        `INSERT INTO draft_files (draft_id, name, type, content_id, content, key)
        VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        name,
        type,
        contentId,
        content,
        key,
      ).lastInsertRowid,
    );
  }

  #withFiles(row: Row): DraftVersion {
    const id = Number(row.id);
    const files = this.#all('SELECT * FROM draft_files WHERE draft_id = ? ORDER BY id', id);
    return {
      id,
      fields: JSON.parse(String(row.content)) as DraftFields,
      files: files.map(toDraftFile),
      version: Number(row.version),
      changedAt: Number(row.changed_at),
    };
  }

  #isOne(sql: string, ...values: SQLInputValue[]): boolean {
    return this.#run(sql, ...values).changes === 1;
  }

  #run(sql: string, ...values: SQLInputValue[]) {
    return this.#database.prepare(sql).run(...values);
  }

  #get(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.#database.prepare(sql).get(...values);
  }

  #all(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.#database.prepare(sql).all(...values);
  }
}

interface DraftRow {
  fields: DraftFields;
  original: Original | null;
  source?: MessageReference | undefined;
  version: number;
}

/** These three are for the outbox too, inside a transaction of its own. */
export function insertDraft(database: DatabaseSync, draft: DraftRow, now: number): number {
  const { fields, original, source, version } = draft;
  const { lastInsertRowid } = database
    .prepare(`
      INSERT INTO drafts (account, mark, state, content, original, version, made_at, changed_at,
        behind_since, source)
      VALUES (?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      fields.account,
      randomUUID(),
      JSON.stringify(fields),
      original && JSON.stringify(original),
      version,
      now,
      now,
      version > 0 ? now : null,
      source ? JSON.stringify(source) : null,
    );
  return Number(lastInsertRowid);
}

/**
 * The draft goes as that message, and its row stays for the copy on the server. Returns the
 * original it answers, as JSON. Undefined when the draft was changed or is gone.
 */
export function turnIntoMessage(
  database: DatabaseSync,
  { id, version }: Pick<DraftVersion, 'id' | 'version'>,
  message: number,
): { original: string | null } | undefined {
  const row = database
    .prepare(`
      UPDATE drafts SET state = 'sent', content = NULL, message_id = ?
      WHERE id = ? AND version = ? AND ${isDraft} RETURNING original`)
    .get(message, id, version);
  if (!row) return undefined;
  database.prepare('DELETE FROM draft_files WHERE draft_id = ?').run(id);
  return { original: row.original as string | null };
}

/** The other way round. If its row is still there, the copy on the server belongs to it again. */
export function turnIntoDraft(
  database: DatabaseSync,
  message: number,
  fields: DraftFields,
  original: Original | null,
  now: number,
): number {
  const row = database
    .prepare(`
      UPDATE drafts SET state = 'open', content = ?1, message_id = NULL, version = version + 1,
        changed_at = ?2, behind_since = ?2
      WHERE message_id = ?3 AND state = 'sent' RETURNING id`)
    .get(JSON.stringify(fields), now, message);
  const id = row ? Number(row.id) : insertDraft(database, { fields, original, version: 1 }, now);
  database
    .prepare(`
      INSERT INTO draft_files (draft_id, name, type, content_id, content)
      SELECT ?, name, type, content_id, content FROM files WHERE message_id = ? ORDER BY position`)
    .run(id, message);
  return id;
}

/** The size and the date are enough where a message has no Message-ID. */
const isSameMessage = (a: MessageReference, b: MessageReference) =>
  a.gmailId !== null || b.gmailId !== null
    ? a.gmailId === b.gmailId
    : a.headerId === b.headerId && a.size === b.size && a.date === b.date;

const toFound = ({ id, state }: Row) => ({
  id: Number(id),
  isDraft: state === 'open' || state === 'closed',
});

const toInput = (value: SQLOutputValue | undefined): SQLInputValue => value ?? null;

function toSummary(row: Row): DraftSummary {
  const { subject, to, cc, bcc } = JSON.parse(String(row.content)) as DraftFields;
  return {
    id: Number(row.id),
    account: String(row.account),
    subject,
    to,
    cc,
    bcc,
    changedAt: Number(row.changed_at),
    // One that was made from a message of the server and not changed is there as that message.
    isCopied: row.version === row.copy_version && (row.version !== 0 || row.source !== null),
    isInFolder: row.copy_version !== 0 || row.source !== null,
    isOpen: row.state === 'open',
  };
}

const toDraftFile = (row: Row): DraftFile => ({
  id: Number(row.id),
  name: String(row.name),
  type: String(row.type),
  contentId: row.content_id === null ? null : String(row.content_id),
  content: row.content as Uint8Array,
});
