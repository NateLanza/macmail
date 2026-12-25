import type { DatabaseSync } from 'node:sqlite';
import type { FolderRole } from '../../shared/mail.ts';

export type ChangeKind = 'add-flag' | 'remove-flag' | 'move' | 'copy' | 'delete';

/** One thing to change about one message. A copy is only for Gmail, where it adds a label. */
export interface Step {
  kind: ChangeKind;
  flag: string | null;
  /** The folder in which the message is changed. */
  path: string;
  /** Where it goes. Null for flags and for deleting. */
  target: string | null;
}

/** Where a message is and how it is marked. */
export interface View {
  paths: Set<string>;
  flags: Set<string>;
}

export type Roles = ReadonlyMap<FolderRole, string>;

/** \Recent is about the connection and not about the message. */
export const flagText = (flags: Iterable<string>) =>
  [...flags]
    .filter((flag) => flag !== '\\Recent')
    .sort()
    .join(' ');

export const readFlags = (text: unknown) => new Set(String(text).split(' ').filter(Boolean));

export const isBin = (path: string | null, roles: Roles) =>
  path !== null && (path === roles.get('trash') || path === roles.get('junk'));

/**
 * What a message looks like after a step. Taking a step that has been taken already changes
 * nothing, so it does not matter how much of it the cache has heard of from the server.
 */
export function follow(view: View, step: Step, isGmail: boolean, roles: Roles): View {
  const paths = new Set(view.paths);
  const flags = new Set(view.flags);
  const { kind, flag, path, target } = step;
  if (kind === 'add-flag' && flag) flags.add(flag);
  if (kind === 'remove-flag' && flag) flags.delete(flag);
  if (kind === 'delete' || kind === 'move') paths.delete(path);
  if (target !== null) paths.add(target);
  if (!isGmail) return { paths, flags };

  // On Gmail a folder is a label: All Mail has everything outside Trash and Junk, and Starred is
  // the flag seen as a folder.
  const all = roles.get('all');
  const starred = roles.get('flagged');
  if (target !== null && isBin(target, roles)) return { paths: new Set([target]), flags };
  if (target !== null) {
    for (const bin of [roles.get('trash'), roles.get('junk')]) if (bin) paths.delete(bin);
    if (all) paths.add(all);
    if (kind === 'move' && path === starred) flags.delete('\\Flagged');
    if (target === starred) flags.add('\\Flagged');
  }
  const isInBin = [...paths].some((one) => isBin(one, roles));
  if (starred && paths.size > 0 && !isInBin) {
    if (flags.has('\\Flagged')) paths.add(starred);
    else paths.delete(starred);
  }
  return { paths, flags };
}

export function readRoles(database: DatabaseSync, account: string): Roles {
  const rows = database
    .prepare('SELECT role, path FROM folders WHERE account = ? AND role IS NOT NULL')
    .all(account);
  return new Map(rows.map((row) => [row.role as FolderRole, String(row.path)]));
}

interface Spot {
  folderId: number;
  uid: number;
  flags: string;
}

const readSpot = (row: Record<string, unknown>): Spot => ({
  folderId: Number(row.folder_id),
  uid: Number(row.uid),
  flags: String(row.flags),
});

/** Other mail programs leave these out too. For the column `is_hidden`, so a number. */
export const isDeleted = (flags: string) => Number(readFlags(flags).has('\\Deleted'));

/**
 * Lays the user's changes over what the server has, for every message that has any. It has to run
 * in the transaction of whatever wrote to `changes` or `placements`. Returns the folders that
 * look different now, as paths by account.
 */
