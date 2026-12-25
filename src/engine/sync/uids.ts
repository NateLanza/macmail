import type { ImapFlow } from 'imapflow';
import { ServerFaultError } from './connection.ts';

/** Writes UIDs the way IMAP wants them: `1:5,9`. */
export function toRange(uids: readonly number[]): string {
  const parts: string[] = [];
  const sorted = uids.toSorted((a, b) => a - b);
  for (let index = 0; index < sorted.length; index++) {
    const first = sorted[index];
    while (sorted[index + 1] === (sorted[index] ?? 0) + 1) index++;
    parts.push(first === sorted[index] ? `${first}` : `${first}:${sorted[index]}`);
  }
  return parts.join(',');
}

export function fromRange(range: string, most: number): number[] {
  const uids: number[] = [];
  for (const part of range.split(',').filter(Boolean)) {
    const [first = 0, last = first] = part.split(':').map(Number);
    for (let uid = Math.min(first, last); uid <= Math.max(first, last); uid++) {
      // The numbers come from the server, and a wrong one could stand for four billion messages.
      if (uids.length >= most)
        throw new ServerFaultError('The server listed more messages than it has.');
      uids.push(uid);
    }
  }
  return uids;
}

/** The UIDs of all messages in the open folder, in no particular order. */
export async function listUids(client: ImapFlow, exists: number): Promise<number[]> {
  if (exists === 0) return [];
  const found = await client.search(
    { all: true },
    { uid: true, strict: true, returnOptions: ['ALL'] },
  );
  // Some may have arrived since the folder was opened.
  const listed = Array.isArray(found)
    ? found
    : found
      ? fromRange(found.all ?? '', exists + 10_000)
      : [];
  // Believing an empty answer would throw the folder's messages away.
  if (listed.length === 0)
    throw new ServerFaultError('The server listed no messages in a folder that has some.');
  return listed;
}
