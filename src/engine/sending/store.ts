import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import type { DraftFields } from '../../shared/drafts.ts';
import type {
  AttemptRecipient,
  AttemptStage,
  OutboxAttempt,
  OutboxHistory,
  OutboxMessage,
  OutboxRecipient,
  OutboxState,
  OutgoingMessage,
} from '../../shared/outbox.ts';
import { transaction } from '../database.ts';
import type { BounceReport } from './bounceReport.ts';
import { addressKey, type FinishedMessage } from './compose.ts';
import { type DraftVersion, type Original, turnIntoDraft, turnIntoMessage } from './draftStore.ts';
import type { Outcome } from './smtp.ts';

/** How long to wait after the first failure, the second, and so on. The last one repeats. */
export const retryWaits = [10_000, 30_000, 60_000, 120_000, 300_000] as const;

export const retryWait = (failures: number): number =>
  retryWaits[Math.min(failures, retryWaits.length - 1)] ?? 0;

/** How long to try before the user is told. */
const lateAfter = 15 * 60_000;

/** A message that waits this long after its chosen time was missed. An awake Mac is quicker. */
const missedAfter = 2 * 60_000;

/** A missing copy means something only this long after it was known that the answer is missing. */
export const unclearFor = 5 * 60_000;

/** An attempt that has begun: whom it is for and what it sends. */
export interface Attempt {
  id: number;
  message: number;
  from: string;
  to: string[];
  source: Uint8Array;
}

/** A message whose copy in Sent has to be looked for. */
export interface Unsettled {
  id: number;
  headerId: string;
  mark: string;
  /** When the first attempt began that could have made a copy. */
  since: number;
  /** Since when it has been in question. */
  askedSince: number;
}

/** What a look in Sent found. */
export interface Look {
  startedAt: number;
  /** The Message-ID of each copy. Undefined when the account has no folder for them. */
  copies: string[] | undefined;
  /** False when the server could not show all of the messages that may be a copy. */
  isComplete: boolean;
}

type Row = Record<string, SQLOutputValue>;

const isWaiting: readonly OutboxState[] = ['waiting', 'retrying'];

/** In the hands of the user or of time, and with nothing on its way that could still arrive. */
const isAtRest: readonly OutboxState[] = ['waiting', 'retrying', 'needs-attention'];

/**
 * The messages to send, in `outbox.db`. Each change of a state is one write that names the states
 * it starts from, so of two that exclude each other only the first one happens. Methods that can
 * come too late say whether they did what was asked, or give the ids of what they changed.
 */
