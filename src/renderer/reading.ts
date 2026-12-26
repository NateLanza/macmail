import type { Bridge } from '../shared/bridge.ts';
import type { CallFailure } from '../shared/callError.ts';
import type { ConversationMessage, ListRow, Mailbox } from '../shared/lists.ts';
import type { Account, MessageDetails, MessageSummary, ReadableMessage } from '../shared/mail.ts';
import type { MarksRead } from '../shared/settings.ts';
import { createPictures, type MessagePictures } from './messagePictures.ts';

export interface OpenMessage {
  id: number;
  summary: MessageSummary | undefined;
  details: MessageDetails | undefined;
  body: ReadableMessage | undefined;
  failure: CallFailure | undefined;
  hasAllHeaders: boolean;
  isSource: boolean;
  source: string | undefined;
  /** In its own colors although the window is dark. */
  isOnLight: boolean;
  /** Undefined while it is not known that the message asks for any. */
  pictures: MessagePictures | undefined;
}

/** The conversation in the pane, when it has more than one message. */
export interface Thread {
  /** Tells one conversation that was opened from the next. */
  key: number;
  /** Oldest first. */
  messages: readonly ConversationMessage[];
  /** Those that are unfolded, by their ids. */
  opened: ReadonlyMap<number, OpenMessage>;
  /** The keyboard is in the message that is `open`, so that Reply means this one. */
  hasFocus: boolean;
}

/** The parts of the window's state that are used here. */
interface State {
  accounts: readonly Account[];
  list:
    | {
        selected: ReadonlySet<number>;
        members: ReadonlyMap<number, readonly number[]>;
        rows: ReadonlyMap<number, ListRow>;
      }
    | undefined;
  /** The message that is open, and in a conversation the one that commands for one message mean. */
  open: OpenMessage | undefined;
  thread: Thread | undefined;
  isByConversation: boolean;
  marksRead: MarksRead;
  isAvailable: boolean;
}

interface Options {
  macmail: Pick<
    Bridge,
    | 'conversation'
    | 'message'
    | 'readMessage'
    | 'source'
    | 'act'
    | 'loadPictures'
    | 'allowPicturesFrom'
  >;
  store: {
    getState(): State;
    setState(change: Partial<Pick<State, 'open' | 'thread' | 'isAvailable'>>): void;
  };
  /** That of the list. */
  mailbox(): Mailbox | undefined;
  tell(failure: CallFailure): void;
  /** Marks a message as read in the folder where it is. */
  markRead(id: number): void;
}

/** How long to wait for the next arrow key before a message is downloaded. */
const hurry = 150;
/** How long a message is in sight until it counts as read. */
const readAfter = { 'at-once': 0, 'after-a-second': 1_000 } as const;
/** How many unread messages of a conversation are unfolded at once, the newest. */
const mostUnfolded = 10;

