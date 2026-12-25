import { randomUUID } from 'node:crypto';
import { CallError } from '../shared/callError.ts';
import {
  type FolderRole,
  folderForRole,
  type MailAction,
  type MailFolder,
} from '../shared/mail.ts';
import type { ChangeList, NewChange, SeenMessage } from './cache/changes.ts';
import { follow, isBin, type Roles, type Step, type View } from './cache/overlay.ts';

/** The account has no folder for that. A window can offer to create one. */
export class MissingFolderError extends CallError {
  constructor(role: FolderRole) {
    super('missing-folder', `The account has no folder for that (${role}).`, role);
  }
}

interface Done {
  account: string;
  isForever: boolean;
  messages: { id: number; changeId: number; step: Step; before: View; after: View }[];
}

/** How many actions can be undone. */
const mostUndone = 100;

const flagSteps = {
  read: ['add-flag', '\\Seen'],
  unread: ['remove-flag', '\\Seen'],
  flag: ['add-flag', '\\Flagged'],
  unflag: ['remove-flag', '\\Flagged'],
} as const;

/** Turns what a user does into changes to single messages, and back again for an undo. */
export class Actions {
  readonly #changes: ChangeList;
  /** Oldest first. */
  readonly #done = new Map<string, Done>();

  constructor(changes: ChangeList) {
    this.#changes = changes;
  }

  /**
   * Messages that the user no longer sees in that folder are left out, and so are those that the
   * action would not change. Returns the folders that look different, and an id for the undo.
   */
  act(
    account: string,
    folders: readonly MailFolder[],
    path: string,
    ids: readonly number[],
    action: MailAction,
  ): { id: string; paths: string[] } {
    const roles = this.#changes.roles(account);
    const plan = planner(folders, roles, path, action);
    const planned: NewChange[] = [];
    const messages: Omit<Done['messages'][number], 'changeId'>[] = [];
    for (const id of new Set(ids)) {
      const message = this.#changes.look(id);
      if (message?.account !== account || !message.paths.has(path)) continue;
      const step = plan(message);
      if (!step) continue;
      const after = follow(message, step, message.gmailId !== null, roles);
      if (step.kind !== 'delete' && isSameView(message, after)) continue;
      planned.push({ ...step, action: action.type, message });
      messages.push({ id, step, before: message, after });
    }
    const { ids: changeIds, paths } = this.#changes.add(account, planned);
    const undoId = randomUUID();
    this.#done.set(undoId, {
      account,
      isForever: action.type === 'delete-forever',
      messages: messages.map((message, index) => ({ ...message, changeId: changeIds[index] ?? 0 })),
    });
    const [oldest] = this.#done.keys();
    if (this.#done.size > mostUndone && oldest) this.#done.delete(oldest);
    return { id: undoId, paths };
  }

  /** Nothing that was done in the account until now can be undone any more. */
  forget(account: string): void {
    for (const [id, done] of this.#done) if (done.account === account) this.#done.delete(id);
  }

  /**
   * Takes back what one action changed and nothing else. Undefined when that cannot be done: it
   * was undone before, is too long ago, or was a deletion forever.
   */
  undo(id: string): { account: string; paths: string[] } | undefined {
    const done = this.#done.get(id);
    if (!done || done.isForever) return undefined;
    this.#done.delete(id);
    const { account } = done;
    const roles = this.#changes.roles(account);
    const unheard: number[] = [];
    const planned: NewChange[][] = [];
    for (const { id: messageId, changeId, step, before, after } of done.messages) {
      if (this.#changes.isLastAndUntried(messageId, changeId)) {
        unheard.push(changeId);
        continue;
      }
      const message = this.#changes.look(messageId);
      if (!message) continue;
      const steps =
        step.flag === null
          ? restorePlaces(message, before, after, roles)
          : restoreFlag(message, step, roles);
      for (const [index, one] of steps.entries()) {
        planned[index] ??= [];
        planned[index].push({ ...one, action: 'undo', message });
      }
    }
    // What can go in one command has to follow each other.
    const inOrder = planned.flatMap((round) => [
      ...Map.groupBy(round, ({ kind, path, target }) =>
        JSON.stringify([kind, path, target]),
      ).values(),
    ]);
    const cancelled = this.#changes.cancel(account, unheard);
    const { paths } = this.#changes.add(account, inOrder.flat());
    return { account, paths: [...new Set([...cancelled, ...paths])] };
  }
}

