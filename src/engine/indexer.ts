import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './cache/schema.ts';
import { normalize } from './cache/search.ts';
import { type ReadableText, readText } from './readableText.ts';

/** So that one huge message cannot fill the index. */
const mostCharacters = 200_000;

/**
 * Puts the words of downloaded bodies into the search index, one message at a time between other
 * work. The headers are there already: the cache adds them with the message.
 */
export class Indexer {
  readonly #database: DatabaseSync;
  #running: Promise<void> | undefined;
  #isStopped = false;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  /** To be called at the start and after a body was saved. It returns at once. */
  wake(): void {
    if (!this.#isStopped) this.#running ??= this.#run();
  }

  /** Resolves when nothing uses the database any more. What is left waits for the next start. */
  async stop(): Promise<void> {
    this.#isStopped = true;
    await this.#running;
  }

  async #run(): Promise<void> {
    try {
      for (;;) {
        // Everything else that waits has its turn before each message.
        await new Promise((resolve) => setImmediate(resolve));
        if (this.#isStopped) return;
        const next = this.#database
          .prepare(`
            SELECT message_id, source
            FROM unindexed_bodies JOIN bodies USING (message_id) ORDER BY message_id LIMIT 1`)
          .get();
        if (!next) return;
        await this.#index(Number(next.message_id), next.source as Uint8Array);
      }
    } catch {
      // The database could not be written, for example because the disk is full. Downloading goes
      // on, and the messages are still in the list the next time.
    } finally {
      this.#running = undefined;
    }
  }

  async #index(id: number, source: Uint8Array): Promise<void> {
    let text: ReadableText | undefined;
    try {
      text = await readText(source, mostCharacters);
    } catch {
      // It cannot be parsed, and could not another time. Its headers are in the index already.
    }
    transaction(this.#database, () => {
      if (text) saveText(this.#database, id, text);
      this.#database.prepare('DELETE FROM unindexed_bodies WHERE message_id = ?').run(id);
    });
  }
}

/** Does nothing when the message has been removed meanwhile. */
export function saveText(database: DatabaseSync, id: number, text: ReadableText): void {
  database
    .prepare(`
      INSERT OR REPLACE INTO search
        (rowid, subject, sender, recipients, reply_to, body, attachments)
      SELECT *, ?, ? FROM searchable_headers WHERE id = ?`)
    .run(normalize(text.body), normalize(text.attachments), id);
}
