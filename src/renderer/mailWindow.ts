import { create } from 'zustand';
import type { Bridge } from '../shared/bridge.ts';
import type { CallFailure } from '../shared/callError.ts';
import type { CommandName, MenuState } from '../shared/commands.ts';
import type { AnswerKind, DraftSummary } from '../shared/drafts.ts';
import type {
  Account,
  AccountStatus,
  ChangedEvent,
  FolderRole,
  FoundMessage,
  MailAction,
  MailEvent,
  MailFolder,
  MessageDetails,
  MessageSummary,
  ReadableMessage,
} from '../shared/mail.ts';
import type { OutboxMessage } from '../shared/outbox.ts';
import { folderName, placeOf } from './folders.ts';
import { type Layout, readLayout, saveLayout } from './layout.ts';
import * as selections from './selection.ts';
import { accountName, whatFailed, whatWasDone } from './words.ts';

/** One folder that was opened, or one search. Going to another makes a new one. */
export interface View {
  account: string;
  folder: string;
  /** What was typed. The folder is then the one that was open before. */
  search: { text: string; isEverywhere: boolean } | undefined;
  /** Reads it again. Never rejects. */
  refresh: () => Promise<void>;
  /** The list writes down here what it shows, without drawing anything anew. */
  scrollTop: number;
  first: number;
  last: number;
  /** How many results of a search to read. */
  wanted: number;
}

export interface MessageList extends selections.Selection {
  view: View;
  /** Every message, also those that `rows` does not have yet. */
  order: readonly number[];
  /** Grows while the user scrolls. A new `MessageList` says that something in it is new. */
  rows: Map<number, MessageSummary | FoundMessage>;
  /** More than `order` has when only a part of a search was read. */
  total: number;
  isRead: boolean;
  /** To be brought into sight, once for each object. */
  reveal: { id: number } | undefined;
}

export interface OpenMessage {
  id: number;
  summary: MessageSummary | undefined;
  details: MessageDetails | undefined;
  body: ReadableMessage | undefined;
  failure: CallFailure | undefined;
  hasAllHeaders: boolean;
  isSource: boolean;
  source: string | undefined;
}

export type Dialog =
  | { kind: 'delete-forever'; count: number; answer(isYes: boolean): void }
  | { kind: 'deleting-forever-off'; answer(isYes: boolean): void }
  | {
      kind: 'create-archive';
      account: string;
      isBusy: boolean;
      error: string;
      answer(isYes: boolean): void;
    }
  | { kind: 'move'; account: string; ids: readonly number[] }
  | { kind: 'delete-unsent'; message: OutboxMessage; answer(isYes: boolean): void }
  /** For another time to send it at. */
  | { kind: 'send-later'; message: OutboxMessage }
  /** By the id that the message has in the Outbox. */
  | { kind: 'sending-history'; id: number };

export interface Problem {
  key: string;
  count: number;
  text(count: number): string;
}

interface Done {
  /** Ids for `undo`, oldest first. */
  ids: string[];
  messages: readonly number[];
  text: string;
}

export interface State {
  accounts: readonly Account[];
  /** False until the accounts have been read. */
  hasNoAccounts: boolean;
  folders: Readonly<Record<string, readonly MailFolder[]>>;
  /** False while the background process is down. */
  isAvailable: boolean;
  /** The user asked for a check that has not ended. */
  isChecking: boolean;
  searchText: string;
  isSearchEverywhere: boolean;
  list: MessageList | undefined;
  open: OpenMessage | undefined;
  /** All of them, those of the folders too. */
  drafts: readonly DraftSummary[];
  notice: { text: string; canUndo: boolean } | undefined;
  problems: readonly Problem[];
  dialog: Dialog | undefined;
  dragged: { account: string; ids: readonly number[] } | undefined;
  /** The message whose menu is open. */
  pointed: number | undefined;
  layout: Layout;
  /** The Outbox stands in place of the list and the open message, which stay as they are. */
  isOutboxShown: boolean;
  /** A message waits for its time to undo. */
  canUndoSend: boolean;
}

export type MailWindow = ReturnType<typeof createMailWindow>;

/** How long to wait for the next letter before searching, and for the next arrow key. */
const typingPause = 150;
/** How long a message is in sight until it counts as read. */
const readAfter = 1_000;
/** What one call takes. */
const mostActedOn = 10_000;
const mostFound = 1_000;
/**
 * How long the window says that it is checking: long enough to be seen, for one turn of the icon,
 * and not until a server that does not answer is given up.
 */
const checkSign = { shortest: 800, longest: 30_000 } as const;

const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });

