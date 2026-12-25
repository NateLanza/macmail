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
    files_copies INTEGER NOT NULL DEFAULT 0,
    -- What the user writes from, as JSON, for answering while the account does not run.
    addresses TEXT NOT NULL DEFAULT '[]'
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
    -- The message it answers or forwards and the flag for that one, as JSON.
    original TEXT,
    -- When a report came that names no recipient.
    bounced_at INTEGER,
    -- 0 from the moment a report was read until the user was told.
    is_bounce_told INTEGER NOT NULL DEFAULT 1,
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
    bounced_at INTEGER,
    bounce_words TEXT,
    bounce_status TEXT,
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

  -- A draft, and what is known of its copy on the server. When the draft has become something else,
  -- its row stays without the text until the copy is dealt with.
  CREATE TABLE drafts (
    -- Never used again, like that of a message.
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account TEXT NOT NULL,
    -- Names the draft in the header of its copies.
    mark TEXT NOT NULL UNIQUE,
    -- Only the first two are drafts, with a window and without. One that was discarded keeps its
    -- text until a copy is in Trash. 'moved' is what a draft leaves behind in an account when the
    -- user chooses to write from another one.
    state TEXT NOT NULL CHECK (state IN ('open', 'closed', 'sent', 'discarded', 'moved')),
    -- What the window saved, as JSON, without the files.
    content TEXT,
    original TEXT,
    -- Counts the changes. 0 means that nobody has saved anything yet.
    version INTEGER NOT NULL DEFAULT 0,
    made_at INTEGER NOT NULL,
    changed_at INTEGER NOT NULL,
    -- Since when there are changes that the server's copy does not have.
    behind_since INTEGER,
    -- The message that it was sent as, and the draft that a moved one went on as.
    message_id INTEGER REFERENCES messages ON DELETE SET NULL,
    moved_to INTEGER,
    -- The version of the newest copy that is known to be there, or 0, and where it is. The numbers
    -- are missing when the server did not say them.
    copy_version INTEGER NOT NULL DEFAULT 0,
    copy_uid_validity INTEGER,
    copy_uid INTEGER,
    copied_at INTEGER,
    -- Gmail only: the X-GM-MSGIDs of older copies on their way through Trash, as JSON.
    leaving TEXT NOT NULL DEFAULT '[]',
    -- The message of another mail program that the draft was made from, as JSON, until it can go.
    source TEXT,
    CHECK ((content IS NOT NULL) = (state IN ('open', 'closed', 'discarded')))
  ) STRICT;
  CREATE INDEX drafts_by_account ON drafts (account);
  CREATE INDEX drafts_by_message ON drafts (message_id);

  CREATE TABLE draft_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    draft_id INTEGER NOT NULL REFERENCES drafts ON DELETE CASCADE,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    content_id TEXT,
    content BLOB NOT NULL
  ) STRICT;
  CREATE INDEX draft_files_by_draft ON draft_files (draft_id);

  -- What is still to be done to messages that this app did not write: a flag for an original that
  -- was answered, or Trash for a draft of another program that ours has replaced.
  CREATE TABLE errands (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account TEXT NOT NULL,
    task TEXT NOT NULL CHECK (task IN ('\\Answered', '$Forwarded', 'trash')),
    -- What tells the message from others, as JSON. The cache and its ids can be made anew.
    message TEXT NOT NULL
  ) STRICT;
  `,
  // 0 from the moment a report was read until the user has looked at it.
  'ALTER TABLE messages ADD COLUMN is_bounce_seen INTEGER NOT NULL DEFAULT 1',
  // The moment that the user chose for sending. Then 1 from when that moment was missed, because
  // the app was closed or the Mac slept, until the user was told.
  `ALTER TABLE messages ADD COLUMN planned_at INTEGER;
  ALTER TABLE messages ADD COLUMN is_missed INTEGER NOT NULL DEFAULT 0;`,
  // Whom the user does not want to be suggested as a recipient any more, in small letters.
  `CREATE TABLE forgotten_people (
    address TEXT PRIMARY KEY,
    forgotten_at INTEGER NOT NULL
  ) STRICT;`,
  // What the window for writing calls a file. When the engine has stopped before its answer, the
  // window adds the file once more, and it must not be there twice.
  'ALTER TABLE draft_files ADD COLUMN key TEXT',
  // 1 when a look in Sent has shown that this attempt, whose answer is missing, did not arrive.
  'ALTER TABLE attempts ADD COLUMN is_ruled_out INTEGER NOT NULL DEFAULT 0',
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
