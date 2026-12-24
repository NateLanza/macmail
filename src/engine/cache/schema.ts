import type { DatabaseSync } from 'node:sqlite';
import { openDurable } from '../database.ts';

/**
 * The steps that build `cache.db`, oldest first. A step that has been released is never edited: a
 * change to the structure is a new step at the end.
 */
const migrations = [
  `
  CREATE TABLE folders (
    id INTEGER PRIMARY KEY,
    account TEXT NOT NULL,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    delimiter TEXT NOT NULL,
    role TEXT,
    selectable INTEGER NOT NULL,
    -- What the server said when the folder's messages were last brought up to date.
    uid_validity INTEGER,
    uid_next INTEGER,
    -- As text, because it can be larger than a JavaScript number holds.
    highest_modseq TEXT,
    total INTEGER NOT NULL DEFAULT 0,
    unread INTEGER NOT NULL DEFAULT 0,
    UNIQUE (account, path)
  ) STRICT;

  CREATE TABLE messages (
    -- Never used again after a deletion, so that a window cannot get another message by mistake.
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account TEXT NOT NULL,
    -- X-GM-MSGID. Null for other providers, where each folder's copy is a message of its own.
    gmail_id TEXT,
    date INTEGER NOT NULL,
    size INTEGER NOT NULL,
    has_attachments INTEGER NOT NULL,
    subject TEXT NOT NULL,
    -- Lists of names and addresses, as JSON.
    sender TEXT NOT NULL,
    recipients TEXT NOT NULL,
    cc TEXT NOT NULL,
    bcc TEXT NOT NULL,
    reply_to TEXT NOT NULL,
    sent_at INTEGER,
    -- The Message-ID header.
    header_id TEXT,
    in_reply_to TEXT,
    -- Message IDs, separated by spaces.
    reference_ids TEXT NOT NULL,
    UNIQUE (account, gmail_id)
  ) STRICT;
  CREATE INDEX messages_by_date ON messages (account, date);

  CREATE TABLE placements (
    folder_id INTEGER NOT NULL REFERENCES folders ON DELETE CASCADE,
    uid INTEGER NOT NULL,
    message_id INTEGER NOT NULL REFERENCES messages ON DELETE CASCADE,
    -- The message's own date, repeated here so that one index gives a folder in order.
    date INTEGER NOT NULL,
    -- Kept for each folder, because \\Deleted belongs to one folder's copy only.
    flags TEXT NOT NULL,
    PRIMARY KEY (folder_id, uid)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX placements_by_date ON placements (folder_id, date, uid);
  CREATE INDEX placements_by_message ON placements (message_id);

  CREATE TABLE bodies (
    message_id INTEGER PRIMARY KEY REFERENCES messages ON DELETE CASCADE,
    -- The message exactly as the server has it.
    source BLOB NOT NULL
  ) STRICT;

  -- What was downloaded in each minute, for the limit on downloads.
  CREATE TABLE downloads (
    account TEXT NOT NULL,
    minute INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    PRIMARY KEY (account, minute)
  ) STRICT, WITHOUT ROWID;
  `,
];

export function openCache(path: string): DatabaseSync {
  const database = openDurable(path);
  try {
    const version = Number(database.prepare('PRAGMA user_version').get()?.user_version);
    if (version > migrations.length) {
      throw new Error('The downloaded mail was saved by a newer version of MacMail');
    }
    for (const [index, step] of migrations.entries()) {
      if (index < version) continue;
      transaction(database, () => {
        database.exec(step);
        database.exec(`PRAGMA user_version = ${index + 1}`);
      });
    }
    return database;
  } catch (error) {
    database.close();
    throw error;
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
    database.exec('ROLLBACK');
    throw error;
  }
}