/** Runs work once at a time. Asked for again meanwhile, it runs once more, for all who asked. */
export function oneAtATime(work: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  let next: Promise<void> | undefined;
  const run = () => {
    running = work().finally(() => {
      running = undefined;
    });
    return running;
  };
  return () => {
    if (!running) return run();
    next ??= running.then(() => {
      next = undefined;
      return run();
    });
    return next;
  };
}

/** Whether what a window shows can be different after an event. */
export function isTouched(view: Pick<View, 'account' | 'folder' | 'search'>, event: ChangedEvent) {
  if (view.search?.isEverywhere) return true;
  return event.account === view.account && event.folders.includes(view.folder);
}

/**
 * The Inbox to begin with: that of the first account, or of a later one when those before it have
 * no folders and no connection to get any.
 */
export function firstInbox(
  accounts: readonly Account[],
  folders: State['folders'],
): { account: string; folder: string } | undefined {
  for (const { id, status } of accounts) {
    const inbox = folders[id]?.find(({ role }) => role === 'inbox');
    if (inbox) return { account: id, folder: inbox.path };
    if (status.state !== 'offline' && status.state !== 'sign-in-refused') return undefined;
  }
  return undefined;
}

/** What a command is for. While the Outbox is shown, nobody sees what is selected in the list. */
export const selectedIds = ({ list, isOutboxShown }: Pick<State, 'list' | 'isOutboxShown'>) =>
  isOutboxShown ? [] : [...(list?.selected ?? [])];

/** The folder all listed messages are in, or undefined for a search in every folder. */
export function folderOf({ list, folders }: Pick<State, 'list' | 'folders'>) {
  if (!list || list.view.search?.isEverywhere) return undefined;
  return folders[list.view.account]?.find(({ path }) => path === list.view.folder);
}

/** The drafts of the shown folder that are only on this computer, so that no list has them. */
export function draftsOnlyHere(state: Pick<State, 'list' | 'folders' | 'drafts'>) {
  const { list, drafts } = state;
  if (!list || list.view.search || folderOf(state)?.role !== 'drafts') return [];
  return drafts.filter(
    ({ account, isCopied, isInFolder }) =>
      account === list.view.account && !isCopied && !isInFolder,
  );
}

/** Which accounts messages of the list belong to. */
function accountsOf(list: MessageList, ids: readonly number[]): string[] {
  if (!list.view.search) return [list.view.account];
  const found = ids.flatMap((id) => (list.rows.get(id) as FoundMessage | undefined)?.account ?? []);
  return [...new Set(found)];
}

/** Whether a message is in the folder for this. A message that was found can be in several. */
function isIn(state: State, id: number, role: FolderRole): boolean {
  const { list, folders } = state;
  if (!list?.view.search) return folderOf(state)?.role === role;
  const found = list.rows.get(id) as FoundMessage | undefined;
  const path = found && folders[found.account]?.find((one) => one.role === role)?.path;
  return path !== undefined && found?.folders.includes(path) === true;
}

/** Archiving leaves these alone, or means nothing there. */
const notArchived: readonly FolderRole[] = ['archive', 'drafts', 'sent', 'junk', 'trash'];

/** What can be done with these messages now, and which commands do the opposite. */
export function menuState(state: State, ids: readonly number[]): MenuState {
  const { list, open, layout, accounts, isOutboxShown, canUndoSend } = state;
  const enabled: CommandName[] = ['undo', 'redo', 'delete', 'select-all'];
  enabled.push('search', 'sidebar', 'check', 'inbox', 'outbox');
  if (accounts.length > 0) enabled.push('new');
  if (canUndoSend) enabled.push('undo-send');
  const other: CommandName[] = [];
  if (!layout.isSidebarShown) other.push('sidebar');
  if (open && !isOutboxShown) {
    enabled.push('headers', 'source');
    if (open.hasAllHeaders) other.push('headers');
    if (open.isSource) other.push('source');
  }
  if (list && ids.length > 0) {
    const role = folderOf(state)?.role ?? null;
    enabled.push('read', 'flag', 'junk');
    if (!role || !notArchived.includes(role)) enabled.push('archive');
    if (accountsOf(list, ids).length === 1) enabled.push('move');
    if (role === 'trash' || role === 'junk') enabled.push('delete-forever');
    const rows = ids.flatMap((id) => list.rows.get(id) ?? []);
    if (rows.length > 0 && rows.every(({ unread }) => !unread)) other.push('read');
    if (rows.length > 0 && rows.every(({ flagged }) => flagged)) other.push('flag');
    if (role === 'junk') other.push('junk');
    const [id, another] = ids;
    if (id !== undefined && another === undefined) {
      if (isIn(state, id, 'drafts')) enabled.push('edit-draft');
      else enabled.push('reply', 'reply-all', 'forward');
      if (isIn(state, id, 'sent')) enabled.push('again');
    }
    if (ids.length === 1 && rows[0]?.sending) enabled.push('sending-history');
  }
  return { enabled, other };
}