/** The message in the pane, or the conversation. Late answers are for what is shown by then. */
export function createReading(options: Options) {
  const { macmail, store, tell, markRead } = options;
  const { getState: get, setState: set } = store;
  /** The row whose messages are shown. A new object for each that is opened. */
  let shown: { row: number; isBegun: boolean } | undefined;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let openedAt = Number.NEGATIVE_INFINITY;
  let threads = 0;
  const readTimers = new Map<number, ReturnType<typeof setTimeout>>();
  /** Those that were marked as read by themselves, or about which the user has said otherwise. */
  const settled = new Set<number>();

  const blank = (id: number, summary: MessageSummary | undefined): OpenMessage => ({
    ...{ id, summary, details: undefined, body: undefined, failure: undefined },
    ...{ hasAllHeaders: false, isSource: false, source: undefined, pictures: undefined },
    isOnLight: false,
  });

  const idsOf = (row: number) => get().list?.members.get(row) ?? [row];

  /** The messages of the pane that belong to the row. */
  function ownIds(): number[] {
    const { open, thread } = get();
    if (!thread) return open ? [open.id] : [];
    return thread.messages.filter(({ isContext }) => !isContext).map(({ id }) => id);
  }

  /** To be called when another row can be the only one that is selected. */
  function selectionChanged(): void {
    const { list } = get();
    const [row] = list?.selected.size === 1 ? list.selected : [];
    if (shown?.row === row) return;
    if (shown && row !== undefined) {
      const ids = idsOf(row);
      if (ownIds().some((id) => ids.includes(id))) {
        // The same conversation, which has got a message or lost its newest one.
        shown.row = row;
        return;
      }
    }
    clearTimeout(openTimer);
    for (const id of readTimers.keys()) forgetTimer(id);
    settled.clear();
    shown = row === undefined ? undefined : { row, isBegun: false };
    if (row === undefined) {
      set({ open: undefined, thread: undefined });
      return;
    }
    set({ open: blank(row, list?.rows.get(row)), thread: undefined });
    // Someone who holds an arrow key down wants the message they stop at, and not each one to be
    // downloaded.
    const isHurried = performance.now() - openedAt < hurry;
    openedAt = performance.now();
    if (isHurried) openTimer = setTimeout(() => void readRow(), hurry);
    else void readRow();
  }

  async function readRow(): Promise<void> {
    const wanted = shown;
    if (!wanted) return;
    if (get().isByConversation) {
      const messages = await conversationOf(wanted.row);
      if (shown !== wanted) return;
      wanted.isBegun = true;
      if (messages.length > 1) {
        showThread(messages);
        return;
      }
    }
    wanted.isBegun = true;
    await read(wanted.row);
  }

  /** Empty when it cannot be read. The message itself then says why. */
  async function conversationOf(row: number): Promise<ConversationMessage[]> {
    const mailbox = options.mailbox();
    if (!mailbox) return [];
    return macmail.conversation(mailbox, [...idsOf(row)]).catch(() => []);
  }

  function showThread(messages: readonly ConversationMessage[]): void {
    const newest = messages.at(-1);
    const unfolded = messages.filter((one) => one.unread && !one.isContext).slice(-mostUnfolded);
    if (newest && !unfolded.includes(newest)) unfolded.push(newest);
    const opened = new Map(unfolded.map((one) => [one.id, blank(one.id, one)]));
    threads += 1;
    const thread = { key: threads, messages, opened, hasFocus: false };
    set({ thread, open: newest && opened.get(newest.id) });
    for (const id of opened.keys()) void read(id);
  }

  /** To be called when the list was read again: other messages or other marks can be there now. */
  async function refresh(): Promise<void> {
    const wanted = shown;
    if (!wanted?.isBegun) return;
    const { isByConversation, thread, open } = get();
    if (!isByConversation) {
      if (!thread) return;
      set({
        thread: undefined,
        open: thread.opened.get(wanted.row) ?? blank(wanted.row, undefined),
      });
      if (!thread.opened.has(wanted.row)) await read(wanted.row);
      return;
    }
    const messages = await conversationOf(wanted.row);
    if (shown !== wanted || messages.length === 0) return;
    const now = get();
    if (messages.length === 1) {
      const [only] = messages;
      if (!now.thread || !only) return;
      const kept = now.thread.opened.get(only.id);
      set({ thread: undefined, open: kept ?? blank(only.id, only) });
      if (!kept) await read(only.id);
      return;
    }
    const before = now.thread?.opened ?? new Map(open ? [[open.id, open]] : []);
    const there = new Set(messages.map(({ id }) => id));
    // A message that comes in now stays folded: the user has not opened it, so it stays unread.
    const opened = new Map([...before].filter(([id]) => there.has(id)));
    if (opened.size === 0 && before.size > 0) {
      showThread(messages);
      return;
    }
    if (!now.thread) threads += 1;
    const key = now.thread?.key ?? threads;
    const pointed = now.open && opened.get(now.open.id);
    set({
      thread: { key, messages, opened, hasFocus: now.thread?.hasFocus === true && !!pointed },
      open: pointed ?? [...opened.values()].at(-1),
    });
  }

  function change(id: number, change: Partial<OpenMessage>): void {
    const { open, thread } = get();
    const before = open?.id === id ? open : thread?.opened.get(id);
    if (!before) return;
    const after = { ...before, ...change };
    set({
      ...(open?.id === id && { open: after }),
      ...(thread?.opened.has(id) && {
        thread: { ...thread, opened: new Map(thread.opened).set(id, after) },
      }),
    });
  }

  const openOne = (id: number) => {
    const { open, thread } = get();
    return thread?.opened.get(id) ?? (open?.id === id ? open : undefined);
  };

  async function read(id: number): Promise<void> {
    change(id, { failure: undefined });
    // When this fails, reading the message fails too and says why.
    macmail.message(id).then(
      (details) => details && change(id, { details }),
      () => {},
    );
    try {
      change(id, { body: await macmail.readMessage(id) });
    } catch (failure) {
      change(id, { failure: failure as CallFailure });
      if ((failure as CallFailure).code === 'engine-stopped') set({ isAvailable: false });
    }
  }

  /** Those whose reading failed, or this one. */
  function readAgain(id?: number): void {
    const { open, thread } = get();
    const all = thread ? [...thread.opened.values()] : open ? [open] : [];
    for (const one of all) if (one.id === id || (id === undefined && !one.body)) void read(one.id);
  }

  function forgetTimer(id: number): void {
    clearTimeout(readTimers.get(id));
    readTimers.delete(id);
  }

  /** To be called when the message can be seen. */
  function messageShown(id: number): void {
    forgetTimer(id);
    const { marksRead } = get();
    if (settled.has(id) || marksRead === 'by-hand') return;
    const timer = setTimeout(() => {
      readTimers.delete(id);
      if (!openOne(id) || settled.has(id)) return;
      settled.add(id);
      const { list, thread } = get();
      const summary = thread?.messages.find((one) => one.id === id) ?? list?.rows.get(id);
      if (summary?.unread) markRead(id);
    }, readAfter[marksRead]);
    readTimers.set(id, timer);
  }

  /** Opens a folded message of the conversation. */
  function unfold(id: number): void {
    const { thread } = get();
    const message = thread?.messages.find((one) => one.id === id);
    if (!thread || !message || thread.opened.has(id)) return;
    const open = blank(id, message);
    set({ open, thread: { ...thread, opened: new Map(thread.opened).set(id, open) } });
    void read(id);
  }

  function fold(id: number): void {
    const { thread, open } = get();
    if (!thread) return;
    forgetTimer(id);
    const opened = new Map(thread.opened);
    opened.delete(id);
    const isPointed = open?.id === id;
    set({
      thread: { ...thread, opened, hasFocus: thread.hasFocus && !isPointed },
      ...(isPointed && { open: [...opened.values()].at(-1) }),
    });
  }

  /** Says which message of the conversation has the keyboard, or that none has. */
  function focus(id: number | undefined): void {
    const { thread, open } = get();
    if (!thread) return;
    const focused = id === undefined ? undefined : thread.opened.get(id);
    if (thread.hasFocus === !!focused && (!focused || focused === open)) return;
    set({ thread: { ...thread, hasFocus: !!focused }, ...(focused && { open: focused }) });
  }

  const pictures = createPictures({
    macmail,
    read: (id) => openOne(id)?.pictures,
    change: (id, pictures) => change(id, { pictures }),
    tell,
  });

  function toggleHeaders(id = get().open?.id): void {
    const open = id === undefined ? undefined : openOne(id);
    if (open) change(open.id, { hasAllHeaders: !open.hasAllHeaders });
  }

  function toggleBackground(id = get().open?.id): void {
    const open = id === undefined ? undefined : openOne(id);
    if (open) change(open.id, { isOnLight: !open.isOnLight });
  }

  async function toggleSource(id = get().open?.id): Promise<void> {
    const open = id === undefined ? undefined : openOne(id);
    if (!open) return;
    change(open.id, { isSource: !open.isSource });
    if (open.isSource || open.source !== undefined) return;
    try {
      change(open.id, { source: await macmail.source(open.id) });
    } catch (failure) {
      change(open.id, { isSource: false });
      tell(failure as CallFailure);
    }
  }

  /**
   * The message of a row that Reply and Forward mean: the one with the keyboard, or the newest that
   * the user has not written.
   */
  async function answered(row: number): Promise<number> {
    const { isByConversation, open, thread, accounts } = get();
    if (!isByConversation) return row;
    const isShown = shown?.row === row;
    if (isShown && thread?.hasFocus && open) return open.id;
    const messages = isShown && thread ? thread.messages : await conversationOf(row);
    const isOwn = ({ account, isContext, from }: ConversationMessage) => {
      const own = accounts.find(({ id }) => id === account);
      const addresses = [own?.address, ...(own?.aliases ?? [])].map((one) => one?.toLowerCase());
      return isContext || from.some((one) => addresses.includes(one.address.toLowerCase()));
    };
    return messages.findLast((one) => !isOwn(one))?.id ?? row;
  }

  return {
    selectionChanged,
    refresh,
    readAgain,
    messageShown,
    unfold,
    fold,
    focus,
    toggleHeaders,
    toggleSource,
    toggleBackground,
    answered,
    picturesFound: pictures.found,
    loadPictures: pictures.load,
    loadPicturesAlways: pictures.loadAlways,
    /** The user has said whether these are read, so nothing is marked by itself. */
    settle: (ids: readonly number[]) => {
      for (const id of ids) settled.add(id);
    },
  };
}