export class OutboxStore {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  /** The message is on the disk when this returns, or nothing of it is. */
  add(message: OutgoingMessage, finished: FinishedMessage, now: number, goAt: number): number {
    return transaction(this.#database, () => this.#insert(message, finished, now, goAt, false));
  }

  /**
   * The same for a draft, which is gone when the message is there. Undefined when the draft is not
   * the one any more that the message was made of.
   */
  addDraft(
    draft: DraftVersion,
    finished: FinishedMessage,
    now: number,
    goAt: number,
    isPlanned: boolean,
  ): number | undefined {
    let id: number | undefined;
    transaction(this.#database, () => {
      const { fields, files } = draft;
      const added = this.#insert({ ...fields, files }, finished, now, goAt, isPlanned);
      const turned = turnIntoMessage(this.#database, draft, added);
      if (turned) {
        this.#run('UPDATE messages SET original = ? WHERE id = ?', turned.original, added);
        id = added;
      } else {
        this.#run('DELETE FROM messages WHERE id = ?', added);
      }
    });
    return id;
  }

  read(id: number): OutboxMessage | undefined {
    const row = this.#get('SELECT * FROM messages WHERE id = ?', id);
    return row && this.#toMessage(row);
  }

  /** All that no server has taken for everybody yet, oldest first. */
  list(states: readonly OutboxState[]): OutboxMessage[] {
    const rows = this.#all(`SELECT * FROM messages WHERE state IN (${quote(states)}) ORDER BY id`);
    return rows.map((row) => this.#toMessage(row));
  }

  /** What was sent since then, also to a part of the recipients only, and all that is unseen. */
  sentSince(time: number): OutboxMessage[] {
    const rows = this.#all(
      `SELECT * FROM messages
      WHERE state IN ('accepted', 'confirmed', 'given-up')
        AND (accepted_at >= ? OR is_bounce_seen = 0) ORDER BY id`,
      time,
    );
    return rows.map((row) => this.#toMessage(row));
  }

  history(id: number): OutboxHistory | undefined {
    const message = this.read(id);
    if (!message) return undefined;
    const attempts = this.#all('SELECT * FROM attempts WHERE message_id = ? ORDER BY id', id);
    return { message, attempts: attempts.map(toAttempt) };
  }

  /**
   * Marks those whom a report says that a message of ours did not reach. Returns the message's id
   * when that was not known yet.
   */
  bounce({ messageIds, marks, failed }: BounceReport, now: number): number | undefined {
    return transaction(this.#database, () => {
      const id =
        messageIds.map((one) => this.find(one)).find((one) => one !== undefined) ??
        marks
          .map((mark) => this.#get('SELECT id FROM messages WHERE mark = ?', mark))
          .map((row) => row && Number(row.id))
          .find((one) => one !== undefined);
      if (id === undefined) return undefined;
      let isNew = false;
      if (failed === null) {
        isNew =
          this.#run(
            'UPDATE messages SET bounced_at = ? WHERE id = ? AND bounced_at IS NULL',
            now,
            id,
          ).changes === 1;
      } else {
        const known = new Map(
          this.#recipients(id).map(({ address }) => [addressKey(address), address]),
        );
        for (const { addresses, words, status } of failed) {
          const address = addresses.map((one) => known.get(addressKey(one))).find(Boolean);
          if (address === undefined) continue;
          const { changes } = this.#run(
            `UPDATE recipients SET bounced_at = ?, bounce_words = ?, bounce_status = ?
            WHERE message_id = ? AND address = ? AND bounced_at IS NULL`,
            now,
            words,
            status,
            id,
            address,
          );
          if (changes === 1) isNew = true;
        }
      }
      if (!isNew) return undefined;
      this.#run('UPDATE messages SET is_bounce_told = 0, is_bounce_seen = 0 WHERE id = ?', id);
      return id;
    });
  }

