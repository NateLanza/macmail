import type { AccountStatus, MailFolder } from '../shared/mail.ts';
import { placeForFlags } from './actions.ts';
import type { ChangeList } from './cache/changes.ts';
import type { Step } from './cache/overlay.ts';
import type { Errand } from './sending/draftStore.ts';
import type { Outbox } from './sending/outbox.ts';

/** After that many refusals the server will not do it at all. */
const mostTries = 5;

interface Options {
  outbox: Outbox;
  changes: ChangeList;
  folders(account: string): MailFolder[];
  /** Undefined when the account does not run. */
  status(account: string): AccountStatus | undefined;
  onChanged(account: string, paths: string[]): void;
}

/**
 * Does to messages of the mail folders what follows from sending: the original gets its flag, and
 * another program's draft goes to Trash when ours has replaced it. Each errand becomes a change in
 * the list that all changes go through, and is kept until the server has made that change.
 */
export class Errands {
  readonly #options: Options;
  readonly #tries = new Map<number, number>();

  constructor(options: Options) {
    this.#options = options;
  }

  /** To be called when there can be a new one, and when an account knows what its server has. */
  run(): void {
    const { outbox } = this.#options;
    try {
      for (const errand of outbox.errands()) {
        if (this.#isDone(errand)) outbox.errandIsDone(errand.id);
      }
    } catch {
      // Something could not be written. The errands are still there the next time.
    }
  }

  #isDone(errand: Errand): boolean {
    const { changes, status, folders, onChanged } = this.#options;
    const { id, account, task } = errand;
    const message = changes.find(account, errand.message);
    // While a check goes on, a message that was moved can be in neither folder.
    if (!message) return status(account)?.state === 'up-to-date';
    const { path } = errand.message;
    let step: Step;
    if (task === 'trash') {
      const target = folders(account).find(({ role }) => role === 'trash')?.path;
      // Without that folder it stays where it is. Two drafts are better than none.
      if (target === undefined) return true;
      if (!message.paths.has(path)) return !changes.isWaiting(message.id);
      step = { kind: 'move', flag: null, path, target };
    } else {
      if (message.flags.has(task)) return !changes.isWaiting(message.id);
      const place = placeForFlags(message, path, changes.roles(account));
      step = { kind: 'add-flag', flag: task, path: place, target: null };
    }
    const tries = this.#tries.get(id) ?? 0;
    if (tries >= mostTries) return true;
    this.#tries.set(id, tries + 1);
    onChanged(account, changes.add(account, [{ ...step, action: 'errand', message }]).paths);
    return false;
  }
}
