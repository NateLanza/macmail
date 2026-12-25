import type { IMAPServer, Plugin } from 'imapkit';

export const allMail = '[Gmail]/All Mail';
export const starred = '[Gmail]/Starred';
export const trash = '[Gmail]/Trash';
export const spam = '[Gmail]/Spam';

const flaggedFlag = '\\Flagged';
const deletedFlag = '\\Deleted';

interface Copy {
  path: string;
  uid: number;
  flags: readonly string[];
}

interface Known {
  paths: ReadonlySet<string>;
  /** The flags all copies share, in a form that can be compared. */
  flags: string;
}

const isBin = (path: string) => path === trash || path === spam;

/** Clients mark a message \Deleted in one folder, to take it out of that folder. */
const shared = (flags: readonly string[]) =>
  flags
    .filter((flag) => flag !== deletedFlag)
    .sort()
    .join(' ');

/** Commands after which the copies of a message can disagree. FETCH can mark a message as read. */
const changing = ['APPEND', 'CLOSE', 'COPY', 'EXPUNGE', 'FETCH', 'MOVE', 'STORE'].flatMap(
  (name) => [name, `UID ${name}`],
);

/**
 * Makes a plain IMAP server treat folders the way Gmail treats labels: a message exists once, its
 * folders are labels on it, and All Mail holds everything outside Trash and Spam.
 *
 * The server keeps a copy in each folder, tied together by X-GM-MSGID. After every change this
 * compares the copies with what they were before and carries the change over to the other copies.
 */
export const gmailRules: Plugin = (server) => {
  const control = server.control;
  const { copyMessages, expungeMessages, moveMessages, setFlags } = {
    copyMessages: control.copyMessages.bind(control),
    expungeMessages: control.expungeMessages.bind(control),
    moveMessages: control.moveMessages.bind(control),
    setFlags: control.setFlags.bind(control),
  };

  function findCopies(): Map<string, Copy[]> {
    const found = new Map<string, Copy[]>();
    for (const mailbox of Object.values(server.store.folderCache)) {
      for (const message of mailbox.messages) {
        const id = String(message['X-GM-MSGID']);
        const copy = { path: mailbox.path, uid: message.uid, flags: message.flags };
        const copies = found.get(id);
        if (copies) copies.push(copy);
        else found.set(id, [copy]);
      }
    }
    return found;
  }

  function remember(): Map<string, Known> {
    return new Map(
      [...findCopies()].map(([id, copies]) => [
        id,
        { paths: new Set(copies.map(({ path }) => path)), flags: shared(copies[0]?.flags ?? []) },
      ]),
    );
  }

  function carryOver(before: Known | undefined, copies: Copy[]): void {
    const changed = copies.find((copy) => shared(copy.flags) !== before?.flags) ?? copies[0];
    if (!changed) return;
    const flags = new Set(shared(changed.flags).split(' ').filter(Boolean));
    const isAdded = (path: string) =>
      copies.some((copy) => copy.path === path) && !before?.paths.has(path);
    const isGone = (path: string) =>
      !copies.some((copy) => copy.path === path) && before?.paths.has(path) === true;
    const remove = (unwanted: (path: string) => boolean) => {
      for (const { path, uid } of copies.filter((copy) => unwanted(copy.path))) {
        expungeMessages(path, [uid]);
      }
      copies = copies.filter((copy) => !unwanted(copy.path));
    };
    const add = (target: string) => {
      const [source] = copies;
      if (!source || copies.some(({ path }) => path === target)) return;
      const uid = copyMessages(source.path, [source.uid], target).uids[0]?.targetUid;
      if (!uid) return;
      if (source.flags.includes(deletedFlag)) setFlags(target, [uid], [deletedFlag], 'remove');
      copies.push({ path: target, uid, flags: source.flags.filter((f) => f !== deletedFlag) });
    };

    const bin = [trash, spam].find(isAdded);
    if (bin) {
      remove((path) => path !== bin);
    } else if (copies.some(({ path }) => !isBin(path))) {
      if (isGone(allMail)) {
        // Deleted from All Mail, which is the message itself and not a label on it.
        remove(() => true);
        return;
      }
      remove(isBin);
      add(allMail);
      if (isAdded(starred)) flags.add(flaggedFlag);
      else if (isGone(starred)) flags.delete(flaggedFlag);
      if (flags.has(flaggedFlag)) add(starred);
      else remove((path) => path === starred);
    }

    const wanted = [...flags];
    for (const copy of copies) {
      if (shared(copy.flags) === shared(wanted)) continue;
      const own = copy.flags.includes(deletedFlag) ? [deletedFlag] : [];
      setFlags(copy.path, [copy.uid], [...wanted, ...own]);
    }
  }

  let known: Map<string, Known> | undefined;
  /** Runs before a change. The server loads its mail after its plugins, so not earlier. */
  function prepare(): void {
    known ??= remember();
  }
  function settle(): void {
    if (!known) return;
    let isChanged = false;
    const found = findCopies();
    for (const id of new Set([...known.keys(), ...found.keys()])) {
      const before = known.get(id);
      const copies = found.get(id) ?? [];
      const isSame =
        before?.paths.size === copies.length &&
        copies.every(({ path, flags }) => before.paths.has(path) && shared(flags) === before.flags);
      if (isSame) continue;
      isChanged = true;
      carryOver(before, copies);
    }
    if (isChanged) known = remember();
  }

  neverCopyTwice(server);

  // Moving from All Mail to a label only adds the label.
  const keepsSource = (source: string | undefined, target: string) =>
    source === target || (source === allMail && !isBin(target));

  server.once('pluginsLoaded', () => {
    for (const name of changing) {
      const handler = server.getCommandHandler(name);
      if (!handler) continue;
      const copy = server.getCommandHandler(name.replace('MOVE', 'COPY'));
      server.setCommandHandler(name, (connection, parsed, data, callback) => {
        const source = connection.selectedMailbox || undefined;
        const target = server.getMailbox(String(parsed.attributes?.[1]?.value ?? ''));
        const onlyCopy =
          name.endsWith('MOVE') && target && copy && keepsSource(source?.path, target.path);
        prepare();
        (onlyCopy ? copy : handler)(connection, parsed, data, (...result) => {
          // A folder opened for reading only cannot change, and reading happens often.
          if (!(name.endsWith('FETCH') && connection.readOnly)) settle();
          callback(...result);
        });
      });
    }
  });

  control.moveMessages = (path, uids, target) =>
    (keepsSource(path, target) ? copyMessages : moveMessages)(path, uids, target);
  for (const name of [
    'addMessage',
    'copyMessages',
    'expungeMessages',
    'moveMessages',
    'replaceMessage',
    'setFlags',
  ] as const) {
    const change = control[name].bind(control) as (...values: unknown[]) => unknown;
    Object.assign(control, {
      [name]: (...values: unknown[]) => {
        prepare();
        const result = change(...values);
        settle();
        return result;
      },
    });
  }
};

/** Putting a label on a message that has it already changes nothing. */
function neverCopyTwice(server: IMAPServer): void {
  const copyMessage = server.copyMessage.bind(server);
  server.copyMessage = (mailbox, source) => {
    const message = mailbox.messages.find((one) => one['X-GM-MSGID'] === source['X-GM-MSGID']);
    return message ? { mailbox, message } : copyMessage(mailbox, source);
  };
}
