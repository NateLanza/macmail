import type { ImapFlow, ImapFlowError } from 'imapflow';
import { CallError } from '../../shared/callError.ts';
import { isBelow, isFixed, nameProblem } from '../../shared/folderRules.ts';
import type { FolderContents } from '../../shared/lists.ts';
import type { MailFolder } from '../../shared/mail.ts';
import { inside, short } from '../../shared/text.ts';
import { open, removeOpen } from './changer.ts';
import { ask, describeFailure, isConnected, isRefusal } from './connection.ts';
import { listUids, toRange } from './uids.ts';

type Folder = Omit<MailFolder, 'total' | 'unread'>;

/** As many as fit into one command, as in the list of changes. */
const mostTogether = 500;

/** The server's own words, as text in a sentence of ours. */
function serverWords(error: unknown): string {
  const { responseText = '' } = error as ImapFlowError;
  return responseText.trim() ? ` It says: “${inside(short(responseText, 300))}”` : '';
}

const quoted = ({ name }: Folder) => `“${inside(name)}”`;

function find(folders: readonly Folder[], path: string): Folder {
  const folder = folders.find((one) => one.path === path);
  if (!folder) throw new CallError('no-such-folder', 'There is no such folder.');
  return folder;
}

/** Throws in words when the folder has to stay as it is, or may not be deleted yet. */
function assertCanRename(folders: readonly Folder[], path: string): void {
  if (isFixed(find(folders, path), folders)) {
    throw new CallError('folder-fixed', 'This folder cannot be renamed.');
  }
}

export function assertCanDelete(folders: readonly Folder[], path: string): void {
  const folder = find(folders, path);
  if (isFixed(folder, folders)) {
    throw new CallError('folder-fixed', 'This folder cannot be deleted.');
  }
  if (folders.some((one) => isBelow(one.path, folder))) {
    throw new CallError(
      'folder-not-deleted',
      `There are folders in ${quoted(folder)}. Delete or move those first.`,
    );
  }
}

/** Another folder is opened for reading, because the server may not touch one that is in use. */
async function leave(client: ImapFlow): Promise<void> {
  await open(client, 'INBOX', false);
}

/** The path as the server has it, and what to say when the folder is not there afterwards. */
export async function createOnServer(
  client: ImapFlow,
  path: string,
): Promise<{ path: string; refusal: string }> {
  const refusal = 'The server refused to create the folder.';
  try {
    // The server's name for it can begin with a prefix that all folders there have.
    return { path: (await client.mailboxCreate(path)).path, refusal };
  } catch (error) {
    if (!isConnected(client)) throw error;
    return { path, refusal: refusal + serverWords(error) };
  }
}

/** Its folders go with it. */
export async function renameOnServer(
  client: ImapFlow,
  folders: readonly Folder[],
  path: string,
  newPath: string,
): Promise<string> {
  assertCanRename(folders, path);
  const folder = find(folders, path);
  const name = newPath.split(folder.delimiter || '\0').at(-1) ?? '';
  // A change of upper and lower case alone finds the folder itself.
  const others = folders.filter((one) => one.path !== path);
  const problem = nameProblem(name, newPath, others);
  if (problem !== undefined) throw new CallError('folder-not-renamed', problem);
  await leave(client);
  try {
    return (await client.mailboxRename(path, newPath)).newPath;
  } catch (error) {
    if (!isConnected(client)) {
      throw new CallError(
        'folder-not-renamed',
        'The connection to the server was lost, so the folder may still have its old name.',
      );
    }
    if (!isRefusal(error)) throw error;
    const words = `The server refused to rename the folder.${serverWords(error)}`;
    throw new CallError('folder-not-renamed', words);
  }
}

/** What the server has in a folder now. Nothing that comes later is counted as deleted with it. */
export async function lookInto(client: ImapFlow, folder: Folder): Promise<FolderContents> {
  if (!folder.selectable) return { count: 0, uidNext: 0, uidValidity: 0 };
  const query = { messages: true, uidNext: true, uidValidity: true };
  const { messages, uidNext, uidValidity } = await ask(client, () =>
    client.status(folder.path, query),
  );
  if (messages === undefined || !uidNext || !uidValidity) {
    throw new CallError('folder-not-deleted', 'The server does not say what is in the folder.');
  }
  return { count: messages, uidNext, uidValidity: Number(uidValidity) };
}

/**
 * Deletes a folder that had these messages when the user was asked. On Gmail they stay in All Mail.
 * Elsewhere they are moved to Trash first, and the folder goes only when the server says that it is
 * empty. So no message is ever deleted here, wherever this stops.
 */
export async function deleteOnServer(
  client: ImapFlow,
  { folders, isGmail }: { folders: readonly Folder[]; isGmail: boolean },
  path: string,
  before: FolderContents,
): Promise<void> {
  assertCanDelete(folders, path);
  const folder = find(folders, path);
  const name = quoted(folder);
  const refuse = (words: string) => new CallError('folder-not-deleted', words);
  /** What to say about the messages when it stops here. */
  let where = 'Nothing was changed.';
  try {
    if (folder.selectable) {
      const uids = await uidsNow(client, folder, before);
      if (isGmail) {
        if (uids.some((uid) => uid >= before.uidNext)) {
          throw refuse(`A new message came into ${name}, so it was not deleted.`);
        }
      } else if (uids.length > 0) {
        const trash = folders.find(({ role }) => role === 'trash');
        if (!trash) {
          throw refuse(`The account has no Trash for the messages in ${name}, so it stays.`);
        }
        const counted = uids.filter((uid) => uid < before.uidNext);
        where = `Its messages are in Trash or still in ${name}. None is lost.`;
        await moveAll(client, counted, trash.path);
        where = 'Its messages are in Trash.';
      }
      if (isGmail) where = 'Its messages are in All Mail.';
      await leave(client);
      if (!isGmail && (await lookInto(client, folder)).count > 0) {
        const others = before.count > 0 ? ' The others are in Trash.' : '';
        throw refuse(
          `${name} was not deleted, because a message is in it that came meanwhile.${others}`,
        );
      }
    }
    await client.mailboxDelete(path);
  } catch (error) {
    if (error instanceof CallError) throw error;
    const isRefused = isConnected(client) && isRefusal(error);
    const reason = isRefused
      ? `The server refused to delete ${name}.${serverWords(error)}`
      : `${name} could not be deleted. ${isConnected(client) ? describeFailure(error) : 'The connection to the server was lost.'}`;
    throw refuse(`${reason} ${where}`);
  }
}

/** Opens the folder, for writing, and lists all that is in it. */
async function uidsNow(
  client: ImapFlow,
  folder: Folder,
  before: FolderContents,
): Promise<number[]> {
  const mailbox = await open(client, folder.path, true, before.uidValidity);
  if (!mailbox) throw new CallError('no-such-folder', 'There is no such folder.');
  return listUids(client, mailbox.exists);
}

/** Moves exactly these out of the open folder. Without MOVE there is a copy first. */
async function moveAll(client: ImapFlow, uids: readonly number[], target: string): Promise<void> {
  for (let start = 0; start < uids.length; start += mostTogether) {
    const some = uids.slice(start, start + mostTogether);
    const range = toRange(some);
    if (client.capabilities.has('MOVE')) {
      await ask(client, () => client.messageMove(range, target, { uid: true }));
    } else {
      await ask(client, () => client.messageCopy(range, target, { uid: true }));
      await removeOpen(
        client,
        some.map((uid) => ({ uid, flags: new Set<string>() })),
      );
    }
  }
}
