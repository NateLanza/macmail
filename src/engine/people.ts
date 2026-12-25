import type { DatabaseSync } from 'node:sqlite';
import { isAddress } from '../shared/address.ts';
import type { Address } from '../shared/mail.ts';
import { transaction } from './cache/schema.ts';
import { withoutWaiting } from './database.ts';

const mostSuggested = 8;
/** So many messages are counted at a time, between other work. */
const atOnce = 300;
/** Someone with many messages counts as if the last one were newer: a few days for each. */
const daysForEach = 3;
const mostCounted = 40;
const day = 86_400_000;
const longestAddress = 320;

/** Senders that nobody answers, by the part before the @. */
const bulkSender =
  /^(?:.*[._+-])?(?:no[._-]?reply|do[._-]?not[._-]?reply|mailer-daemon|postmaster|bounces?|notifications?|newsletters?)(?:[._+-].*|\d*)?@/i;

interface Contact extends Address {
  account: string;
  isSent: boolean;
  at: number;
}

/** Somebody as all accounts together know them. */
interface Known extends Address {
  /** The address in small letters. */
  key: string;
  words: string;
  /** 0 when the user has never written to them. */
  sentAt: number;
  rank: number;
}

interface Options {
  /** `cache.db`. */
  database: DatabaseSync;
  /** Whom the user has taken out: the address in small letters, and since when. */
  forgotten(): ReadonlyMap<string, number>;
  /** The addresses that the user writes from. */
  own(): readonly string[];
}

/**
 * The people whom the user has written to or got mail from, for completing addresses. They are
 * read from the headers in the cache, a few messages at a time, and from what was sent.
 */
export class People {
  readonly #options: Options;
  #running: Promise<void> | undefined;
  #isStopped = false;
  /** By their addresses in small letters. */
  #known: Map<string, Known> | undefined;
  /** Those who are different in the database now. */
  readonly #changed = new Set<string>();

  constructor(options: Options) {
    this.#options = options;
  }

