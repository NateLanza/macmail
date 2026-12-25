import type { ImapFlow } from 'imapflow';
import { draftHeaders, draftOf } from '../sending/compose.ts';
import { open, removeOpen } from './changer.ts';
import { ask, NotDoneError } from './connection.ts';
import { type Reading, readHeaders, readNewest } from './sentFolder.ts';
import { toRange } from './uids.ts';

/** A copy of a draft that this app has put on the server. */
export interface DraftCopy {
  uid: number;
  mark: string;
  version: number;
  flags: ReadonlySet<string>;
  gmailId: string | null;
}

/** For other mail programs too, a message with that flag is gone. */
export const isMarked = ({ flags }: DraftCopy) => flags.has('\\Deleted');

export interface FoundDrafts extends Reading {
  copies: DraftCopy[];
}

/** All such copies among the messages that came into a folder since a time. */
export async function findDrafts(
  client: ImapFlow,
  path: string,
  since: number,
): Promise<FoundDrafts> {
  const copies: DraftCopy[] = [];
  const reading = await readNewest(client, path, draftHeaders, since, (message) => {
    const { uid, flags, gmailId, headers } = message;
    const draft = draftOf(headers);
    if (draft) copies.push({ uid, ...draft, flags, gmailId });
  });
  return { ...reading, copies };
}

/** Deletes exactly these for good. They were found when the folder had that UIDVALIDITY. */
export async function deleteDrafts(
  client: ImapFlow,
  path: string,
  uidValidity: number,
  copies: readonly DraftCopy[],
): Promise<void> {
  if (copies.length === 0) return;
  if (!(await open(client, path, true, uidValidity))) throw new NotDoneError();
  await removeOpen(client, copies);
}

/** Moves exactly these. Without MOVE a copy is made first, so that there is always one. */
export async function moveDrafts(
  client: ImapFlow,
  path: string,
  uidValidity: number,
  copies: readonly DraftCopy[],
  target: string,
): Promise<void> {
  if (copies.length === 0) return;
  if (!(await open(client, path, true, uidValidity))) throw new NotDoneError();
  const range = toRange(copies.map(({ uid }) => uid));
  if (client.capabilities.has('MOVE')) {
    await ask(client, () => client.messageMove(range, target, { uid: true }));
    return;
  }
  await ask(client, () => client.messageCopy(range, target, { uid: true }));
  await removeOpen(client, copies);
}

/**
 * Gmail only: deletes for good what was moved to Trash before, by the messages' own ids. A message
 * is left alone when it is not a copy of that very draft.
 */
export async function deleteFromTrash(
  client: ImapFlow,
  trash: string,
  mark: string,
  gmailIds: readonly string[],
): Promise<void> {
  const mailbox = await open(client, trash, true);
  if (!mailbox || mailbox.exists === 0) return;
  for (const emailId of gmailIds) {
    const uids = await ask(client, () => client.search({ emailId }, { uid: true, strict: true }));
    if (!Array.isArray(uids) || uids.length === 0) continue;
    const query = { uid: true, flags: true, headers: draftHeaders };
    const found = await client.fetchAll(toRange(uids), query, { uid: true });
    const ours = found.filter(
      (message) =>
        message.emailId === emailId && draftOf(readHeaders(message.headers))?.mark === mark,
    );
    if (ours.length === 0) continue;
    await removeOpen(
      client,
      ours.map(({ uid, flags }) => ({ uid, flags: flags ?? new Set<string>() })),
    );
  }
}
