import type { DatabaseSync } from 'node:sqlite';
import { applySteps, openDurable } from '../database.ts';
import { joinOldMessages } from './conversations.ts';

export { transaction } from '../database.ts';

/** The steps that build `cache.db`, oldest first. */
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
    -- What to add to the server's counts to get what the user sees: waiting changes, and messages
    -- marked \\Deleted.
    total_shift INTEGER NOT NULL DEFAULT 0,
    unread_shift INTEGER NOT NULL DEFAULT 0,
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
    -- 1 while the user has changed the message and no check has seen the result: then the table
    -- shown says where it is, and not placements.
    is_changed INTEGER NOT NULL DEFAULT 0,
    UNIQUE (account, gmail_id)
  ) STRICT;
  CREATE INDEX messages_by_date ON messages (account, date);
  CREATE INDEX messages_changed ON messages (id) WHERE is_changed = 1;

  -- What the server has, as far as the app knows.
  CREATE TABLE placements (
    folder_id INTEGER NOT NULL REFERENCES folders ON DELETE CASCADE,
    uid INTEGER NOT NULL,
    message_id INTEGER NOT NULL REFERENCES messages ON DELETE CASCADE,
    -- The message's own date, repeated here so that one index gives a folder in order.
    date INTEGER NOT NULL,
    -- Kept for each folder, because \\Deleted belongs to one folder's copy only.
    flags TEXT NOT NULL,
    -- 1 when the message is marked \\Deleted here, or when the table shown says where it is. A
    -- generated column would keep the index from being enough by itself.
    is_hidden INTEGER NOT NULL,
    PRIMARY KEY (folder_id, uid)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX placements_by_date ON placements (folder_id, is_hidden, date, uid);
  -- With all that a search has to know about a place.
  CREATE INDEX placements_by_message ON placements (message_id, is_hidden, date);

  -- What the user asked for, oldest first, one row for each message. A row stays until the first
  -- check after the server has made the change. It repeats all it needs to find its message on the
  -- server, because a check can remove the rows of the message and of its folder.
  CREATE TABLE changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account TEXT NOT NULL,
    -- What the user did, for the event when it fails.
    action TEXT NOT NULL,
    kind TEXT NOT NULL,
    flag TEXT,
    message_id INTEGER NOT NULL,
    -- The folder to change it in, and its number there. Without a number it is found by identity.
    path TEXT NOT NULL,
    uid_validity INTEGER,
    uid INTEGER,
    target TEXT,
    -- The identity. The last three are for providers other than Gmail.
    gmail_id TEXT,
    header_id TEXT,
    size INTEGER NOT NULL,
    date INTEGER NOT NULL,
    -- The flags it had, for showing it when the server has it nowhere.
    flags TEXT NOT NULL,
    -- 1 from just before the server is asked. The answer can get lost.
    is_tried INTEGER NOT NULL DEFAULT 0,
    -- Where a move has to be made of a copy and a deletion: the target's next number before the
    -- copy was asked for, which tells the copy from what was there before.
    copied_from INTEGER,
    is_done INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX changes_by_message ON changes (message_id);

  -- Where the user sees the messages that have rows in changes.
  CREATE TABLE shown (
    folder_id INTEGER NOT NULL REFERENCES folders ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES messages ON DELETE CASCADE,
    date INTEGER NOT NULL,
    -- 0 when it is not known. It only puts messages of the same date in order.
    uid INTEGER NOT NULL,
    flags TEXT NOT NULL,
    PRIMARY KEY (folder_id, message_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX shown_by_date ON shown (folder_id, date, uid);
  CREATE INDEX shown_by_message ON shown (message_id);

  CREATE TABLE bodies (
    message_id INTEGER PRIMARY KEY REFERENCES messages ON DELETE CASCADE,
    -- The message exactly as the server has it.
    source BLOB NOT NULL
  ) STRICT;

  -- The words of each message, under its id. The index keeps no copy of the text, so a row can be
  -- replaced or deleted but not read back. The two last columns are empty until the body has been
  -- read. The prefix is for the first letter that someone types, which is slow without it.
  CREATE VIRTUAL TABLE search USING fts5 (
    subject, sender, recipients, reply_to, body, attachments,
    content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 2', prefix = '1'
  );
  -- Every body replaces a row. At the usual 10 percent of replaced rows the index tidies up so
  -- often that one message in a thousand takes some hundred milliseconds.
  INSERT INTO search (search, rank) VALUES ('deletemerge', 40);

  CREATE VIEW searchable_headers AS
  SELECT
    id,
    subject,
    (SELECT group_concat(concat_ws(' ', value ->> 'name', value ->> 'address'), ' ')
      FROM json_each(messages.sender)) AS sender,
    (SELECT group_concat(concat_ws(' ', value ->> 'name', value ->> 'address'), ' ')
      FROM (
        SELECT value FROM json_each(messages.recipients)
        UNION ALL SELECT value FROM json_each(messages.cc)
        UNION ALL SELECT value FROM json_each(messages.bcc)
      )) AS recipients,
    (SELECT group_concat(concat_ws(' ', value ->> 'name', value ->> 'address'), ' ')
      FROM json_each(messages.reply_to)) AS reply_to
  FROM messages;

  CREATE TRIGGER message_added AFTER INSERT ON messages BEGIN
    INSERT INTO search (rowid, subject, sender, recipients, reply_to)
    SELECT * FROM searchable_headers WHERE id = new.id;
  END;
  CREATE TRIGGER message_deleted AFTER DELETE ON messages BEGIN
    DELETE FROM search WHERE rowid = old.id;
  END;

  -- Bodies whose words are not in the index yet.
  CREATE TABLE unindexed_bodies (
    message_id INTEGER PRIMARY KEY REFERENCES messages ON DELETE CASCADE
  ) STRICT;
  CREATE TRIGGER body_added AFTER INSERT ON bodies BEGIN
    INSERT OR IGNORE INTO unindexed_bodies (message_id) VALUES (new.message_id);
  END;

  -- What was downloaded in each minute, for the limit on downloads.
  CREATE TABLE downloads (
    account TEXT NOT NULL,
    minute INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    PRIMARY KEY (account, minute)
  ) STRICT, WITHOUT ROWID;
  `,
  `
  -- Which messages belong together. A conversation has no table of its own, only a number.
  CREATE TABLE conversation_members (
    message_id INTEGER PRIMARY KEY REFERENCES messages ON DELETE CASCADE,
    conversation_id INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX members_by_conversation ON conversation_members (conversation_id);

  -- What a message has to name to belong to a conversation. No key is in two of them.
  CREATE TABLE conversation_keys (
    account TEXT NOT NULL,
    key TEXT NOT NULL,
    conversation_id INTEGER NOT NULL,
    PRIMARY KEY (account, key)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX keys_by_conversation ON conversation_keys (conversation_id);

  -- With the message, so that a whole list is read from this index alone.
  DROP INDEX placements_by_date;
  CREATE INDEX placements_by_date ON placements (folder_id, is_hidden, date, uid, message_id);
  CREATE INDEX placements_flagged ON placements (folder_id, message_id)
    WHERE is_hidden = 0 AND instr(flags, '\\Flagged') > 0;
  CREATE INDEX messages_with_attachments ON messages (id) WHERE has_attachments = 1;
  `,
  `
  -- 1 for what goes to many, such as a mailing list. It is not known of messages from before.
  ALTER TABLE messages ADD COLUMN is_bulk INTEGER NOT NULL DEFAULT 0;
  -- 1 when its sender is counted in people, 2 when its recipients are, and 3 for both.
  ALTER TABLE messages ADD COLUMN counted INTEGER NOT NULL DEFAULT 0;

  -- Whom the user has written to and got mail from, for completing addresses.
  CREATE TABLE people (
    account TEXT NOT NULL,
    -- In small letters, and as it was last written.
    address TEXT NOT NULL,
    spelled TEXT NOT NULL,
    name TEXT NOT NULL,
    -- The parts of both, without accents, each with a space before it.
    words TEXT NOT NULL,
    -- The date of the message that the name is from.
    named_at INTEGER NOT NULL,
    sent INTEGER NOT NULL DEFAULT 0,
    sent_at INTEGER,
    received INTEGER NOT NULL DEFAULT 0,
    received_at INTEGER,
    PRIMARY KEY (address, account)
  ) STRICT, WITHOUT ROWID;

  -- Messages whose people are not counted yet. Those in Sent count for their recipients.
  CREATE TABLE uncounted (
    message_id INTEGER NOT NULL REFERENCES messages ON DELETE CASCADE,
    is_sent INTEGER NOT NULL,
    PRIMARY KEY (message_id, is_sent)
  ) STRICT, WITHOUT ROWID;
  CREATE TRIGGER place_added AFTER INSERT ON placements BEGIN
    INSERT OR IGNORE INTO uncounted (message_id, is_sent)
    SELECT new.message_id, COALESCE(role = 'sent', 0) FROM folders
    WHERE id = new.folder_id AND COALESCE(role, '') NOT IN ('drafts', 'junk', 'trash');
  END;
  INSERT OR IGNORE INTO uncounted (message_id, is_sent)
  SELECT message_id, COALESCE(role = 'sent', 0)
  FROM placements JOIN folders ON folders.id = folder_id
  WHERE COALESCE(role, '') NOT IN ('drafts', 'junk', 'trash');
  `,
];

export function openCache(path: string): DatabaseSync {
  const database = openDurable(path);
  try {
    applySteps(database, migrations, {
      tooNew: 'The downloaded mail was saved by a newer version of MacMail',
    });
    joinOldMessages(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