  /** To be called at the start and after messages were added. It returns at once. */
  wake(): void {
    if (!this.#isStopped) this.#running ??= this.#run();
  }

  /** Resolves when nothing uses the database any more. What is left waits for the next start. */
  async stop(): Promise<void> {
    this.#isStopped = true;
    await this.#running;
  }

  /** To be called when the mail of an account was deleted. */
  lookAgain(): void {
    this.#known = undefined;
  }

  /**
   * The likeliest people first: those whom the user has written to, then the others, and in each
   * group by the time of the last message and by how many there were.
   */
  suggest(typed: string): Address[] {
    const start = fold(typed.replace(/["<>]/g, ' ')).slice(0, 100);
    if (!start) return [];
    const own = new Set(this.#options.own().map((address) => address.toLowerCase()));
    const forgotten = this.#options.forgotten();
    const best: Known[] = [];
    for (const one of this.#refresh().values()) {
      const last = best[mostSuggested - 1];
      if ((last && last.rank >= one.rank) || !one.words.includes(` ${start}`)) continue;
      if (one.sentAt === 0 && own.has(one.key)) continue;
      // To write to somebody again brings them back.
      if (one.sentAt <= (forgotten.get(one.key) ?? -1)) continue;
      const at = best.findIndex(({ rank }) => rank < one.rank);
      best.splice(at < 0 ? best.length : at, 0, one);
      best.length = Math.min(best.length, mostSuggested);
    }
    return best.map(({ name, address }) => ({ name, address }));
  }

  /** All of them are in memory, because to read them for each letter takes too long. */
  #refresh(): ReadonlyMap<string, Known> {
    const find = (where: string, ...values: string[]) =>
      this.#options.database
        .prepare(`
          SELECT address, spelled, name, words, MAX(named_at), MAX(sent_at) AS sent_at,
            SUM(sent) AS sent, MAX(received_at) AS received_at, SUM(received) AS received
          FROM people ${where} GROUP BY address`)
        .all(...values)
        .map(toKnown);
    if (!this.#known) this.#known = new Map(find('').map((one) => [one.key, one]));
    else {
      for (const address of this.#changed) {
        for (const one of find('WHERE address = ?', address)) this.#known.set(address, one);
      }
    }
    this.#changed.clear();
    return this.#known;
  }

  /** What was sent counts at once, and also when the copy in Sent does not say who got it. */
  addSent(account: string, people: readonly (Address & { at: number })[]): void {
    if (people.length === 0) return;
    transaction(this.#options.database, () => {
      // The copy in Sent is the one that is counted.
      for (const one of people) this.#add({ ...one, account, isSent: true }, false);
    });
  }

  async #run(): Promise<void> {
    try {
      for (;;) {
        // Everything else that waits has its turn before each part.
        await new Promise((resolve) => setImmediate(resolve));
        if (this.#isStopped) return;
        if (this.#countSome()) continue;
        // So that the first letter does not have to wait for it.
        this.#refresh();
        return;
      }
    } catch {
      // The database could not be written, for example because the disk is full. The messages are
      // still in the list the next time.
    } finally {
      this.#running = undefined;
    }
  }

  /** Returns whether there was anything to count. */
  #countSome(): boolean {
    const { database } = this.#options;
    const rows = database
      .prepare(`
        SELECT message_id, uncounted.is_sent, counted, is_bulk, account, sender, recipients,
          cc, bcc, CASE uncounted.is_sent WHEN 1 THEN COALESCE(sent_at, date) ELSE date END AS at
        FROM uncounted JOIN messages ON messages.id = message_id
        ORDER BY message_id DESC LIMIT ?`)
      .all(atOnce);
    if (rows.length === 0) return false;
    const done = database.prepare('DELETE FROM uncounted WHERE message_id = ? AND is_sent = ?');
    const save = database.prepare('UPDATE messages SET counted = counted | ? WHERE id = ?');
    const count = () => {
      for (const row of rows) {
        const [id, isSent] = [Number(row.message_id), row.is_sent === 1];
        done.run(id, Number(isSent));
        const bit = isSent ? 2 : 1;
        // One message can be in many folders.
        if (Number(row.counted) & bit) continue;
        save.run(bit, id);
        const columns = isSent ? [row.recipients, row.cc, row.bcc] : [row.sender];
        for (const { name, address } of columns.flatMap(
          (list) => JSON.parse(String(list)) as Address[],
        )) {
          // A header can be of any length, and this pattern takes long for a very long one.
          const start = address.slice(0, longestAddress);
          if (!isSent && (row.is_bulk === 1 || bulkSender.test(start))) continue;
          this.#add(
            { account: String(row.account), name, address, isSent, at: Number(row.at) },
            true,
          );
        }
      }
    };
    // For a large mailbox there are hundreds of parts, and nothing else gets an answer during one.
    withoutWaiting(database, () => transaction(database, count));
    return true;
  }

  #add({ account, name, address, isSent, at }: Contact, isCounted: boolean): void {
    if (!isAddress(address) || address.length > longestAddress) return;
    const { database } = this.#options;
    const key = address.toLowerCase();
    this.#changed.add(key);
    const shown = name.trim().toLowerCase() === key ? '' : name.trim().slice(0, 200);
    const known = database
      .prepare('SELECT name, named_at FROM people WHERE account = ? AND address = ?')
      .get(account, key);
    const isNewer = !known || (shown !== '' && (!known.name || Number(known.named_at) <= at));
    if (isNewer) {
      database
        .prepare(`
          INSERT INTO people (account, address, spelled, name, words, named_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (account, address) DO UPDATE SET spelled = excluded.spelled,
            name = excluded.name, words = excluded.words, named_at = excluded.named_at`)
        .run(account, key, address, shown, wordsOf(shown, key), at);
    }
    const column = isSent ? 'sent' : 'received';
    database
      .prepare(`
        UPDATE people SET ${column} = ${isCounted ? `${column} + 1` : `MAX(${column}, 1)`},
          ${column}_at = MAX(COALESCE(${column}_at, 0), ?)
        WHERE account = ? AND address = ?`)
      .run(at, account, key);
  }
}

function toKnown(row: Record<string, unknown>): Known {
  const [sentAt, receivedAt] = [Number(row.sent_at ?? 0), Number(row.received_at ?? 0)];
  const isSent = Number(row.sent) > 0;
  const count = Math.min(Number(isSent ? row.sent : row.received), mostCounted);
  const at = (isSent ? sentAt : receivedAt) + count * daysForEach * day;
  return {
    key: String(row.address),
    address: String(row.spelled),
    name: String(row.name),
    words: String(row.words),
    sentAt: isSent ? Math.max(sentAt, 1) : 0,
    // No date is as large as that.
    rank: isSent ? at + Number.MAX_SAFE_INTEGER / 2 : at,
  };
}

/** One form for each letter, without its accents. */
const fold = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** With a space before each part, so that the beginning of one can be looked for. */
function wordsOf(name: string, address: string): string {
  const whole = [name, address].map(fold);
  const parts = whole.map((text) => text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim());
  return ` ${[...whole, ...parts].filter(Boolean).join('  ')}`;
}
