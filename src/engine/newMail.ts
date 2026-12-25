import type { DatabaseSync } from 'node:sqlite';
import type { Address, NewMail, NewMessage } from '../shared/mail.ts';

/** What a check has found in the Inbox of an account, by the ids of the messages. */
export interface Arrivals {
  ids: readonly number[];
  /** It was the first check since the app started or got its connection back. */
  isAfterGap: boolean;
}

interface Options {
  database: DatabaseSync;
  /** Whether an account is about to say what has come while there was no connection. */
  isAwaited(): boolean;
  tell(mail: NewMail): void;
}

/**
 * Says what new mail has come in. What came during a gap is told once for all accounts, as soon as
 * each of them has looked, or cannot be reached.
 */
export class NewMailTeller {
  readonly #options: Options;
  #afterGap: number[] = [];

  constructor(options: Options) {
    this.#options = options;
  }

  arrived({ ids, isAfterGap }: Arrivals): void {
    if (isAfterGap) this.#afterGap.push(...ids);
    else this.#tell(ids, false);
  }

  /** To be called when the state of an account has changed. */
  accountChanged(): void {
    if (this.#afterGap.length === 0 || this.#options.isAwaited()) return;
    const ids = this.#afterGap;
    this.#afterGap = [];
    this.#tell(ids, true);
  }

  /** Leaves out what was read or filed by now, here or by another program. */
  #tell(ids: readonly number[], isAfterGap: boolean): void {
    const messages = unreadInInbox(this.#options.database, ids);
    if (messages.length > 0) this.#options.tell({ messages, isAfterGap });
  }
}

/** Those of the messages that the user sees as unread in an Inbox, newest first. */
function unreadInInbox(database: DatabaseSync, ids: readonly number[]): NewMessage[] {
  if (ids.length === 0) return [];
  return database
    .prepare(`
      SELECT messages.id, messages.account, sender, subject
      FROM messages JOIN (
        SELECT message_id, folder_id, flags FROM placements WHERE is_hidden = 0
        UNION ALL SELECT message_id, folder_id, flags FROM shown
      ) AS places ON places.message_id = messages.id
      JOIN folders ON folders.id = places.folder_id
      WHERE messages.id IN (SELECT value FROM json_each(?))
        AND folders.role = 'inbox' AND instr(places.flags, '\\Seen') = 0
      GROUP BY messages.id
      ORDER BY messages.date DESC, messages.id DESC`)
    .all(JSON.stringify(ids))
    .map((row) => ({
      id: Number(row.id),
      account: String(row.account),
      from: JSON.parse(String(row.sender)) as Address[],
      subject: String(row.subject),
    }));
}
