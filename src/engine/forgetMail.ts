import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './database.ts';

/** Takes everything of an account out of `cache.db`, with the changes that still wait. */
export function forgetMail(database: DatabaseSync, account: string): void {
  transaction(database, () => {
    // What belongs to a folder or a message goes with it.
    const tables = ['changes', 'folders', 'messages', 'conversation_keys', 'people', 'downloads'];
    for (const table of tables) {
      database.prepare(`DELETE FROM ${table} WHERE account = ?`).run(account);
    }
  });
}