function planner(
  folders: readonly MailFolder[],
  roles: Roles,
  path: string,
  action: MailAction,
): (message: SeenMessage) => Step | undefined {
  const move = (from: string, target: string): Step => ({
    kind: 'move',
    flag: null,
    path: from,
    target,
  });
  const folderFor = (role: FolderRole) => {
    const folder = folderForRole(folders, role);
    if (!folder) throw new MissingFolderError(role);
    return folder.path;
  };
  const folder = folders.find((one) => one.path === path);
  if (!folder) throw new CallError('no-such-folder', 'There is no such folder.');

  switch (action.type) {
    case 'read':
    case 'unread':
    case 'flag':
    case 'unflag': {
      const [kind, flag] = flagSteps[action.type];
      return (message) => ({ kind, flag, path: placeForFlags(message, path, roles), target: null });
    }
    case 'move': {
      const target = folders.find((one) => one.path === action.to);
      if (!target?.selectable) throw new CallError('no-such-folder', 'There is no such folder.');
      return () => move(path, target.path);
    }
    case 'archive': {
      const target = folderFor('archive');
      const inbox = folderFor('inbox');
      return (message) => {
        if (message.gmailId === null) return move(path, target);
        return message.paths.has(inbox) ? move(inbox, target) : undefined;
      };
    }
    case 'trash':
    case 'junk': {
      const target = folderFor(action.type);
      return () => move(path, target);
    }
    case 'not-junk': {
      const inbox = folderFor('inbox');
      return () => (folder.role === 'junk' ? move(path, inbox) : undefined);
    }
    case 'delete-forever':
      if (!isBin(path, roles)) {
        throw new CallError(
          'not-in-trash',
          'Only messages in Trash and Junk can be deleted forever.',
        );
      }
      return () => ({ kind: 'delete', flag: null, path, target: null });
  }
}

/**
 * On Gmail a flag belongs to the message, and All Mail is the one place that another label's
 * coming and going does not take it out of.
 */
export function placeForFlags({ gmailId, paths }: SeenMessage, path: string, roles: Roles): string {
  const all = roles.get('all');
  if (gmailId !== null && all !== undefined && paths.has(all)) return all;
  return paths.has(path) ? path : ([...paths][0] ?? path);
}

function restoreFlag(message: SeenMessage, { kind, flag, path }: Step, roles: Roles): Step[] {
  const wasAdded = kind === 'add-flag';
  if (flag === null || message.flags.has(flag) !== wasAdded) return [];
  return [
    {
      kind: wasAdded ? 'remove-flag' : 'add-flag',
      flag,
      path: placeForFlags(message, path, roles),
      target: null,
    },
  ];
}

/** The steps that bring a message from where it is now to where it was before one action. */
function restorePlaces(message: SeenMessage, before: View, after: View, roles: Roles): Step[] {
  const [inbox, all, starred] = [roles.get('inbox'), roles.get('all'), roles.get('flagged')];
  const isLabelled = message.gmailId !== null;
  // The Inbox first: to be there again matters most. Starred last: it mostly follows the flag.
  const rank = (path: string) => (path === inbox ? 0 : path === starred ? 2 : 1);
  const labels = (paths: Iterable<string>) =>
    [...paths].filter((path) => !isLabelled || path !== all).sort((a, b) => rank(a) - rank(b));
  const [gained] = labels(after.paths).filter(
    (path) => !before.paths.has(path) && message.paths.has(path),
  );
  const isStarKept = isLabelled && after.flags.has('\\Flagged');
  const lost = labels(before.paths).filter(
    (path) =>
      !after.paths.has(path) && !message.paths.has(path) && !(isStarKept && path === starred),
  );

  if (gained !== undefined) {
    const target = lost.shift() ?? (isLabelled ? all : undefined);
    if (target === undefined) return [];
    const back: Step = { kind: 'move', flag: null, path: gained, target };
    return [
      back,
      ...lost.map((label): Step => ({ ...back, kind: 'copy', path: target, target: label })),
    ];
  }
  // It has been moved on since then. A label can still be given back, unless it was thrown away.
  const [from] = message.paths.has(all ?? '') ? [all ?? ''] : message.paths;
  if (!isLabelled || from === undefined || isBin(from, roles)) return [];
  return lost.map((label) => ({ kind: 'copy', flag: null, path: from, target: label }));
}

const isSameView = (a: View, b: View) => isSameSet(a.paths, b.paths) && isSameSet(a.flags, b.flags);

const isSameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((one) => b.has(one));
