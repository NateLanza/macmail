import type { DatabaseSync } from 'node:sqlite';
import { transaction } from '../database.ts';

/** What says which conversation a message belongs to. */
export interface Links {
  /** X-GM-THRID. Gmail has decided then, and nothing else counts. */
  threadId?: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  /** Oldest first, as the sender wrote them. */
  references: readonly string[];
}

/**
 * How many references of one message count: the first, which is the beginning of the conversation,
 * and the newest. A sender can write any number of them, and each costs a look into the database.
 */
const mostReferences = 20;
/** Of an ID. No mail program makes one this long. */
const longestId = 1_000;

/** Two messages with a key in common belong together. */
export function conversationKeys({ threadId, messageId, inReplyTo, references }: Links): string[] {
  if (threadId) return [`gmail ${threadId}`];
  const ids = [
    ...(messageId?.match(/<[^<>\s]+>/g) ?? []).slice(0, 1),
    ...(inReplyTo?.match(/<[^<>\s]+>/g) ?? []).slice(0, 1),
    ...references.slice(0, 1),
    ...references.slice(1).slice(-mostReferences),
  ];
  return [...new Set(ids)].filter((id) => id.length <= longestId);
}

/**
 * Puts a new message into its conversation. A message can name several that had nothing to do with
 * each other until now: then they become one. So the order in which messages arrive makes no
 * difference. Has to run in a transaction.
 */
export function joinConversation(
  database: DatabaseSync,
  account: string,
  messageId: number,
  keys: readonly string[],
): void {
  const find = database.prepare(
    'SELECT conversation_id FROM conversation_keys WHERE account = ? AND key = ?',
  );
  const known = new Set(
    keys.flatMap((key) => {
      const row = find.get(account, key);
      return row ? [Number(row.conversation_id)] : [];
    }),
  );
  // The id of a message is never used again, so it is good for a new conversation.
  const [into = messageId, ...others] = known.size > 1 ? largestFirst(database, known) : known;
  for (const other of others) {
    for (const table of ['conversation_members', 'conversation_keys']) {
      database
        .prepare(`UPDATE ${table} SET conversation_id = ? WHERE conversation_id = ?`)
        .run(into, other);
    }
  }
  database
    .prepare('INSERT INTO conversation_members (message_id, conversation_id) VALUES (?, ?)')
    .run(messageId, into);
  const add = database.prepare(
    'INSERT OR IGNORE INTO conversation_keys (account, key, conversation_id) VALUES (?, ?, ?)',
  );
  for (const key of keys) add.run(account, key, into);
}

/** The small ones go into the large one, so that joining many of them stays quick. */
function largestFirst(database: DatabaseSync, conversations: ReadonlySet<number>): number[] {
  const count = database.prepare(
    'SELECT COUNT(*) AS size FROM conversation_keys WHERE conversation_id = ?',
  );
  const sizes = new Map([...conversations].map((id) => [id, Number(count.get(id)?.size)]));
  return [...conversations].sort((a, b) => (sizes.get(b) ?? 0) - (sizes.get(a) ?? 0) || a - b);
}

/** Forgets what led to conversations of which no message is left. */
export function dropEmptyConversations(database: DatabaseSync, account: string): void {
  database
    .prepare(`
      DELETE FROM conversation_keys
      WHERE account = ? AND NOT EXISTS (
        SELECT 1 FROM conversation_members AS members
        WHERE members.conversation_id = conversation_keys.conversation_id
      )`)
    .run(account);
}

/** For a cache from before there were conversations. */
export function joinOldMessages(database: DatabaseSync): void {
  const isNeeded = database
    .prepare(`
      SELECT EXISTS (SELECT 1 FROM messages)
        AND NOT EXISTS (SELECT 1 FROM conversation_members) AS needed`)
    .get();
  if (isNeeded?.needed !== 1) return;
  transaction(database, () => {
    const rows = database
      .prepare('SELECT id, account, header_id, in_reply_to, reference_ids FROM messages')
      .all();
    for (const row of rows) {
      const keys = conversationKeys({
        messageId: row.header_id as string | null,
        inReplyTo: row.in_reply_to as string | null,
        references: String(row.reference_ids).split(' ').filter(Boolean),
      });
      joinConversation(database, String(row.account), Number(row.id), keys);
    }
  });
}
