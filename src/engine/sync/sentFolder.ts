import type { ImapFlow } from 'imapflow';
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

/**
 * Looks for copies among the messages that came into a folder since a time. It reads their headers,
 * because the search of some servers knows nothing of a message for minutes, or of these headers.
 */
export async function findCopies(
  client: ImapFlow,
  path: string,
  wanted: readonly SentMark[],
  markHeader: string,
  since: number,
): Promise<FoundCopies> {
  const names = ['message-id', 'x-google-original-message-id', markHeader.toLowerCase()];
  const copies: string[][] = wanted.map(() => []);
  let isComplete = true;
  const { exists } = await client.mailboxOpen(path, { readOnly: true });
  const uids = (await listUids(client, exists)).sort((a, b) => b - a);
  for (let start = 0; start < uids.length; start += batchSize) {
    const batch = uids.slice(start, start + batchSize);
    let shown = 0;
    let isPast = true;
    try {
      const query = { uid: true, internalDate: true, headers: names };
      for (const message of await client.fetchAll(toRange(batch), query, { uid: true })) {
        shown += 1;
        if (new Date(message.internalDate ?? since).getTime() >= since) isPast = false;
        const headers = readHeaders(message.headers);
        for (const [index, { headerId, mark }] of wanted.entries()) {
          const [own, original, marked] = names.map((name) => headers.get(name));
          if (own !== headerId && original !== headerId && marked !== mark) continue;
          copies[index]?.push(own ?? headerId);
        }
      }
    } catch (error) {
      if (!isRefusal(error) || !client.usable) throw error;
      isPast = false;
    }
    assertConnected(client);
    if (shown < batch.length) isComplete = false;
    // Dates of a server can be out of order by a little, but not by a whole batch.
    if (isPast) break;
  }
  return { copies, isComplete };
}

/** Puts a message that was sent into a folder. Returns false when the server does not take it. */
export async function fileCopy(
  client: ImapFlow,
  path: string,
  source: Uint8Array,
  date: number,
): Promise<boolean> {
  try {
    await ask(client, () => client.append(path, Buffer.from(source), ['\\Seen'], new Date(date)));
    return true;
  } catch (error) {
    if (!isConnected(client) || (isBusy(error) && !isMailboxFull(error))) throw error;
    return false;
  }
}

function readHeaders(block: Buffer | undefined): Map<string, string> {
  if (!block) throw new ServerFaultError('The server left something out.');
  const lines = block
    .toString()
    .replace(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/);
  return new Map(
    lines.flatMap((line) => {
      const [, name, value] = /^([^:\s]+)\s*:\s*(.*?)\s*$/.exec(line) ?? [];
      return name && value !== undefined ? [[name.toLowerCase(), value]] : [];
    }),
  );
}
