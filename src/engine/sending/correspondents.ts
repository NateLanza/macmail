import type { DatabaseSync } from 'node:sqlite';
import type { Address } from '../../shared/mail.ts';

/** What `outbox.db` knows about people, for suggesting them as recipients. */
export class Correspondents {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  /** Who got a message from this account, with the time of the last one. */
  writtenTo(account: string): (Address & { at: number })[] {
    const rows = this.#database
      .prepare(`
        SELECT name, address, MAX(saved_at) AS at
        FROM recipients JOIN messages ON messages.id = message_id
        WHERE account = ? AND recipients.state = 'accepted' GROUP BY address`)
      .all(account);
    return rows.map((row) => ({
      name: String(row.name),
      address: String(row.address),
      at: Number(row.at),
    }));
  }

  /** Whom the user does not want to see any more: the address in small letters, and since when. */
  forgotten(): Map<string, number> {
    const rows = this.#database.prepare('SELECT * FROM forgotten_people').all();
    return new Map(rows.map((row) => [String(row.address), Number(row.forgotten_at)]));
  }

  forget(address: string, now: number): void {
    this.#database
      .prepare('INSERT OR REPLACE INTO forgotten_people (address, forgotten_at) VALUES (?, ?)')
      .run(address.toLowerCase(), now);
  }
}
