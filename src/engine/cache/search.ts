import type { DatabaseSync } from 'node:sqlite';
import type { FoundMessage, SearchQuery, SearchResults } from '../../shared/mail.ts';
import { readPlaces, readSummary } from './views.ts';

/**
 * What one search may ask for, so that a pasted page cannot hold up the engine. Words beyond it
 * are left out. A word that is cut in two still matches, because it only has to be a beginning.
 */
const longest = { characters: 1000, words: 32 } as const;

const columns = { from: 'sender', to: 'recipients', subject: 'subject' } as const;

/** The same for what is indexed and what is typed: one form for each letter, no soft hyphens. */
export const normalize = (text: string) => text.normalize('NFC').replaceAll('\u00ad', '');

/** One word, or words that stand together, and the part of the message that they have to be in. */
export interface SearchTerm {
  field: 'from' | 'to' | 'subject' | null;
  text: string;
}

/** What was typed, as the words that all have to be there. */
export function searchTerms(text: string): SearchTerm[] {
  const typed = normalize(text.slice(0, longest.characters)).replaceAll('\0', ' ');
  const terms = new Map<string, SearchTerm>();
  for (const match of typed.matchAll(/(?:(from|to|subject):\s*)?(?:"([^"]*)"?|([^\s"]+))/gi)) {
    const [, field, quoted, plain = ''] = match;
    const word = quoted ?? plain;
    // The name of a part with nothing after it yet.
    if (field === undefined && /^(from|to|subject):$/i.test(plain)) continue;
    if (!/[\p{L}\p{N}]/u.test(word)) continue;
    const term: SearchTerm = {
      field: (field?.toLowerCase() ?? null) as SearchTerm['field'],
      text: word,
    };
    terms.set(`${term.field} ${word}`, term);
  }
  return [...terms.values()].slice(0, longest.words);
}

/**
 * What was typed, in the language of FTS5. Each word or quoted text becomes one FTS5 string, which
 * FTS5 splits the way it split the messages. A string can hold anything but a quote, which ends
 * it, and a NUL, which ends the whole expression. Undefined when there is no word in the text.
 */
export function toMatch(text: string): string | undefined {
  const words = searchTerms(text).map(
    ({ field, text }) => `${field === null ? '' : `${columns[field]} : `}"${text}" *`,
  );
  return words.length > 0 ? words.join(' ') : undefined;
}

/** Looks in what the user sees: the server's messages with the waiting changes laid over them. */
export function search(database: DatabaseSync, query: SearchQuery): SearchResults {
  const { text, account = null, folder = null, offset, limit } = query;
  const match = toMatch(text);
  if (match === undefined) return { total: 0, messages: [] };
  // The matches come first in the joins: SQLite cannot know how many there will be. The order is
  // that of a page.
  const rows = database
    .prepare(`
      WITH matching AS MATERIALIZED (SELECT rowid AS id FROM search WHERE search MATCH ?1),
      wanted AS MATERIALIZED (
        SELECT id FROM folders
        WHERE (?2 IS NULL OR account = ?2)
          AND iif(?3 IS NULL, role IS NULL OR role NOT IN ('trash', 'junk'), path = ?3)
      ),
      found AS MATERIALIZED (
        SELECT message_id, date, MAX(uid) AS uid FROM (
          SELECT message_id, date, uid
          FROM matching CROSS JOIN placements ON message_id = matching.id AND is_hidden = 0
          WHERE folder_id IN wanted
          UNION ALL
          SELECT message_id, date, uid
          FROM shown WHERE message_id IN matching AND folder_id IN wanted
        )
        GROUP BY message_id
      )
      SELECT total, page.message_id
      FROM (SELECT COUNT(*) AS total FROM found) LEFT JOIN (
        SELECT * FROM found ORDER BY date DESC, uid DESC, message_id LIMIT ?4 OFFSET ?5
      ) AS page
      ORDER BY date DESC, uid DESC, message_id`)
    .all(match, account, folder, limit, offset);

  const find = database.prepare('SELECT * FROM messages WHERE id = ?');
  const messages = rows.flatMap(({ message_id: id }): FoundMessage[] => {
    const row = id === null ? undefined : find.get(Number(id));
    if (!row) return [];
    const places = readPlaces(database, Number(id));
    const place = places.find(({ path }) => path === folder) ?? places[0];
    return [
      {
        ...readSummary({ ...row, flags: place?.flags }),
        account: String(row.account),
        folders: places.map(({ path }) => path),
      },
    ];
  });
  return { total: Number(rows[0]?.total), messages };
}
