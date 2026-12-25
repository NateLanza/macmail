import { closeSync, fsyncSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { applySteps, openDurable } from '../database.ts';

/** The steps that build `outbox.db`, oldest first. */
export const outboxSteps = [
  `
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    -- 1 when the last copy in Sent that had to come was not put there by this app.
    files_copies INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE TABLE messages (
    -- Never used again, so that a window cannot get another message by mistake.
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account TEXT NOT NULL,
    -- The Message-ID header, and the header of our own.
    header_id TEXT NOT NULL UNIQUE,
    mark TEXT NOT NULL UNIQUE,
    -- The Message-ID of the copy in Sent, which a server can have replaced.
    copy_header_id TEXT,
    sender_name TEXT NOT NULL,
    sender_address TEXT NOT NULL,
    subject TEXT NOT NULL,
    saved_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'sending', 'retrying', 'accepted',
      'confirmed', 'unclear', 'needs-attention', 'given-up')),
    -- When it may go. Only while it is waiting or retrying.
    next_at INTEGER,
    -- The time of the first attempt, which is the time in its Date header.
    dated_at INTEGER,
    -- Since when it could have been sent and was not, for the word to the user when that is long.
    trying_since INTEGER,
    is_late_told INTEGER NOT NULL DEFAULT 0,
    -- How often this message by itself has failed in a row.
    failures INTEGER NOT NULL DEFAULT 0,
    unclear_since INTEGER,
    needs_answer INTEGER NOT NULL DEFAULT 0,
    -- 1 once the user was told that the message needs them in the state it is in.
    is_told INTEGER NOT NULL DEFAULT 0,
    is_sign_in_refused INTEGER NOT NULL DEFAULT 0,
    reason TEXT,
    accepted_at INTEGER,
    confirmed_at INTEGER,
    -- The copy in Sent. Null until a server has taken the message.
    copy TEXT CHECK (copy IN ('wanted', 'there', 'none')),
    -- 1 from just before the app puts a copy there itself. The answer can get lost.
    is_own_copy INTEGER NOT NULL DEFAULT 0,
    -- A message that is to go and has no time for it would never go.
    CHECK ((next_at IS NOT NULL) = (state IN ('waiting', 'retrying')))
  ) STRICT;
  CREATE INDEX messages_by_state ON messages (account, state);
  CREATE INDEX messages_by_copy ON messages (copy_header_id);

  -- What is deleted when the message is done with.
  CREATE TABLE contents (
    message_id INTEGER PRIMARY KEY REFERENCES messages ON DELETE CASCADE,
    -- The finished message without its Date header, which is put before it.
    source BLOB NOT NULL,
    -- What the writing window handed in, as JSON, without the files.
    draft TEXT NOT NULL
  ) STRICT;
  CREATE TABLE files (
    message_id INTEGER NOT NULL REFERENCES contents ON DELETE CASCADE,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    content_id TEXT,
    content BLOB NOT NULL,
    PRIMARY KEY (message_id, position)
  ) STRICT;

  CREATE TABLE recipients (
    message_id INTEGER NOT NULL REFERENCES messages ON DELETE CASCADE,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    address TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('to', 'cc', 'bcc')),
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'accepted', 'refused')),
    words TEXT,
    PRIMARY KEY (message_id, position)
  ) STRICT;

  CREATE TABLE attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL REFERENCES messages ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    reached TEXT NOT NULL CHECK (reached IN ('connecting', 'signing-in', 'addressing', 'body',
      'handed-over', 'answered')),
    result TEXT CHECK (result IN ('accepted', 'refused', 'failed', 'unclear')),
    -- Whom it was for and what the server said about each, as JSON.
    recipients TEXT NOT NULL,
    words TEXT
  ) STRICT;
  CREATE INDEX attempts_by_message ON attempts (message_id);
  `,
];

/**
 * Opens the database of the messages to send. Nothing else holds them, so before its structure
 * changes, a copy of it is made next to it. `now` goes into the name of the copy.
 */
export function openOutbox(path: string, now: number, steps = outboxSteps): DatabaseSync {
  const database = openDurable(path);
  try {
    applySteps(database, steps, {
      tooNew: 'The outbox was saved by a newer version of MacMail',
      beforeChange: () => copyDatabase(database, path, now),
    });
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function copyDatabase(database: DatabaseSync, path: string, now: number): void {
  const date = new Date(now).toISOString().replaceAll(':', '-');
  const copy = join(dirname(path), `outbox ${date}.db`);
  database.prepare('VACUUM INTO ?').run(copy);
  // SQLite does not wait for the drive here.
  for (const written of [copy, dirname(path)]) {
    const file = openSync(written, 'r');
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
  }
}
