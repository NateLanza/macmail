import { DatabaseSync } from 'node:sqlite';

/**
 * Opens a database whose every commit is on the drive before the call returns, so that a crash or
 * a power cut cannot take back something the app has said is saved.
 *
 * On a Mac a plain flush leaves data in the drive's own cache. `fullfsync` makes SQLite ask the
 * drive to empty it, for commits and for the write-ahead log's checkpoints.
 */
export function openDurable(path: string): DatabaseSync {
  const database = new DatabaseSync(path);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA fullfsync = ON;
    PRAGMA checkpoint_fullfsync = ON;
    PRAGMA foreign_keys = ON;
  `);
  return database;
}

/** Reads one of SQLite's number settings back from the open database. */
export function readNumberPragma(
  database: DatabaseSync,
  name: 'synchronous' | 'fullfsync' | 'checkpoint_fullfsync' | 'foreign_keys',
): number {
  const row = database.prepare(`PRAGMA ${name}`).get();
  const value = row?.[name];
  if (typeof value !== 'number') throw new Error(`SQLite gave no value for ${name}`);
  return value;
}