  /** The user has looked at what came back. */
  look(id: number): boolean {
    const { changes } = this.#run(
      'UPDATE messages SET is_bounce_seen = 1 WHERE id = ? AND is_bounce_seen = 0',
      id,
    );
    return changes === 1;
  }

  /** Those of which the user was not told that they came back. Each is given once. */
  takeBounced(account: string): number[] {
    return this.#ids(
      `UPDATE messages SET is_bounce_told = 1 WHERE account = ? AND is_bounce_told = 0
      RETURNING id`,
      account,
    );
  }

  /** Also by the Message-ID that a server gave the copy in Sent. */
  find(messageId: string): number | undefined {
    const row = this.#get(
      'SELECT id FROM messages WHERE header_id = ?1 OR copy_header_id = ?1 LIMIT 1',
      messageId,
    );
    return row && Number(row.id);
  }

  /** The messages with these Message-IDs, by the ID asked for. */
  sentAs(messageIds: readonly string[]): Map<string, OutboxMessage> {
    const rows = this.#all(
      `SELECT value AS asked, messages.* FROM json_each(?1)
      JOIN messages ON header_id = value OR copy_header_id = value`,
      JSON.stringify(messageIds),
    );
    return new Map(rows.map((row) => [String(row.asked), this.#toMessage(row)]));
  }

  /** The oldest message that may go now. */
  nextDue(account: string, now: number): number | undefined {
    const row = this.#get(
      `SELECT id FROM messages
      WHERE account = ? AND state IN (${quote(isWaiting)}) AND next_at <= ? ORDER BY id LIMIT 1`,
      account,
      now,
    );
    return row && Number(row.id);
  }

  /** The next time after now at which a message may go or is late. */
  nextTime(account: string, now: number): number | undefined {
    const row = this.#get(
      `SELECT min(time) AS time FROM (
        SELECT next_at AS time FROM messages
        WHERE account = ?1 AND state IN (${quote(isWaiting)})
        UNION ALL
        SELECT trying_since + ?2 FROM messages
        WHERE account = ?1 AND state = 'retrying' AND is_late_told = 0
      ) WHERE time > ?3`,
      account,
      lateAfter,
      now,
    );
    return typeof row?.time === 'number' ? row.time : undefined;
  }

  /** Undefined when the message may not go any more, because the user was quicker. */
  begin(id: number, now: number): Attempt | undefined {
    return transaction(this.#database, () => {
      const row = this.#get(
        `UPDATE messages SET state = 'sending', next_at = NULL,
          dated_at = coalesce(dated_at, ?1), trying_since = coalesce(trying_since, ?1)
        WHERE id = ?2 AND state IN (${quote(isWaiting)}) AND next_at <= ?1
        RETURNING sender_address`,
        now,
        id,
      );
      if (!row) return undefined;
      const to = this.#recipients(id)
        .filter(({ state }) => state === 'open')
        .map(({ address }) => address);
      const recipients = to.map((address) => ({ address, answer: null, words: null }));
      const attempt = this.#run(
        `INSERT INTO attempts (message_id, started_at, reached, recipients)
        VALUES (?, ?, 'connecting', ?)`,
        id,
        now,
        JSON.stringify(recipients),
      );
      return {
        id: Number(attempt.lastInsertRowid),
        message: id,
        from: String(row.sender_address),
        to,
        source: this.source(id).source,
      };
    });
  }

  /** The finished message, with the time of its first attempt in its Date header. */
  source(id: number): { source: Uint8Array; date: number } {
    const row = this.#get(
      `SELECT source, dated_at FROM contents JOIN messages ON messages.id = message_id
      WHERE message_id = ?`,
      id,
    );
    if (!row) throw new Error('The message is not in the outbox any more');
    const date = Number(row.dated_at);
    const header = `Date: ${new Date(date).toUTCString().replace('GMT', '+0000')}\r\n`;
    return { source: Buffer.concat([Buffer.from(header), row.source as Uint8Array]), date };
  }

  reach(attempt: Attempt, stage: AttemptStage): void {
    this.#run('UPDATE attempts SET reached = ? WHERE id = ?', stage, attempt.id);
  }

  /**
   * The point of no return: once this has returned, the server may have the message. If it throws,
   * the end of the message must not be sent.
   */
  handOver(attempt: Attempt, recipients: readonly AttemptRecipient[]): void {
    const { changes } = this.#run(
      `UPDATE attempts SET reached = 'handed-over', recipients = ?
      WHERE id = ? AND (SELECT state FROM messages WHERE id = message_id) = 'sending'`,
      JSON.stringify(recipients),
      attempt.id,
    );
    if (changes !== 1) throw new Error('The message is not being sent');
  }

  /** The end of an attempt. `until` is for a failure that is not the message's own. */
  finish(attempt: Attempt, outcome: Outcome, now: number, until?: number): void {
    const { message: id } = attempt;
    const { reached, result, recipients, words } = outcome;
    transaction(this.#database, () => {
      this.#run(
        `UPDATE attempts SET ended_at = ?, reached = ?, result = ?, recipients = ?, words = ?
        WHERE id = ?`,
        now,
        reached,
        attemptResult(result),
        JSON.stringify(recipients),
        words,
        attempt.id,
      );
      for (const { address, answer, words: said } of recipients) {
        if (answer === 'taken' || answer === null) continue;
        this.#run(
          'UPDATE recipients SET state = ?, words = ? WHERE message_id = ? AND address = ?',
          answer === 'refused' ? 'refused' : 'open',
          said,
          id,
          address,
        );
      }
      if (result === 'accepted') {
        this.#accept(id, ['sending'], recipients, now, until);
      } else if (result === 'unclear') {
        this.#change(id, ['sending'], 'unclear', { unclear_since: now, reason: words });
      } else if (result === 'later' || result === 'no-server') {
        this.#retry(id, ['sending'], words, now, until);
      } else {
        this.#change(id, ['sending'], 'needs-attention', {
          reason: words,
          is_sign_in_refused: result === 'no-sign-in' ? 1 : 0,
        });
      }
    });
  }

  /** Nothing can be sent for the account until then. Returns those that would have gone by now. */
  hold(account: string, until: number, reason: string, now: number): number[] {
    return this.#ids(
      `UPDATE messages SET state = 'retrying', next_at = ?, reason = ?,
        trying_since = coalesce(trying_since, ?)
      WHERE account = ? AND state IN (${quote(isWaiting)}) AND next_at <= ? RETURNING id`,
      until,
      reason,
      now,
      account,
      now,
    );
  }

  /** The same for a sign-in that was refused: nobody knows until when. */
  holdForSignIn(account: string, reason: string, now: number): number[] {
    return this.#ids(
      `UPDATE messages SET state = 'needs-attention', next_at = NULL, reason = ?,
        is_sign_in_refused = 1
      WHERE account = ? AND state IN (${quote(isWaiting)}) AND next_at <= ? RETURNING id`,
      reason,
      account,
      now,
    );
  }

  signInAgain(account: string, now: number): number[] {
    return this.#ids(
      `UPDATE messages SET state = 'retrying', next_at = ?1, trying_since = ?1, is_late_told = 0,
        failures = 0, is_sign_in_refused = 0, is_told = 0
      WHERE account = ?2 AND state = 'needs-attention' AND is_sign_in_refused = 1 RETURNING id`,
      now,
      account,
    );
  }

  /** Ends the waiting of all that failed for a reason that can pass. */
  retryAll(account: string, now: number): number[] {
    return this.#ids(
      `UPDATE messages SET next_at = ?1
      WHERE account = ?2 AND state = 'retrying' AND next_at > ?1 RETURNING id`,
      now,
      account,
    );
  }

  /** Those that have been tried for too long, each only once. */
  takeLate(account: string, now: number): number[] {
    return this.#ids(
      `UPDATE messages SET is_late_told = 1
      WHERE account = ? AND state = 'retrying' AND is_late_told = 0 AND trying_since <= ?
      RETURNING id`,
      account,
      now - lateAfter,
    );
  }

  /** Those that need the user and have not said so. Each is given once. */
  takeUntold(account: string): number[] {
    return this.#ids(
      `UPDATE messages SET is_told = 1
      WHERE account = ? AND is_told = 0
        AND (state = 'needs-attention' OR (state = 'unclear' AND needs_answer = 1)) RETURNING id`,
      account,
    );
  }

  /**
   * What was being sent when the app stopped, or when this account did, without a word about how it
   * ended. Nothing may be on its way then: a message that is would be sent a second time. Returns
   * the ids of those messages.
   */
  recover(now: number, account: string | null = null): number[] {
    return transaction(this.#database, () => {
      const words =
        account === null
          ? 'MacMail stopped before it was done.'
          : 'What came of it could not be saved on this Mac.';
      const broken = this.#all(
        `SELECT attempts.id, message_id, reached FROM attempts
        JOIN messages ON messages.id = message_id
        WHERE state = 'sending' AND ended_at IS NULL AND (?1 IS NULL OR account = ?1)`,
        account,
      );
      for (const row of broken) {
        const isHandedOver = row.reached === 'handed-over';
        this.#run(
          'UPDATE attempts SET ended_at = ?, result = ?, words = ? WHERE id = ?',
          now,
          isHandedOver ? 'unclear' : 'failed',
          words,
          Number(row.id),
        );
        const id = Number(row.message_id);
        if (isHandedOver) {
          this.#change(id, ['sending'], 'unclear', { unclear_since: now, reason: words });
        } else {
          // Not at once, in case it is this message that makes the app stop.
          this.#retry(id, ['sending'], words, now, undefined);
        }
      }
      return broken.map((row) => Number(row.message_id));
    });
  }

  /**
   * Takes a message out of the outbox and makes a draft of what was handed in, for those who do not
   * have it yet. Returns the draft's id, or undefined when it is too late for that.
   */
  takeBack(id: number, now: number): number | undefined {
    return transaction(this.#database, () => {
      if (!this.#change(id, isAtRest, 'given-up', { next_at: null })) return undefined;
      const row = this.#get(
        `SELECT draft, original FROM contents JOIN messages ON messages.id = message_id
        WHERE message_id = ?`,
        id,
      );
      if (!row) throw new Error('The contents of the message are missing');
      const fields = JSON.parse(String(row.draft)) as DraftFields;
      const original = JSON.parse(String(row.original)) as Original | null;
      const done = new Set(
        this.#recipients(id)
          .filter(({ state }) => state === 'accepted')
          .map(({ address }) => addressKey(address)),
      );
      const isLeft = ({ address }: { address: string }) => !done.has(addressKey(address));
      const [to, cc, bcc] = [fields.to, fields.cc, fields.bcc].map((list) => list.filter(isLeft));
      const left = { ...fields, to, cc, bcc } as DraftFields;
      const draft = turnIntoDraft(this.#database, id, left, original, now);
      const isTried = this.#get('SELECT 1 FROM attempts WHERE message_id = ?', id);
      // Without an attempt there is no history to keep.
      if (!isTried) this.#run('DELETE FROM messages WHERE id = ?', id);
      this.#deleteContents(id);
      return draft;
    });
  }

  giveUp(id: number): boolean {
    return transaction(this.#database, () => {
      const isDone = this.#change(id, [...isAtRest, 'unclear'], 'given-up', { next_at: null });
      if (isDone) this.#deleteContents(id);
      return isDone;
    });
  }

  /**
   * Gives a message that waits another time. It is one write, and only while nothing was tried, so
   * the message is neither sent twice nor without a time.
   */
  sendLater(id: number, goAt: number): boolean {
    return this.#change(id, ['waiting'], 'waiting', {
      next_at: goAt,
      planned_at: goAt,
      is_missed: 0,
    });
  }

  /** Marks what should have gone while the app was closed or the Mac slept, of all accounts. */
  markMissed(now: number): void {
    this.#run(
      `UPDATE messages SET is_missed = 1
      WHERE state = 'waiting' AND is_missed = 0 AND planned_at <= ?`,
      now - missedAfter,
    );
  }

  /**
   * Those of them that have gone. Each is given once, and none while others are about to go, so
   * that the user hears of all of them together.
   */
  takeMissed(): number[] {
    return this.#ids(
      `UPDATE messages SET is_missed = 0
      WHERE is_missed = 1 AND accepted_at IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM messages WHERE is_missed = 1 AND state IN ('waiting', 'sending'))
      RETURNING id`,
    );
  }

  /** Those who were refused are tried again too. */
  sendNow(id: number, now: number): boolean {
    return transaction(this.#database, () => {
      const isDone =
        this.#change(id, ['waiting'], 'waiting', {
          next_at: now,
          planned_at: null,
          is_missed: 0,
        }) ||
        this.#change(id, ['retrying'], 'retrying', { next_at: now }) ||
        this.#change(id, ['needs-attention'], 'retrying', {
          next_at: now,
          trying_since: now,
          is_late_told: 0,
          failures: 0,
          is_sign_in_refused: 0,
        });
      if (isDone) {
        this.#run(
          "UPDATE recipients SET state = 'open' WHERE message_id = ? AND state = 'refused'",
          id,
        );
      }
      return isDone;
    });
  }

  /**
   * The user's answer for an unclear message: it goes once more. Whether it has arrived is as open
   * as before.
   */
  sendAgain(id: number, now: number): boolean {
    return this.#change(id, ['unclear'], 'retrying', {
      next_at: now,
      trying_since: now,
      is_late_told: 0,
      failures: 0,
      needs_answer: 0,
    });
  }

  /** The user's other answer. */
  markAsSent(id: number, now: number): boolean {
    return transaction(this.#database, () => this.#settleUnclear(id, now));
  }

  unsettled(account: string): Unsettled[] {
    const rows = this.#all(
      `SELECT id, header_id, mark,
        CASE state WHEN 'unclear' THEN unclear_since ELSE accepted_at END AS asked_since,
        (SELECT min(started_at) FROM attempts
          WHERE message_id = messages.id AND result IN ('accepted', 'unclear')) AS since
      FROM messages
      WHERE account = ? AND (copy = 'wanted' OR (state = 'unclear' AND needs_answer = 0))
      ORDER BY id`,
      account,
    );
    return rows.map((row) => ({
      id: Number(row.id),
      headerId: String(row.header_id),
      mark: String(row.mark),
      since: Number(row.since),
      askedSince: Number(row.asked_since),
    }));
  }

  /** Draws from a look in Sent what can be known. Returns whether anything changed. */
  settle(id: number, look: Look, now: number): boolean {
    return transaction(this.#database, () => {
      const row = this.#get('SELECT * FROM messages WHERE id = ?', id);
      if (!row) return false;
      const { copies, startedAt } = look;
      const own = Number(row.is_own_copy);
      if (copies && copies.length > own) {
        this.#run('UPDATE accounts SET files_copies = 1 WHERE id = ?', String(row.account));
      }
      let isChanged = false;
      if (row.state === 'unclear') {
        // Copies that say nothing about the last attempt: ours, and those of attempts for others.
        const others = own + this.#copiesForOthers(id);
        if (copies && copies.length > others) {
          isChanged = this.#settleUnclear(id, now);
        } else if (!copies || startedAt >= Number(row.unclear_since) + unclearFor) {
          const account = this.#get('SELECT * FROM accounts WHERE id = ?', String(row.account));
          const isMissing = copies?.length === 0 && look.isComplete && others === 0;
          isChanged =
            isMissing && account?.files_copies === 1
              ? this.#ruleOut(id) && this.sendAgain(id, now)
              : this.#change(id, ['unclear'], 'unclear', { needs_answer: 1 });
        }
      }
      if (!copies) return this.#settleCopy(id, 'none', now) || isChanged;
      const [found] = copies;
      if (found === undefined) return isChanged;
      this.#run('UPDATE messages SET copy_header_id = ? WHERE id = ?', found, id);
      return this.#settleCopy(id, 'there', now) || isChanged;
    });
  }

  /**
   * To be called just before the app files a copy itself. False when none is needed any more. The
   * account then counts as one that files none, until a copy of its server is seen again: a missing
   * copy must not make the app send a message twice.
   */
  claimCopy(id: number, now: number, after: number): boolean {
    return transaction(this.#database, () => {
      const row = this.#get(
        `UPDATE messages SET is_own_copy = 1
        WHERE id = ? AND copy = 'wanted' AND accepted_at <= ? RETURNING account`,
        id,
        now - after,
      );
      if (row) this.#run('UPDATE accounts SET files_copies = 0 WHERE id = ?', String(row.account));
      return row !== undefined;
    });
  }

  /** What came of filing the copy. After a refusal the message stays `accepted`. */
  ownCopyDone(id: number, isFiled: boolean, now: number): void {
    transaction(this.#database, () => {
      if (!isFiled) this.#run('UPDATE messages SET is_own_copy = 0 WHERE id = ?', id);
      this.#settleCopy(id, isFiled ? 'there' : 'none', now);
    });
  }

  close(): void {
    this.#database.close();
  }

  /** To be called in a transaction. */
  #insert(
    message: OutgoingMessage,
    finished: FinishedMessage,
    now: number,
    goAt: number,
    isPlanned: boolean,
  ): number {
    const { files, ...draft } = message;
    const id = Number(
      this.#run(
        `INSERT INTO messages
          (account, header_id, mark, sender_name, sender_address, subject, saved_at, state, next_at,
            planned_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`,
        message.account,
        finished.messageId,
        finished.mark,
        message.from.name,
        finished.from,
        finished.subject,
        now,
        goAt,
        isPlanned ? goAt : null,
      ).lastInsertRowid,
    );
    this.#run('INSERT INTO accounts (id) VALUES (?) ON CONFLICT DO NOTHING', message.account);
    this.#run(
      'INSERT INTO contents (message_id, source, draft) VALUES (?, ?, ?)',
      id,
      finished.source,
      JSON.stringify(draft),
    );
    for (const [position, { name, type, contentId, content }] of files.entries()) {
      this.#run(
        'INSERT INTO files (message_id, position, name, type, content_id, content) VALUES (?, ?, ?, ?, ?, ?)',
        id,
        position,
        name,
        type,
        contentId,
        content,
      );
    }
    for (const [position, { name, address, kind }] of finished.recipients.entries()) {
      this.#run(
        'INSERT INTO recipients (message_id, position, name, address, kind) VALUES (?, ?, ?, ?, ?)',
        id,
        position,
        name,
        address,
        kind,
      );
    }
    return id;
  }

  /** The server has it, for those it took at the last attempt that is unclear. */
  #settleUnclear(id: number, now: number): boolean {
    const row = this.#get(
      `SELECT id, recipients FROM attempts
      WHERE message_id = ? AND result = 'unclear' ORDER BY id DESC LIMIT 1`,
      id,
    );
    if (!row) return false;
    const recipients = JSON.parse(String(row.recipients)) as AttemptRecipient[];
    if (!this.#accept(id, ['unclear'], recipients, now, now)) return false;
    return (
      this.#run("UPDATE attempts SET result = 'accepted' WHERE id = ?", Number(row.id)).changes ===
      1
    );
  }

  /** After a yes. The rest of the recipients decides what comes next. */
  #accept(
    id: number,
    from: readonly OutboxState[],
    recipients: readonly AttemptRecipient[],
    now: number,
    until: number | undefined,
  ): boolean {
    const isDone = this.#change(id, from, 'accepted', { needs_answer: 0, reason: null });
    if (!isDone) return false;
    this.#run(
      `INSERT INTO errands (account, task, message)
      SELECT original ->> 'account', original ->> 'flag', original -> 'message' FROM messages
      WHERE id = ? AND original IS NOT NULL AND accepted_at IS NULL`,
      id,
    );
    this.#run(
      `UPDATE messages SET accepted_at = coalesce(accepted_at, ?), copy = coalesce(copy, 'wanted')
      WHERE id = ?`,
      now,
      id,
    );
    for (const { address, answer } of recipients) {
      if (answer !== 'taken') continue;
      this.#run(
        "UPDATE recipients SET state = 'accepted', words = NULL WHERE message_id = ? AND address = ?",
        id,
        address,
      );
    }
    const all = this.#recipients(id);
    const open = all.find(({ state }) => state === 'open');
    const refused = all.find(({ state }) => state === 'refused');
    if (open) this.#retry(id, ['accepted'], open.words, now, until);
    else if (refused) {
      this.#change(id, ['accepted'], 'needs-attention', { reason: refused.words });
    } else this.#confirm(id, now);
    return true;
  }

  #retry(
    id: number,
    from: readonly OutboxState[],
    reason: string | null,
    now: number,
    until: number | undefined,
  ): void {
    const failures = Number(this.#get('SELECT failures FROM messages WHERE id = ?', id)?.failures);
    this.#change(id, from, 'retrying', {
      reason,
      next_at: until ?? now + retryWait(failures),
      failures: until === undefined ? failures + 1 : failures,
    });
  }

  #settleCopy(id: number, copy: 'there' | 'none', now: number): boolean {
    const { changes } = this.#run(
      "UPDATE messages SET copy = ? WHERE id = ? AND copy = 'wanted'",
      copy,
      id,
    );
    this.#confirm(id, now);
    this.#deleteContents(id);
    return changes === 1;
  }

  /** Does nothing while the copy in Sent is missing. */
  #confirm(id: number, now: number): void {
    this.#run(
      `UPDATE messages SET state = 'confirmed', confirmed_at = ?
      WHERE id = ? AND state = 'accepted' AND copy = 'there'`,
      now,
      id,
    );
    this.#deleteContents(id);
  }

  /** Does nothing while they are still needed, for the user or for a copy in Sent. */
  #deleteContents(id: number): void {
    this.#run(
      `DELETE FROM contents WHERE message_id = ?1 AND EXISTS (
        SELECT 1 FROM messages WHERE id = ?1
          AND state IN ('confirmed', 'given-up') AND copy IS NOT 'wanted')`,
      id,
    );
  }

  /**
   * How many earlier attempts can have made a copy without having been for all of those whom the
   * last one was for.
   */
  #copiesForOthers(id: number): number {
    const attempts = this.#all(
      `SELECT recipients FROM attempts
      WHERE message_id = ? AND result IN ('accepted', 'unclear') ORDER BY id`,
      id,
    ).map((row) => {
      const recipients = JSON.parse(String(row.recipients)) as AttemptRecipient[];
      return new Set(recipients.filter((r) => r.answer === 'taken').map((r) => r.address));
    });
    const last = [...(attempts.pop() ?? [])];
    return attempts.filter((taken) => !last.every((address) => taken.has(address))).length;
  }

  /** A look in Sent has shown that no attempt whose answer is missing has arrived. */
  #ruleOut(id: number): boolean {
    this.#run(
      "UPDATE attempts SET is_ruled_out = 1 WHERE message_id = ? AND result = 'unclear'",
      id,
    );
    return true;
  }

  #toMessage(row: Row): OutboxMessage {
    const id = Number(row.id);
    const recipients = this.#recipients(id);
    const message = toMessage(row, recipients);
    return this.#mayHaveArrived(id, recipients) ? { ...message, mayHaveArrived: true } : message;
  }

  /** Whether an attempt whose answer is missing can have reached somebody who counts as without it. */
  #mayHaveArrived(id: number, recipients: readonly OutboxRecipient[]): boolean {
    const without = recipients.filter(({ state }) => state !== 'accepted');
    if (without.length === 0) return false;
    const attempts = this.#all(
      `SELECT recipients FROM attempts
      WHERE message_id = ? AND result = 'unclear' AND is_ruled_out = 0`,
      id,
    );
    const taken = attempts
      .flatMap((row) => JSON.parse(String(row.recipients)) as AttemptRecipient[])
      .filter(({ answer }) => answer === 'taken');
    return without.some(({ address }) => taken.some((one) => one.address === address));
  }

  #recipients(id: number): OutboxRecipient[] {
    return this.#all('SELECT * FROM recipients WHERE message_id = ? ORDER BY position', id).map(
      (row) => ({
        name: String(row.name),
        address: String(row.address),
        kind: row.kind as OutboxRecipient['kind'],
        state: row.state as OutboxRecipient['state'],
        words: toText(row.words),
        bounce:
          row.bounced_at === null
            ? null
            : {
                at: Number(row.bounced_at),
                words: toText(row.bounce_words),
                status: toText(row.bounce_status),
              },
      }),
    );
  }

  /** The names of the columns are ours and never come from outside. */
  #change(
    id: number,
    from: readonly OutboxState[],
    to: OutboxState,
    values: Record<string, SQLInputValue>,
  ): boolean {
    const columns = Object.keys(values).map((name) => `, ${name} = ?`);
    const { changes } = this.#run(
      `UPDATE messages SET state = ?, is_told = 0${columns.join('')} WHERE id = ? AND state IN (${quote(from)})`,
      to,
      ...Object.values(values),
      id,
    );
    return changes === 1;
  }

  #ids(sql: string, ...values: SQLInputValue[]): number[] {
    return this.#all(sql, ...values).map(({ id }) => Number(id));
  }

  #run(sql: string, ...values: SQLInputValue[]) {
    return this.#database.prepare(sql).run(...values);
  }

  #get(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.#database.prepare(sql).get(...values);
  }

  #all(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.#database.prepare(sql).all(...values);
  }
}