/**
 * All that the main window knows and does, apart from drawing it. Every answer that comes late is
 * compared with what is wanted by then.
 */
export function createMailWindow(macmail: Bridge, storage: Pick<Storage, 'getItem' | 'setItem'>) {
  const use = create<State>()(() => ({
    accounts: [],
    hasNoAccounts: false,
    folders: {},
    isAvailable: true,
    isChecking: false,
    searchText: '',
    isSearchEverywhere: true,
    list: undefined,
    open: undefined,
    drafts: [],
    notice: undefined,
    problems: [],
    dialog: undefined,
    dragged: undefined,
    pointed: undefined,
    layout: readLayout(storage),
    isOutboxShown: false,
    canUndoSend: false,
  }));
  const { getState: get, setState: set } = use;

  /** What the list shows or is about to show. */
  let current: View | undefined;
  /** The folder's list while a search is shown in its place. */
  let behindSearch: MessageList | undefined;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  /** The rows that were read since the list last changed. The others may be out of date. */
  const fresh = new Set<number>();
  let areRowsRead = false;
  /** Messages in an action whose result the list does not show yet. */
  const filed = new Set<number>();
  let undoable: Done[] = [];
  /** How often the user asked for a check. */
  let checks = 0;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let openedAt = Number.NEGATIVE_INFINITY;
  let readTimer: ReturnType<typeof setTimeout> | undefined;
  /** Whether the open message has been marked as read by itself, or the user has said otherwise. */
  let isReadSettled = false;

  // Problems

  function addProblem(key: string, count: number, text: Problem['text']): void {
    const { problems } = get();
    const known = problems.find((one) => one.key === key);
    const others = problems.filter((one) => one !== known);
    set({ problems: [{ key, count: count + (known?.count ?? 0), text }, ...others] });
  }

  /** Something the user asked for did not work. */
  function tell({ code, message }: CallFailure): void {
    if (code === 'engine-stopped') {
      set({ isAvailable: false });
      addProblem(code, 1, () => 'Mail is not available right now. Try this again in a moment.');
    } else {
      addProblem(message, 1, () => message);
    }
  }

  /** Something could not be read. While mail is not available, that alone is said, and once. */
  function readingFailed(failure: CallFailure): void {
    if (failure.code === 'engine-stopped') set({ isAvailable: false });
    else tell(failure);
  }

  // Accounts and folders

  /** The statuses that were told while the accounts are read. They are newer than what is read. */
  const told = new Map<string, AccountStatus>();
  const loadAll = oneAtATime(async () => {
    told.clear();
    try {
      const read = await macmail.accounts();
      const folders = await Promise.all(
        read.map(async ({ id }) => [id, await macmail.folders(id)] as const),
      );
      const accounts = read.map((one) => ({ ...one, status: told.get(one.id) ?? one.status }));
      set({
        accounts,
        hasNoAccounts: accounts.length === 0,
        folders: Object.fromEntries(folders),
        isAvailable: true,
      });
      settleView();
    } catch (failure) {
      readingFailed(failure as CallFailure);
    }
  });

  const folderLoaders = new Map<string, () => Promise<void>>();
  function loadFolders(account: string): Promise<void> {
    let load = folderLoaders.get(account);
    if (!load) {
      load = oneAtATime(async () => {
        try {
          const folders = await macmail.folders(account);
          set(({ folders: all }) => ({ folders: { ...all, [account]: folders } }));
          settleView();
        } catch (failure) {
          readingFailed(failure as CallFailure);
        }
      });
      folderLoaders.set(account, load);
    }
    return load();
  }

  /** A draft that somebody else has thrown away is told as an event too, so nothing is read twice. */
  const loadDrafts = oneAtATime(async () => {
    try {
      set({ drafts: await macmail.drafts() });
    } catch (failure) {
      readingFailed(failure as CallFailure);
    }
  });

  /** Goes to an Inbox when no folder is open, or when the open one is gone. */
  function settleView(): void {
    const { accounts, folders } = get();
    const isThere =
      current && folders[current.account]?.some(({ path }) => path === current?.folder);
    if (isThere) return;
    const inbox = firstInbox(accounts, folders);
    if (inbox) openFolder(inbox.account, inbox.folder);
    else if (current && !accounts.some(({ id }) => id === current?.account)) closeList();
  }

  function setStatus(id: string, status: AccountStatus): void {
    told.set(id, status);
    const accounts = get().accounts.map((one) => (one.id === id ? { ...one, status } : one));
    set({ accounts });
    if (!current) settleView();
  }

  /** Asked for again while it runs, it goes on until the last check has ended. */
  async function checkNow(): Promise<void> {
    checks += 1;
    const check = checks;
    set({ isChecking: true });
    const answers = get().accounts.map(({ id }) => macmail.checkNow(id).catch(tell));
    const isDone = Promise.all([...answers, pause(checkSign.shortest)]);
    await Promise.race([isDone, pause(checkSign.longest)]);
    if (check === checks) set({ isChecking: false });
  }

  // The list

  function newView(account: string, folder: string, search?: View['search']): View {
    const view: View = {
      account,
      folder,
      search,
      refresh: oneAtATime(() => readList(view)),
      scrollTop: 0,
      first: 0,
      last: 20,
      wanted: mostFound,
    };
    return view;
  }

  function openFolder(account: string, folder: string): void {
    const isOpen = current?.account === account && current.folder === folder && !current.search;
    if (isOpen && !get().searchText) return;
    clearTimeout(searchTimer);
    behindSearch = undefined;
    const view = newView(account, folder);
    current = view;
    const list = { ...selections.nothing, view, order: [], rows: new Map(), total: 0 };
    set({ list: { ...list, isRead: false, reveal: undefined }, searchText: '' });
    selectionChanged();
    void view.refresh();
  }

  /** The user wants to see it. */
  function goToFolder(account: string, folder: string): void {
    showOutbox(false);
    openFolder(account, folder);
  }

  async function readList(view: View): Promise<void> {
    try {
      if (view.search) await readFound(view, view.search);
      else await readFolder(view);
      void readRows();
    } catch (failure) {
      if (view === current) readingFailed(failure as CallFailure);
    }
  }

  async function readFolder(view: View): Promise<void> {
    const { account, folder } = view;
    const order = await macmail.messageIds(account, folder);
    const { list } = get();
    if (view !== current || !list) return;
    // The rows in sight come together with the new order, so that none is empty for a moment.
    const top = selections.newTop(list.order, order, view.scrollTop > 0 ? view.first : -1);
    const offset = Math.max(0, top - 100);
    const limit = Math.min(1_000, view.last - view.first + 200);
    const { messages } = await macmail.page(account, folder, offset, limit);
    if (view !== current) return;
    fresh.clear();
    showList(view, order, order.length, messages, list.rows);
  }

  async function readFound(view: View, search: NonNullable<View['search']>): Promise<void> {
    const place = search.isEverywhere ? {} : { account: view.account, folder: view.folder };
    const found = new Map<number, FoundMessage>();
    let total = 0;
    for (let offset = 0; offset < view.wanted; offset += mostFound) {
      const query = { text: search.text, ...place, offset, limit: mostFound };
      const part = await macmail.search(query);
      if (view !== current) return;
      total = part.total;
      for (const message of part.messages) found.set(message.id, message);
      if (offset + mostFound >= total) break;
    }
    fresh.clear();
    showList(view, [...found.keys()], total, [...found.values()], new Map());
  }

  function showList(
    view: View,
    order: readonly number[],
    total: number,
    read: readonly MessageSummary[],
    rows: MessageList['rows'],
  ): void {
    const { list } = get();
    if (!list) return;
    if (view.search && !list.view.search) behindSearch = list;
    addRows(rows, read);
    const isRelated = !list.view.search === !view.search;
    const selection = isRelated
      ? selections.afterChange(list, list.order, order, filed)
      : selections.nothing;
    const isMovedOn = [...selection.selected].some((id) => !list.selected.has(id));
    set({
      list: {
        ...selection,
        view,
        order,
        rows,
        total,
        isRead: true,
        reveal:
          isMovedOn && selection.cursor !== undefined ? { id: selection.cursor } : list.reveal,
      },
    });
    selectionChanged();
  }

  function addRows(rows: MessageList['rows'], read: readonly MessageSummary[]): void {
    for (const message of read) {
      rows.set(message.id, message);
      fresh.add(message.id);
    }
  }

  /** The list says which rows are in sight. */
  function showRows(view: View, first: number, last: number): void {
    view.first = first;
    view.last = last;
    if (view === current) void readRows();
  }

  /** Reads the rows near those in sight, one part after the other, and always where they are now. */
  async function readRows(): Promise<void> {
    if (areRowsRead) return;
    areRowsRead = true;
    let isSecondTry = false;
    try {
      for (;;) {
        const { list } = get();
        const view = current;
        if (!list || !view || list.view !== view) return;
        if (view.search) {
          if (list.order.length < list.total && view.last > list.order.length - 100) {
            view.wanted = list.order.length * 2;
            void view.refresh();
          }
          return;
        }
        const isFresh = (id: number) => fresh.has(id);
        const part = selections.missingPart(list.order, isFresh, view.first, view.last);
        if (!part) return;
        const { messages } = await macmail.page(view.account, view.folder, part.offset, part.limit);
        if (view !== current || get().list?.order !== list.order) continue;
        addRows(list.rows, messages);
        set({ list: { ...(get().list ?? list) } });
        const isStill = selections.missingPart(list.order, isFresh, view.first, view.last, 0);
        if (isStill && isSecondTry) {
          // The order is older than the rows. An event about that is on its way, or came already.
          void view.refresh();
          return;
        }
        isSecondTry = isStill !== undefined;
      }
    } catch (failure) {
      readingFailed(failure as CallFailure);
    } finally {
      areRowsRead = false;
    }
  }

  function select(selection: selections.Selection, isRevealed = false): void {
    const { list } = get();
    if (!list) return;
    const { cursor } = selection;
    const reveal = isRevealed && cursor !== undefined ? { id: cursor } : list.reveal;
    set({ list: { ...list, ...selection, reveal } });
    selectionChanged();
  }

  async function selectAll(): Promise<void> {
    const { list } = get();
    if (list?.view.search && list.order.length < list.total) {
      list.view.wanted = list.total;
      await list.view.refresh();
    }
    const now = get().list;
    if (now && now.view === list?.view) select(selections.selectAll(now, now.order));
  }

  // Searching

  function setSearchText(searchText: string): void {
    clearTimeout(searchTimer);
    set({ searchText });
    if (searchText.trim()) showOutbox(false);
    if (searchText.trim()) searchTimer = setTimeout(startSearch, typingPause);
    else showFolderAgain();
  }

  function setSearchEverywhere(isSearchEverywhere: boolean): void {
    set({ isSearchEverywhere });
    startSearch();
  }

  function startSearch(): void {
    clearTimeout(searchTimer);
    const { list, searchText: text, isSearchEverywhere: isEverywhere } = get();
    if (!list || !text.trim()) return;
    const { account, folder } = list.view;
    current = newView(account, folder, { text, isEverywhere });
    void current.refresh();
  }

  function endSearch(): void {
    clearTimeout(searchTimer);
    set({ searchText: '' });
    showFolderAgain();
  }

  /** Gives back the list as it was, and reads what has changed in it since. */
  function showFolderAgain(): void {
    if (!current?.search) return;
    if (behindSearch) set({ list: behindSearch });
    behindSearch = undefined;
    current = get().list?.view;
    fresh.clear();
    selectionChanged();
    void current?.refresh();
  }

  function showOutbox(isOutboxShown = true): void {
    set({ isOutboxShown });
  }

  // The open message

  function selectionChanged(): void {
    const { list, open } = get();
    const [id] = list?.selected.size === 1 ? list.selected : [];
    if (open?.id === id) return;
    clearTimeout(openTimer);
    clearTimeout(readTimer);
    isReadSettled = false;
    if (id === undefined) {
      set({ open: undefined });
      return;
    }
    set({
      open: {
        id,
        summary: list?.rows.get(id),
        details: undefined,
        body: undefined,
        failure: undefined,
        hasAllHeaders: false,
        isSource: false,
        source: undefined,
      },
    });
    // Someone who holds an arrow key down wants the message they stop at, and not each one to be
    // downloaded.
    const isHurried = performance.now() - openedAt < typingPause;
    openedAt = performance.now();
    if (isHurried) openTimer = setTimeout(() => void readOpen(id), typingPause);
    else void readOpen(id);
  }

  function changeOpen(id: number, change: Partial<OpenMessage>): void {
    const { open } = get();
    if (open?.id === id) set({ open: { ...open, ...change } });
  }

  async function readOpen(id: number): Promise<void> {
    changeOpen(id, { failure: undefined });
    // When this fails, reading the message fails too and says why.
    macmail.message(id).then(
      (details) => details && changeOpen(id, { details }),
      () => {},
    );
    try {
      changeOpen(id, { body: await macmail.readMessage(id) });
    } catch (failure) {
      changeOpen(id, { failure: failure as CallFailure });
      if ((failure as CallFailure).code === 'engine-stopped') set({ isAvailable: false });
    }
  }

  function readOpenAgain(): void {
    const { open } = get();
    if (open) void readOpen(open.id);
  }

  /** To be called when the message can be seen. */
  function messageShown(id: number): void {
    clearTimeout(readTimer);
    if (isReadSettled) return;
    readTimer = setTimeout(() => {
      const { open, list } = get();
      if (open?.id !== id || isReadSettled) return;
      isReadSettled = true;
      if (!list?.rows.get(id)?.unread) return;
      void inOrder(async () => {
        for (const { account, folder, ids } of byPlace([id])) {
          // It is tried again when the message is opened again, so a failure needs no words.
          await macmail.act(account, folder, ids, { type: 'read' }).catch(() => {});
        }
      });
    }, readAfter);
  }

  function toggleHeaders(): void {
    const { open } = get();
    if (open) changeOpen(open.id, { hasAllHeaders: !open.hasAllHeaders });
  }

  async function toggleSource(): Promise<void> {
    const { open } = get();
    if (!open) return;
    changeOpen(open.id, { isSource: !open.isSource });
    if (open.isSource || open.source !== undefined) return;
    try {
      changeOpen(open.id, { source: await macmail.source(open.id) });
    } catch (failure) {
      changeOpen(open.id, { isSource: false });
      tell(failure as CallFailure);
    }
  }

  // Filing

  let last: Promise<void> = Promise.resolve();
  /**
   * One thing after the other, each with the selection that the one before has left. Two quick
   * presses of the Delete key are for two messages.
   */
  function inOrder(work: () => Promise<void>): Promise<void> {
    last = last.then(work);
    return last;
  }

  /** The messages by the folder to file them from. */
  function byPlace(ids: readonly number[]): { account: string; folder: string; ids: number[] }[] {
    const { list, folders } = get();
    if (!list) return [];
    const { account, folder, search } = list.view;
    if (!search?.isEverywhere) return [{ account, folder, ids: [...ids] }];
    const places = new Map<string, { account: string; folder: string; ids: number[] }>();
    for (const id of ids) {
      const found = list.rows.get(id) as FoundMessage | undefined;
      if (!found) continue;
      const from = placeOf(found.folders, folders[found.account] ?? []);
      const key = `${found.account}\n${from}`;
      const place = places.get(key) ?? { account: found.account, folder: from, ids: [] };
      place.ids.push(id);
      places.set(key, place);
    }
    return [...places.values()];
  }

  function askForArchive(account: string): Promise<boolean> {
    return new Promise((resolve) => {
      const show = (isBusy: boolean, error: string) =>
        set({ dialog: { kind: 'create-archive', account, isBusy, error, answer } });
      let isOver = false;
      const end = (isCreated: boolean) => {
        if (isOver) return;
        isOver = true;
        set({ dialog: undefined });
        resolve(isCreated);
      };
      const answer = (isYes: boolean) => {
        if (!isYes) {
          end(false);
          return;
        }
        show(true, '');
        macmail.createFolder(account, 'Archive').then(
          () => end(true),
          ({ message }: CallFailure) => {
            if (!isOver) show(false, message);
          },
        );
      };
      show(false, '');
    });
  }

  function askBeforeDeleting(count: number): Promise<boolean> {
    return new Promise((resolve) => {
      const answer = (isYes: boolean) => {
        set({ dialog: undefined });
        resolve(isYes);
      };
      set({ dialog: { kind: 'delete-forever', count, answer } });
    });
  }

  function sayDeletingIsOff(): void {
    const answer = (isYes: boolean) => {
      set({ dialog: undefined });
      if (isYes) openSettings();
    };
    set({ dialog: { kind: 'deleting-forever-off', answer } });
  }

  /** Undefined when the user did not want the folder that is missing. */
  async function act(
    account: string,
    folder: string,
    ids: number[],
    action: MailAction,
  ): Promise<string | undefined> {
    try {
      return await macmail.act(account, folder, ids, action);
    } catch (failure) {
      const { code, role } = failure as CallFailure;
      if (code !== 'missing-folder' || role !== 'archive') throw failure;
      if (!(await askForArchive(account))) return undefined;
      return macmail.act(account, folder, ids, action);
    }
  }

  async function file(action: MailAction, ids: readonly number[]): Promise<void> {
    if (ids.length === 0) return;
    const { open, folders } = get();
    const view = current;
    if (action.type === 'delete-forever') {
      if (!(await askBeforeDeleting(ids.length)) || view !== current) return;
    }
    if (action.type === 'unread' && open && ids.includes(open.id)) isReadSettled = true;
    for (const id of ids) filed.add(id);
    const done: Done = { ids: [], messages: [], text: '' };
    let to = '';
    try {
      for (const place of byPlace(ids)) {
        const { account, folder } = place;
        if (action.type === 'move') {
          const target = folders[account]?.find(({ path }) => path === action.to);
          to = target ? folderName(target) : action.to;
        }
        for (let from = 0; from < place.ids.length; from += mostActedOn) {
          const some = place.ids.slice(from, from + mostActedOn);
          const undoId = await act(account, folder, some, action);
          if (undoId === undefined) break;
          done.ids.push(undoId);
          done.messages = [...done.messages, ...some];
        }
      }
    } catch (failure) {
      if ((failure as CallFailure).code === 'deleting-forever-off') sayDeletingIsOff();
      else tell(failure as CallFailure);
    }
    if (done.ids.length > 0) {
      done.text = whatWasDone(action.type, done.messages.length, to);
      const canUndo = action.type !== 'delete-forever';
      if (canUndo) undoable.push(done);
      set({ notice: { text: done.text, canUndo } });
    }
    await view?.refresh();
    for (const id of ids) filed.delete(id);
  }

  async function undo(): Promise<void> {
    const done = undoable.pop();
    if (!done) return;
    const before = new Set(get().list?.order);
    let isUndone = false;
    try {
      for (const id of done.ids.toReversed()) isUndone = (await macmail.undo(id)) || isUndone;
    } catch (failure) {
      tell(failure as CallFailure);
      return;
    }
    const text = isUndone
      ? `Undone: ${done.text.charAt(0).toLowerCase()}${done.text.slice(1)}`
      : 'This can no longer be undone.';
    set({ notice: { text, canUndo: false } });
    await current?.refresh();
    // What came back is selected again, as it was before.
    const { list } = get();
    const there = new Set(list?.order);
    const back = done.messages.filter((id) => there.has(id) && !before.has(id));
    const [first] = back;
    if (first !== undefined) {
      select({ selected: new Set(back), anchor: first, cursor: first }, true);
    }
  }

  /** Does what a menu, a button or a key asks for, with the selected messages or with others. */
  async function carryOut(name: CommandName, chosen?: readonly number[]): Promise<void> {
    if (get().dialog) return;
    switch (name) {
      case 'sidebar':
        return setLayout({ isSidebarShown: !get().layout.isSidebarShown });
      case 'headers':
        return get().isOutboxShown ? undefined : toggleHeaders();
      case 'source':
        return get().isOutboxShown ? undefined : toggleSource();
      case 'check':
        void checkNow();
        return;
      case 'inbox':
        return openInbox();
      case 'new':
        return writeNew();
      case 'outbox':
        return showOutbox();
      default:
        return inOrder(() => carryOutInOrder(name, chosen ?? selectedIds(get())));
    }
  }

  async function carryOutInOrder(name: CommandName, ids: readonly number[]): Promise<void> {
    const state = get();
    const { enabled, other } = menuState(state, ids);
    if (!enabled.includes(name)) return;
    const isOther = other.includes(name);
    switch (name) {
      case 'undo':
        return undo();
      case 'select-all':
        return state.isOutboxShown ? undefined : selectAll();
      case 'read':
        return file({ type: isOther ? 'unread' : 'read' }, ids);
      case 'flag':
        return file({ type: isOther ? 'unflag' : 'flag' }, ids);
      case 'junk':
        return file({ type: isOther ? 'not-junk' : 'junk' }, ids);
      case 'archive':
        return file({ type: 'archive' }, ids);
      case 'delete': {
        const isInTrash = folderOf(state)?.role === 'trash';
        return file({ type: isInTrash ? 'delete-forever' : 'trash' }, ids);
      }
      case 'delete-forever':
        return file({ type: 'delete-forever' }, ids);
      case 'reply':
      case 'reply-all':
      case 'forward':
      case 'again':
      case 'edit-draft':
        return write(name, ids[0]);
      case 'sending-history': {
        const sending = ids.flatMap((id) => state.list?.rows.get(id)?.sending ?? [])[0];
        if (sending) set({ dialog: { kind: 'sending-history', id: sending.id } });
        return;
      }
      case 'move': {
        const [account] = state.list ? accountsOf(state.list, ids) : [];
        if (account !== undefined) set({ dialog: { kind: 'move', account, ids } });
      }
    }
  }

  /** Opens a window for writing. */
  async function write(name: AnswerKind | 'edit-draft', id: number | undefined): Promise<void> {
    if (id === undefined) return;
    try {
      if (name === 'edit-draft') await macmail.editMessage(id);
      else await macmail.answerMessage(name, id);
    } catch (failure) {
      tell(failure as CallFailure);
    }
  }

  /** From the account that is shown. Where there is none, the settings say which. */
  function writeNew(): void {
    const { accounts, list } = get();
    const account = accounts.find(({ id }) => id === list?.view.account);
    macmail.newMessage(account?.id ?? null).catch(tell);
  }

  function openInbox(): void {
    const { accounts, folders, list } = get();
    const account = accounts.find(({ id }) => id === list?.view.account);
    const inbox = account && firstInbox([account], folders);
    if (inbox) goToFolder(inbox.account, inbox.folder);
  }

  /** Into the flagged messages goes what gets a flag, and it stays where it is too. */
  function moveInto({ path, role }: MailFolder, ids: readonly number[]): Promise<void> {
    set({ dialog: undefined, dragged: undefined });
    return inOrder(() =>
      file(role === 'flagged' ? { type: 'flag' } : { type: 'move', to: path }, ids),
    );
  }

  /** Opens the menu of a message, for all that are selected or for this one alone. */
  async function openMenu(id: number): Promise<void> {
    const { list } = get();
    const ids = list?.selected.has(id) ? [...list.selected] : [id];
    set({ pointed: id });
    try {
      const name = await macmail.openMessageMenu(menuState(get(), ids));
      if (name && get().list?.view === list?.view) void carryOut(name, ids);
    } catch (failure) {
      tell(failure as CallFailure);
    } finally {
      set({ pointed: undefined });
    }
  }

  /** The dragged messages are the selected ones, or one that is not among them. */
  function startDragging(id: number): number {
    const { list } = get();
    const ids = list?.selected.has(id) ? [...list.selected] : [id];
    const accounts = list ? accountsOf(list, ids) : [];
    const [account] = accounts;
    // Messages of two accounts have no folder in common.
    if (account !== undefined && accounts.length === 1) set({ dragged: { account, ids } });
    return ids.length;
  }

  // The window

  /** At the password of an account when one is given. */
  function openSettings(account: string | null = null): void {
    macmail.openSettings(account).catch(tell);
  }

  function setLayout(change: Partial<Layout>): void {
    const layout = { ...get().layout, ...change };
    set({ layout });
    saveLayout(storage, layout);
  }

  function heard(event: MailEvent): void {
    if (event.type === 'status') setStatus(event.account, event.status);
    if (event.type === 'changed') {
      void loadFolders(event.account);
      if (current && isTouched(current, event)) void current.refresh();
    }
    if (event.type === 'change-failed') {
      const { account, action, reason, messages } = event;
      const name = accountName(get().accounts, account);
      addProblem(`${account} ${action} ${reason}`, messages.length, (count) =>
        whatFailed({ action, reason }, count, name),
      );
    }
    if (event.type === 'draft') void loadDrafts();
    if (event.type === 'everything-changed') {
      undoable = [];
      if (event.sameIds) void readAllAgain();
      else beginAgain();
    }
  }

  async function readAllAgain(): Promise<void> {
    set(({ notice }) => ({ notice: notice && { ...notice, canUndo: false } }));
    void loadDrafts();
    await loadAll();
    void current?.refresh();
    const { open } = get();
    if (open && !open.body) void readOpen(open.id);
  }

  function beginAgain(): void {
    // A question is about messages whose ids now stand for others.
    const { dialog } = get();
    if (dialog && 'answer' in dialog) dialog.answer(false);
    set({ dialog: undefined, notice: undefined, problems: [], dragged: undefined });
    showOutbox(false);
    closeList();
    void loadAll();
    void loadDrafts();
  }

  function closeList(): void {
    clearTimeout(searchTimer);
    current = undefined;
    behindSearch = undefined;
    fresh.clear();
    set({ list: undefined, searchText: '' });
    selectionChanged();
  }

  /** Returns a function that stops listening. */
  function start(): () => void {
    let told = '';
    const tellMenu = () => {
      const state = menuState(get(), selectedIds(get()));
      const text = JSON.stringify(state);
      if (text === told) return;
      told = text;
      macmail.setMenuState(state).catch(() => {});
    };
    const stops = [macmail.onMailEvent(heard), use.subscribe(tellMenu)];
    tellMenu();
    void loadAll();
    void loadDrafts();
    return () => {
      for (const stop of stops) stop();
    };
  }

  return {
    use,
    macmail,
    start,
    openFolder: goToFolder,
    showOutbox,
    say: (text: string) => set({ notice: { text, canUndo: false } }),
    showRows,
    select,
    setSearchText,
    setSearchEverywhere,
    endSearch,
    messageShown,
    readOpenAgain,
    tell,
    carryOut,
    moveInto,
    openMenu,
    startDragging,
    stopDragging: () => set({ dragged: undefined }),
    setLayout,
    openSettings,
    editDraft: (id: number) => void macmail.editDraft(id).catch(tell),
    networkReturned: () => void macmail.networkReturned().catch(() => {}),
    dismissNotice: () => set({ notice: undefined }),
    dismissProblem: (key: string) =>
      set(({ problems }) => ({ problems: problems.filter((one) => one.key !== key) })),
    dismissAllProblems: () => set({ problems: [] }),
    closeDialog: () => set({ dialog: undefined }),
  };
}
