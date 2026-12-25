import type { AppendResponseObject, ImapFlow } from 'imapflow';
import {
  ask,
  assertConnected,
  isBusy,
  isConnected,
  isMailboxFull,
  isRefusal,
  ServerFaultError,
} from './connection.ts';
import { listUids, toRange } from './uids.ts';

/** What tells a sent message, even where the server has replaced its Message-ID. */
export interface SentMark {
  headerId: string;
  mark: string;
}

export interface FoundCopies {
  /** The Message-ID that each copy has, for each message asked for. */
  copies: string[][];
  /** False when there are messages that the server did not show. */
  isComplete: boolean;
}

const batchSize = 100;

/** One message of a folder, with those of its headers that were asked for, in small letters. */
export interface SeenHeaders {
  uid: number;
  flags: ReadonlySet<string>;
  /** X-GM-MSGID, where the server has it. */
  gmailId: string | null;
  headers: ReadonlyMap<string, string>;
}

export interface Reading {
  uidValidity: number;
  /** False when there are messages that the server did not show. */
  isComplete: boolean;
  /** False when it ended at messages that came in too early. */
  isWhole: boolean;
}

/**
 * Reads headers from the newest message of a folder back, until a hundred in a row came in before
 * a time. The search of some servers knows nothing of a message for minutes, or of these headers.
 */
export async function readNewest(
  client: ImapFlow,
  path: string,
  names: string[],
  since: number,
  onMessage: (message: SeenHeaders) => void,
): Promise<Reading> {
  const mailbox = await client.mailboxOpen(path, { readOnly: true });
  const uidValidity = Number(mailbox.uidValidity);
  const uids = (await listUids(client, mailbox.exists)).sort((a, b) => b - a);
  let isComplete = true;
  for (let start = 0; start < uids.length; start += batchSize) {
    const batch = uids.slice(start, start + batchSize);
    let shown = 0;
    let isPast = true;
    try {
      const query = { uid: true, flags: true, internalDate: true, headers: names };
      for (const message of await client.fetchAll(toRange(batch), query, { uid: true })) {
        shown += 1;
        if (new Date(message.internalDate ?? since).getTime() >= since) isPast = false;
        onMessage({
          uid: message.uid,
          flags: message.flags ?? new Set(),
          gmailId: message.emailId ?? null,
          headers: readHeaders(message.headers),
        });
      }
    } catch (error) {
      if (!isRefusal(error) || !client.usable) throw error;
      isPast = false;
    }
    assertConnected(client);
    if (shown < batch.length) isComplete = false;
    // Dates of a server can be out of order by a little, but not by a whole batch.
    if (isPast) return { uidValidity, isComplete, isWhole: start + batchSize >= uids.length };
  }
  assertConnected(client);
  return { uidValidity, isComplete, isWhole: true };
}

/** Looks for copies among the messages that came into a folder since a time. */
export async function findCopies(
  client: ImapFlow,
  path: string,
  wanted: readonly SentMark[],
  markHeader: string,
  since: number,
): Promise<FoundCopies> {
  const names = ['message-id', 'x-google-original-message-id', markHeader.toLowerCase()];
  const copies: string[][] = wanted.map(() => []);
  const { isComplete } = await readNewest(client, path, names, since, ({ headers }) => {
    for (const [index, { headerId, mark }] of wanted.entries()) {
      const [own, original, marked] = names.map((name) => headers.get(name));
      if (own !== headerId && original !== headerId && marked !== mark) continue;
      copies[index]?.push(own ?? headerId);
    }
  });
  return { copies, isComplete };
}

/** Puts a message of ours into a folder. Undefined when the server does not take it. */
export async function fileCopy(
  client: ImapFlow,
  path: string,
  source: Uint8Array,
  flags: string[],
  date: number,
): Promise<AppendResponseObject | undefined> {
  try {
    return await ask(client, () => client.append(path, Buffer.from(source), flags, new Date(date)));
  } catch (error) {
    if (!isConnected(client) || (isBusy(error) && !isMailboxFull(error))) throw error;
    return undefined;
  }
}

export function readHeaders(block: Buffer | undefined): Map<string, string> {
  if (!block) throw new ServerFaultError('The server left something out.');
  const lines = block
    .toString()
    .replace(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/);
  return new Map(
    lines.flatMap((line) => {
      const colon = line.indexOf(':');
      return colon > 0
        ? [[line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()]]
        : [];
    }),
  );
}