export function layOver(database: DatabaseSync): Map<string, Set<string>> {
  const different = new Map<string, Set<string>>();
  const touched =
    '(SELECT message_id FROM changes UNION SELECT id FROM messages WHERE is_changed = 1)';
  const messages = database
    .prepare(`SELECT id, account, gmail_id, date, is_changed FROM messages WHERE id IN ${touched}`)
    .all();
  if (messages.length === 0) return different;

  const byMessage = (sql: string) =>
    Map.groupBy(database.prepare(sql).all(), (row) => Number(row.message_id));
  const steps = byMessage('SELECT * FROM changes ORDER BY id');
  const places = byMessage(
    `SELECT message_id, folder_id, uid, flags FROM placements
     WHERE message_id IN ${touched} ORDER BY folder_id, uid`,
  );
  const shown = byMessage('SELECT message_id, folder_id, uid, flags FROM shown ORDER BY folder_id');
  const folders = Map.groupBy(
    database.prepare('SELECT id, account, path FROM folders').all(),
    (row) => String(row.account),
  );

  const clear = database.prepare('DELETE FROM shown WHERE message_id = ?');
  const show = database.prepare(
    'INSERT INTO shown (folder_id, message_id, date, uid, flags) VALUES (?, ?, ?, ?, ?)',
  );
  const markMessage = database.prepare('UPDATE messages SET is_changed = ? WHERE id = ?');
  const hide = database.prepare('UPDATE placements SET is_hidden = 1 WHERE message_id = ?');
  const unhide = database.prepare(`
    UPDATE placements SET is_hidden = instr(flags, '\\Deleted') > 0 WHERE message_id = ?`);
  const shifts = new Map<number, { total: number; unread: number }>();
  const count = (spots: readonly Spot[], sign: 1 | -1) => {
    for (const { folderId, flags } of spots) {
      const shift = shifts.get(folderId) ?? { total: 0, unread: 0 };
      shift.total += sign;
      if (!readFlags(flags).has('\\Seen')) shift.unread += sign;
      shifts.set(folderId, shift);
    }
  };

  for (const [account, ofAccount] of Map.groupBy(messages, (row) => String(row.account))) {
    const roles = readRoles(database, account);
    const paths = new Map(
      (folders.get(account) ?? []).map((row) => [Number(row.id), String(row.path)]),
    );
    const ids = new Map([...paths].map(([id, path]) => [path, id]));
    const look = (spots: readonly Spot[]) =>
      JSON.stringify(spots.map(({ folderId, flags }) => [folderId, flags]));

    for (const message of ofAccount) {
      const id = Number(message.id);
      const isGmail = message.gmail_id !== null;
      const wasChanged = message.is_changed === 1;
      const own = steps.get(id);
      const live = (places.get(id) ?? []).map(readSpot).filter(({ flags }) => !isDeleted(flags));
      const before = wasChanged ? (shown.get(id) ?? []).map(readSpot) : live;
      let after = live;
      if (own) {
        let view: View = {
          paths: new Set(live.flatMap(({ folderId }) => paths.get(folderId) ?? [])),
          flags: readFlags(live[0]?.flags ?? own[0]?.flags ?? ''),
        };
        for (const step of own) view = follow(view, readStep(step), isGmail, roles);
        const flags = flagText(view.flags);
        after = [...view.paths]
          .flatMap((path) => ids.get(path) ?? [])
          .sort((a, b) => a - b)
          .map((folderId) => ({
            folderId,
            uid: live.find((spot) => spot.folderId === folderId)?.uid ?? 0,
            flags,
          }));
      }
      count(before, -1);
      count(after, 1);
      if (look(before) !== look(after)) {
        const names = different.get(account) ?? new Set();
        for (const { folderId } of [...before, ...after]) names.add(paths.get(folderId) ?? '');
        different.set(account, names);
      }
      if (!own || !wasChanged || JSON.stringify(before) !== JSON.stringify(after)) {
        clear.run(id);
        if (own) {
          for (const { folderId, uid, flags } of after) {
            show.run(folderId, id, Number(message.date), uid, flags);
          }
        }
      }
      markMessage.run(Number(own !== undefined), id);
      (own ? hide : unhide).run(id);
    }
  }

  const shift = database.prepare(`
    UPDATE folders SET total_shift = total_shift + ?, unread_shift = unread_shift + ? WHERE id = ?`);
  for (const [folderId, { total, unread }] of shifts) {
    if (total !== 0 || unread !== 0) shift.run(total, unread, folderId);
  }
  return different;
}

export const readStep = (row: Record<string, unknown>): Step => ({
  kind: row.kind as ChangeKind,
  flag: row.flag as string | null,
  path: String(row.path),
  target: row.target as string | null,
});

/**
 * Works out anew how far the server's counts are from what the user sees. Right only at the moment
 * when the folder's counts and its messages in the cache are from the same look at the server.
 */
export function recount(database: DatabaseSync, folderId: number): void {
  database
    .prepare(`
      UPDATE folders SET (total_shift, unread_shift) = (
        SELECT COALESCE(SUM(number), 0), COALESCE(SUM(number * is_unread), 0)
        FROM (
          SELECT 1 AS number, instr(flags, '\\Seen') = 0 AS is_unread
          FROM shown WHERE folder_id = ?1
          UNION ALL
          SELECT -1, instr(flags, '\\Seen') = 0
          FROM placements WHERE folder_id = ?1 AND is_hidden = 1
        )
      )
      WHERE id = ?1`)
    .run(folderId);
}
