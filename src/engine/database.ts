import { DatabaseSync } from 'node:sqlite';

/**
 * Opens a database whose every commit is on the drive before the call returns, so that a crash or
 * a power cut cannot take back something the app has said is saved. `withoutWaiting` is the exception.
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

interface Structure {
  /** What the user reads when the database comes from a newer version of the app. */
  tooNew: string;
  /** Called before the first step that changes a database which has been in use. */
  beforeChange?(): void;
}

/**
 * Brings a database to its newest structure. A step that has been released is never edited: a
 * change to the structure is a new step at the end.
 */
export function applySteps(
  database: DatabaseSync,
  steps: readonly string[],
  { tooNew, beforeChange }: Structure,
): void {
  const version = Number(database.prepare('PRAGMA user_version').get()?.user_version);
  if (version > steps.length) throw new Error(tooNew);
  if (version > 0 && version < steps.length) beforeChange?.();
  for (const [index, step] of steps.entries()) {
    if (index < version) continue;
    transaction(database, () => {
      database.exec(step);
      database.exec(`PRAGMA user_version = ${index + 1}`);
    });
  }
}

/** All of `work` is saved, or none of it. */
export function transaction<T>(database: DatabaseSync, work: () => T): T {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    // SQLite has done it already when the disk is full, and asking again would hide the reason.
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}

/**
 * For writes that can be made again from what else is in this database. They do not wait for the
 * drive. When the power fails, the last of them are gone as a whole and nothing is damaged. The
 * next write of the usual kind takes them to the drive with it.
 */
export function withoutWaiting<T>(database: DatabaseSync, write: () => T): T {
  database.exec('PRAGMA synchronous = NORMAL');
  try {
    return write();
  } finally {
    database.exec('PRAGMA synchronous = FULL');
  }
}