function attemptResult(result: Outcome['result']): string {
  if (result === 'later' || result === 'no-server') return 'failed';
  return result === 'no-sign-in' ? 'refused' : result;
}

const quote = (states: readonly OutboxState[]) => states.map((state) => `'${state}'`).join(', ');

const toText = (value: SQLOutputValue | undefined) => (value == null ? null : String(value));

const toNumber = (value: SQLOutputValue | undefined) => (value == null ? null : Number(value));

const toMessage = (row: Row, recipients: OutboxRecipient[]): OutboxMessage => ({
  id: Number(row.id),
  account: String(row.account),
  messageId: String(row.header_id),
  from: { name: String(row.sender_name), address: String(row.sender_address) },
  subject: String(row.subject),
  recipients,
  state: row.state as OutboxState,
  savedAt: Number(row.saved_at),
  nextAt: toNumber(row.next_at),
  ...(row.planned_at !== null && { plannedAt: Number(row.planned_at) }),
  reason: toText(row.reason),
  isSignInRefused: row.is_sign_in_refused === 1,
  needsAnswer: row.needs_answer === 1,
  acceptedAt: toNumber(row.accepted_at),
  confirmedAt: toNumber(row.confirmed_at),
  bouncedAt: toNumber(row.bounced_at),
  hasNewBounce: row.is_bounce_seen === 0,
});

const toAttempt = (row: Row): OutboxAttempt => ({
  startedAt: Number(row.started_at),
  endedAt: toNumber(row.ended_at),
  reached: row.reached as AttemptStage,
  result: row.result as OutboxAttempt['result'],
  recipients: JSON.parse(String(row.recipients)) as AttemptRecipient[],
  words: toText(row.words),
});
