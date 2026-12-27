import { create } from 'zustand';
import type { Bridge } from '../shared/bridge.ts';
import type { CallFailure } from '../shared/callError.ts';
import type { CommandName, MenuState } from '../shared/commands.ts';
import type { AnswerKind, DraftSummary } from '../shared/drafts.ts';
import {
  allAccounts,
  type ConversationMessage,
  type FilingPlace,
  type ListFilter,
  type ListQuery,
  type ListRow,
  listFilters,
  type Mailbox,
} from '../shared/lists.ts';
import type {
  Account,
  AccountStatus,
  ChangedEvent,
  FolderRole,
  MailAction,
  MailEvent,
  MailFolder,
  NewMailTarget,
} from '../shared/mail.ts';
import type { OutboxMessage } from '../shared/outbox.ts';
import type { ReadingSettings } from '../shared/settings.ts';
import {
  createFolderActions,
  type FolderDialog,
  type FolderTarget,
  folderMenuState,
  isFolderCommand,
} from './folderActions.ts';
import { combinedFolder, folderName } from './folders.ts';
import {
  type Layout,
  readLayout,
  saveLayout,
  type ZoomCommand,
  zoomCommands,
  zoomsFrom,
} from './layout.ts';
import { followRows, type ListRows, messagesOf, noRows, rowFinder, toRows } from './listRows.ts';
import { messageToPrint, printOpenMessage } from './printing.ts';
import { createReading, type OpenMessage, type Thread } from './reading.ts';
import * as selections from './selection.ts';
import { accountName, whatFailed, whatWasDone } from './words.ts';

export type { OpenMessage, Thread } from './reading.ts';

/** One folder that was opened, or one search. Going to another makes a new one. */
export interface View {
  /** Or `allAccounts`, and then the folder is one of `combinedRoles`. */
  account: string;
  folder: string;
  /** What was typed. The folder is then the one that was open before. */
  search: { text: string; isEverywhere: boolean } | undefined;
  filters: readonly ListFilter[];
  /** Messages that no longer pass the filters, and stay until the list is left. */
  kept: readonly number[];
  /** What the servers have found for this search. */
  found: readonly number[];
  /** Reads it again. Never rejects. */
  refresh: () => Promise<void>;
  /** The list writes down here what it shows, without drawing anything anew. */
  scrollTop: number;
  first: number;
  last: number;
}

/** `order` and `members` have every message, also those whose rows are not read yet. */
export interface MessageList extends selections.Selection, ListRows {
  view: View;
  /** Grows while the user scrolls. A new `MessageList` says that something in it is new. */
  rows: Map<number, ListRow>;
  isRead: boolean;
  /** To be brought into sight, once for each object. */
  reveal: { id: number } | undefined;
}

/** A search on the servers, after the one in the downloaded mail. */
export interface ServerSearch {
  view: View;
  /** Tells this search from another one for the same view. */
  run: object;
  isRunning: boolean;
  count: number;
  /** The accounts that had more than was fetched. */
  cut: readonly string[];
  failures: readonly { account: string; reason: string }[];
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
  | { kind: 'move'; account: string; places: readonly FilingPlace[] }
  | FolderDialog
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

export interface State extends ReadingSettings {
  /** The system asks for dark windows. */
  isDark: boolean;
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
  /** The message in the pane, or of a conversation the one that commands for one message mean. */
  open: OpenMessage | undefined;
  /** The conversation in the pane. */
  thread: Thread | undefined;
  serverSearch: ServerSearch | undefined;
  /** How many messages of all accounts are flagged. */
  flaggedCount: number;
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

/** How long to wait for the next letter before searching. */
const typingPause = 150;
/** What one call takes. */
const mostActedOn = 10_000;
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
export function isTouched(
  { account, folder, search }: Pick<View, 'account' | 'folder' | 'search'>,
  event: ChangedEvent,
  folders: State['folders'] = {},
) {
  if (search?.isEverywhere) return true;
  if (account !== allAccounts) return event.account === account && event.folders.includes(folder);
  // A flagged message can be in any folder.
  const own = folders[event.account]?.find(({ role }) => role === folder);
  return folder === 'flagged' || !own || event.folders.includes(own.path);
}

/** What a command is for. While the Outbox is shown, nobody sees what is selected in the list. */
export const selectedIds = ({ list, isOutboxShown }: Pick<State, 'list' | 'isOutboxShown'>) =>
  isOutboxShown ? [] : [...(list?.selected ?? [])];

/**
 * The folder all listed messages are in, or what stands for it in a mailbox of all accounts.
 * Undefined for a search in every folder.
 */
export function folderOf({
  list,
  folders,
  flaggedCount,
}: Pick<State, 'list' | 'folders' | 'flaggedCount'>): MailFolder | undefined {
  if (!list || list.view.search?.isEverywhere) return undefined;
  const { account, folder } = list.view;
  if (account === allAccounts) return combinedFolder(folder, folders, flaggedCount);
  return folders[account]?.find(({ path }) => path === folder);
}

const mailboxOf = ({ account, folder, search }: View): Mailbox => ({
  ...{ account, folder, isEverywhere: search?.isEverywhere === true },
});

/** Whether the rows can be from different folders, so that each has to say where it is. */
export const isMixed = ({ search, account, folder }: View) =>
  search !== undefined || (account === allAccounts && folder === 'flagged');

/** Whether each row says of which account it is, or in which folder. */
export const saysPlace = (view: View) => isMixed(view) || view.account === allAccounts;

/** The drafts of the shown folder that are only on this computer, so that no list has them. */
export function draftsOnlyHere(state: Pick<State, 'list' | 'folders' | 'drafts' | 'flaggedCount'>) {
  const { list, drafts } = state;
  if (!list || list.view.search || list.view.filters.length > 0) return [];
  if (folderOf(state)?.role !== 'drafts') return [];
  return drafts.filter(
    ({ account, isCopied, isInFolder }) =>
      [account, allAccounts].includes(list.view.account) && !isCopied && !isInFolder,
  );
}

/** Whether a message is in the folder for this. In a mixed list it can be in several. */
function isIn(state: State, id: number, role: FolderRole): boolean {
  const { list, folders } = state;
  if (!list || !isMixed(list.view)) return folderOf(state)?.role === role;
  const row = list.rows.get(id);
  const path = row && folders[row.account]?.find((one) => one.role === role)?.path;
  return path !== undefined && row?.folders.includes(path) === true;
}

/** The menu items that filter the list. */
const filterCommands = {
  'only-unread': 'unread',
  'only-flagged': 'flagged',
  'only-attachments': 'attachments',
} as const satisfies Partial<Record<CommandName, ListFilter>>;

const isFilterCommand = (name: CommandName): name is keyof typeof filterCommands =>
  name in filterCommands;

/** Archiving leaves these alone, or means nothing there. */
const notArchived: readonly FolderRole[] = ['archive', 'drafts', 'sent', 'junk', 'trash'];

/** Plain text has no colors of its own, and in a light window every message is on white. */
const hasBothBackgrounds = ({ isDark }: State, open: OpenMessage | undefined) =>
  isDark && typeof open?.body?.html === 'string';

/** What can be done with these rows now, and which commands do the opposite. */
export function menuState(state: State, ids: readonly number[]): MenuState {
  const { list, open, layout, accounts, isOutboxShown, canUndoSend } = state;
  const enabled: CommandName[] = ['undo', 'redo', 'delete', 'select-all'];
  enabled.push('search', 'sidebar', 'check', 'inbox', 'outbox');
  if (accounts.length > 0) enabled.push('new');
  if (canUndoSend) enabled.push('undo-send');
  if (!isOutboxShown) enabled.push(...zoomCommands(layout.zoom));
  if (messageToPrint(state)) enabled.push('print');
  const other: CommandName[] = [];
  if (!layout.isSidebarShown) other.push('sidebar');
  if (list && !isOutboxShown) {
    const { account } = list.view;
    const target = account === allAccounts ? undefined : folderOf(state);
    enabled.push('organize', 'only-unread', 'only-flagged', 'only-attachments');
    enabled.push('empty-trash', 'empty-junk');
    enabled.push(
      ...folderMenuState(state.folders, { account, folder: target }).enabled.filter(
        (name) => !enabled.includes(name),
      ),
    );
    if (state.isByConversation) other.push('organize');
    for (const [name, filter] of Object.entries(filterCommands)) {
      if (list.view.filters.includes(filter)) other.push(name as keyof typeof filterCommands);
    }
  }
  if (open && !isOutboxShown) {
    enabled.push('headers', 'source');
    if (open.hasAllHeaders) other.push('headers');
    if (open.isSource) other.push('source');
    if (hasBothBackgrounds(state, open)) enabled.push('light-background');
    if (open.isOnLight) other.push('light-background');
  }
  if (list && ids.length > 0) {
    const role = folderOf(state)?.role ?? null;
    enabled.push('read', 'flag', 'junk', 'move');
    if (!role || !notArchived.includes(role)) enabled.push('archive');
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

/** The same for one message of the conversation in the pane. */
export function paneMenuState(state: State, message: ConversationMessage): MenuState {
  const { folders, thread } = state;
  const { id, account, folder, unread, flagged } = message;
  const role = folders[account]?.find(({ path }) => path === folder)?.role ?? null;
  const enabled: CommandName[] = ['read', 'flag', 'junk', 'move', 'delete', 'headers', 'source'];
  if (role === 'drafts') enabled.push('edit-draft');
  else enabled.push('reply', 'reply-all', 'forward');
  if (role === 'sent') enabled.push('again');
  if (!role || !notArchived.includes(role)) enabled.push('archive');
  if (role === 'trash' || role === 'junk') enabled.push('delete-forever');
  const open = thread?.opened.get(id);
  const other: CommandName[] = [];
  if (!unread) other.push('read');
  if (flagged) other.push('flag');
  if (role === 'junk') other.push('junk');
  if (open?.hasAllHeaders) other.push('headers');
  if (open?.isSource) other.push('source');
  if (hasBothBackgrounds(state, open)) enabled.push('light-background');
  if (open?.isOnLight) other.push('light-background');
  return { enabled, other };
}

/**
 * All that the main window knows and does, apart from drawing it. Every answer that comes late is
 * compared with what is wanted by then.
 */
export function createMailWindow(macmail: Bridge, storage: Pick<Storage, 'getItem' | 'setItem'>) {
  const use = create<State>()(() => ({
    isDark: false,
    accounts: [],
    hasNoAccounts: false,
    folders: {},
    isAvailable: true,
    isChecking: false,
    searchText: '',
    isSearchEverywhere: true,
    list: undefined,
    open: undefined,
    thread: undefined,
    serverSearch: undefined,
    flaggedCount: 0,
    drafts: [],
    notice: undefined,
    problems: [],
    dialog: undefined,
    dragged: undefined,
    pointed: undefined,
    layout: readLayout(storage),
    ...{ isByConversation: true, marksRead: 'after-a-second' as const },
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
  /** Changes of the settings from here that are not saved yet. */
  let unsaved = 0;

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
      // Otherwise the first list would be the wrong one for a moment.
      await hasSettings;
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
      void loadFlaggedCount();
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

  const loadFlaggedCount = oneAtATime(async () => {
    try {
      set({ flaggedCount: await macmail.countFlagged() });
    } catch {
      // The list says why, which is read at the same time.
    }
  });

  /** A draft that somebody else has thrown away is told as an event too, so nothing is read twice. */
  const loadDrafts = oneAtATime(async () => {
    try {
      set({ drafts: await macmail.drafts() });
    } catch (failure) {
      readingFailed(failure as CallFailure);
    }
  });

  /**
   * Goes to all Inboxes when nothing is open. When the open folder is gone, the Inbox of its account
   * comes first.
   */
  function settleView(): void {
    const { accounts, folders } = get();
    if (accounts.length === 0) closeList();
    else if (!current) openFolder(allAccounts, 'inbox');
    else {
      const { account, folder } = current;
      const isThere = folders[account]?.some(({ path }) => path === folder);
      if (account === allAccounts || isThere) return;
      const inbox = folders[account]?.find(({ role }) => role === 'inbox');
      if (inbox) openFolder(account, inbox.path);
      else openFolder(allAccounts, 'inbox');
    }
  }

  function setStatus(id: string, status: AccountStatus): void {
    told.set(id, status);
    const accounts = get().accounts.map((one) => (one.id === id ? { ...one, status } : one));
    set({ accounts });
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

  function newView(
    place: Pick<View, 'account' | 'folder'>,
    more: Partial<Pick<View, 'search' | 'filters' | 'found'>> = {},
  ): View {
    const { account, folder } = place;
    const view: View = {
      ...{ account, folder, search: undefined, filters: [], found: [] },
      ...more,
      kept: [],
      refresh: oneAtATime(() => readList(view)),
      ...{ scrollTop: 0, first: 0, last: 20 },
    };
    return view;
  }

  function openFolder(account: string, folder: string): void {
    const isOpen = current?.account === account && current.folder === folder && !current.search;
    if (isOpen && !get().searchText) return;
    clearTimeout(searchTimer);
    stopServerSearch();
    behindSearch = undefined;
    const view = newView({ account, folder });
    current = view;
    const list = { ...selections.nothing, ...noRows, view, rows: new Map() };
    set({ list: { ...list, isRead: false, reveal: undefined }, searchText: '' });
    reading.selectionChanged();
    void view.refresh();
  }

  /** The user wants to see it. */
  function goToFolder(account: string, folder: string): void {
    showOutbox(false);
    openFolder(account, folder);
  }

  async function readList(view: View): Promise<void> {
    try {
      const rows = await readOrder(view);
      const { list } = get();
      if (view !== current || !list) return;
      // The rows in sight come together with the new order, so that none is empty for a moment.
      const top = selections.newTop(list.order, rows.order, view.scrollTop > 0 ? view.first : -1);
      const from = Math.max(0, top - 100);
      const read = await rowsOf(rows, from, Math.min(1_000, view.last - view.first + 200));
      if (view !== current) return;
      fresh.clear();
      showList(view, rows, read);
      void reading.refresh();
      void readRows();
    } catch (failure) {
      if (view === current) readingFailed(failure as CallFailure);
    }
  }

  async function readOrder(view: View): Promise<ListRows> {
    const { search, filters } = view;
    const text = search?.text ?? null;
    const { isByConversation } = get();
    const read = async () => {
      const lists = { filters: [...filters], kept: [...view.kept], found: [...view.found] };
      const query: ListQuery = { ...mailboxOf(view), text, isByConversation, ...lists };
      return toRows(await macmail.list(query));
    };
    const rows = await read();
    const { list } = get();
    if (filters.length === 0 || list?.view !== view) return rows;
    // What the user has just read must not jump away from under the pointer.
    const there = new Set(messagesOf(rows, rows.order));
    const gone = messagesOf(list, list.order).filter((id) => !there.has(id));
    if (gone.length === 0) return rows;
    view.kept = [...new Set([...view.kept, ...gone])];
    const withKept = await read();
    const still = new Set(messagesOf(withKept, withKept.order));
    view.kept = view.kept.filter((id) => still.has(id));
    return withKept;
  }

  const rowsOf = (rows: Pick<ListRows, 'order' | 'members'>, from: number, count: number) =>
    macmail.rows(
      rows.order.slice(from, from + count).map((key) => [...(rows.members.get(key) ?? [key])]),
    );

  function showList(view: View, after: ListRows, read: readonly ListRow[]): void {
    const { list } = get();
    if (!list) return;
    if (view.search && !list.view.search) behindSearch = list;
    const rows = list.view === view ? list.rows : new Map<number, ListRow>();
    addRows(rows, read);
    const isRelated = !list.view.search === !view.search;
    const selection = isRelated
      ? selections.afterChange(followRows(list, list, after), list.order, after.order, filed)
      : selections.nothing;
    const isMovedOn = [...selection.selected].some((id) => !list.selected.has(id));
    set({
      list: {
        ...selection,
        ...after,
        view,
        rows,
        isRead: true,
        reveal:
          isMovedOn && selection.cursor !== undefined ? { id: selection.cursor } : list.reveal,
      },
    });
    reading.selectionChanged();
  }

  function addRows(rows: MessageList['rows'], read: readonly ListRow[]): void {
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
        const isFresh = (id: number) => fresh.has(id);
        const part = selections.missingPart(list.order, isFresh, view.first, view.last);
        if (!part) return;
        const read = await rowsOf(list, part.offset, part.limit);
        if (view !== current || get().list?.order !== list.order) continue;
        addRows(list.rows, read);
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
    reading.selectionChanged();
  }

  function selectAll(): void {
    const { list } = get();
    if (list) select(selections.selectAll(list, list.order));
  }

  /** Turns a filter on or off. */
  function filterBy(filter: ListFilter): Promise<void> {
    const filters = current?.filters ?? [];
    const isOn = filters.includes(filter);
    return setFilters(
      listFilters.filter((one) => (one === filter ? !isOn : filters.includes(one))),
    );
  }

  /** The list stays as it is until the new one is read. */
  async function setFilters(filters: readonly ListFilter[]): Promise<void> {
    if (!current) return;
    const { search, found } = current;
    const before = current;
    current = newView(current, { search, found, filters });
    const view = current;
    set(({ serverSearch }) => ({
      serverSearch: serverSearch?.view === before ? { ...serverSearch, view } : serverSearch,
    }));
    await view.refresh();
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
    const { searchText: text, isSearchEverywhere: isEverywhere } = get();
    if (!current || !text.trim()) return;
    stopServerSearch();
    current = newView(current, { search: { text, isEverywhere }, filters: current.filters });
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
    stopServerSearch();
    const { filters } = current;
    if (behindSearch) set({ list: behindSearch });
    behindSearch = undefined;
    current = get().list?.view;
    fresh.clear();
    reading.selectionChanged();
    if (current && current.filters.join() !== filters.join()) void setFilters(filters);
    else void current?.refresh();
  }

  /** Asks the servers for what the search here did not find. */
  async function searchServers(): Promise<void> {
    const asked = current;
    if (!asked?.search) return;
    const run = {};
    const begun = { run, isRunning: true, count: 0, cut: [], failures: [] };
    set({ serverSearch: { ...begun, view: asked } });
    try {
      const answer = await macmail.searchServers(mailboxOf(asked), asked.search.text);
      const { serverSearch } = get();
      if (serverSearch?.run !== run) return;
      // Another filter has made another view of the same search.
      const { view } = serverSearch;
      const { found, cut, failures } = answer;
      view.found = [...new Set([...view.found, ...found])];
      set({
        serverSearch: { ...serverSearch, isRunning: false, count: found.length, cut, failures },
      });
      await view.refresh();
    } catch (failure) {
      if (get().serverSearch?.run !== run) return;
      set({ serverSearch: undefined });
      tell(failure as CallFailure);
    }
  }

  /** What was found until now joins the list, when the user says so and stays in the search. */
  function haltServerSearch(): void {
    macmail.stopServerSearch().catch(() => {});
  }

  /** The answer has no list to go to any more. */
  function stopServerSearch(): void {
    if (get().serverSearch?.isRunning) haltServerSearch();
    set({ serverSearch: undefined });
  }

  function showOutbox(isOutboxShown = true): void {
    set({ isOutboxShown });
  }

  const reading = createReading({
    macmail,
    store: use,
    mailbox: () => {
      const view = get().list?.view;
      return view && mailboxOf(view);
    },
    tell,
    markRead: (id) => {
      void inOrder(async () => {
        // It is tried again when the message is opened again, so a failure needs no words.
        const places = await placesOf([id]).catch(() => []);
        for (const { account, folder, ids } of places) {
          await macmail.act(account, folder, ids, { type: 'read' }).catch(() => {});
        }
      });
    },
  });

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

  /** The messages by the folder to file them from. One in the pane says itself where it is. */
  async function placesOf(ids: readonly number[]): Promise<FilingPlace[]> {
    const { list, thread } = get();
    if (!list) return [];
    const mailbox = mailboxOf(list.view);
    const { account, folder, isEverywhere } = mailbox;
    const [only] = ids;
    const inPane = ids.length === 1 && thread?.messages.find(({ id }) => id === only);
    if (inPane) return [placeOf(inPane)];
    if (account !== allAccounts && !isEverywhere) return [{ account, folder, ids: [...ids] }];
    return macmail.placesToFile(mailbox, [...ids]);
  }

  const placeOf = ({ id, account, folder }: ConversationMessage): FilingPlace => ({
    ...{ account, folder, ids: [id] },
  });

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
    try {
      const view = current;
      const places = await placesOf(ids);
      if (action.type === 'delete-forever') {
        if (!(await askBeforeDeleting(ids.length)) || view !== current) return;
      }
      await fileAt(action, places);
    } catch (failure) {
      tell(failure as CallFailure);
    }
  }

  async function fileAt(action: MailAction, places: readonly FilingPlace[]): Promise<void> {
    const { folders } = get();
    const view = current;
    const ids = places.flatMap((place) => place.ids);
    if (action.type === 'unread') reading.settle(ids);
    for (const id of ids) filed.add(id);
    const done: Done = { ids: [], messages: [], text: '' };
    let to = '';
    try {
      for (const place of places) {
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
    const before = rowFinder(get().list ?? noRows);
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
    const rowWith = rowFinder(get().list ?? noRows);
    const isBack = (id: number) => before(id) === undefined;
    const back = done.messages.filter(isBack).flatMap((id) => rowWith(id) ?? []);
    const [first] = back;
    if (first !== undefined) {
      select({ selected: new Set(back), anchor: first, cursor: first }, true);
    }
  }

  /** Does what a menu, a button or a key asks for, with the selected rows or with others. */
  async function carryOut(name: CommandName, chosen?: readonly number[]): Promise<void> {
    if (get().dialog) return;
    switch (name) {
      case 'sidebar':
        return setLayout({ isSidebarShown: !get().layout.isSidebarShown });
      case 'headers':
        return get().isOutboxShown ? undefined : reading.toggleHeaders();
      case 'source':
        return get().isOutboxShown ? undefined : reading.toggleSource();
      case 'light-background':
        return get().isOutboxShown ? undefined : reading.toggleBackground();
      case 'check':
        void checkNow();
        return;
      case 'inbox':
        return openInbox();
      case 'new':
        return writeNew();
      case 'outbox':
        return showOutbox();
      case 'organize':
        return organize(!get().isByConversation);
      case 'bigger':
      case 'smaller':
      case 'normal-size':
        return zoomTo(name);
      case 'print': {
        const wanted = messageToPrint(get());
        return wanted && printOpenMessage(macmail, wanted, tell);
      }
      default:
        if (isFilterCommand(name)) return filterBy(filterCommands[name]);
        if (isFolderCommand(name)) return folderActions.carryOut(name, folderTarget());
        return inOrder(() => carryOutInOrder(name, chosen ?? selectedIds(get())));
    }
  }

  /** The folder that is shown. */
  function folderTarget(): FolderTarget {
    const { list } = get();
    const isCombined = !list || list.view.account === allAccounts;
    const account = isCombined ? allAccounts : list.view.account;
    return { account, folder: isCombined ? undefined : folderOf(get()) };
  }

  async function carryOutInOrder(name: CommandName, rows: readonly number[]): Promise<void> {
    const state = get();
    const { enabled, other } = menuState(state, rows);
    const ids = messagesOf(state.list ?? noRows, rows);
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
        return write(name, await reading.answered(rows[0] ?? 0));
      case 'again':
      case 'edit-draft':
        return write(name, rows[0] ?? 0);
      case 'sending-history': {
        const sending = rows.flatMap((id) => state.list?.rows.get(id)?.sending ?? [])[0];
        if (sending) set({ dialog: { kind: 'sending-history', id: sending.id } });
        return;
      }
      case 'move':
        return askWhereTo(ids);
    }
  }

  async function askWhereTo(ids: readonly number[]): Promise<void> {
    try {
      const places = await placesOf(ids);
      const [first] = places;
      if (first && areOfOneAccount(places)) {
        set({ dialog: { kind: 'move', account: first.account, places } });
      }
    } catch (failure) {
      tell(failure as CallFailure);
    }
  }

  /** Says so when they are not. */
  function areOfOneAccount(places: readonly FilingPlace[], account = places[0]?.account): boolean {
    const isOne = places.every((place) => place.account === account);
    if (!isOne) {
      const text =
        'These messages are of more than one account. Choose messages of one account to move them.';
      addProblem(text, 1, () => text);
    }
    return isOne;
  }

  /**
   * Does something with one message of the conversation in the pane, and leaves the others alone,
   * also in the list.
   */
  function carryOutFor({ id }: ConversationMessage, name: CommandName): Promise<void> {
    return inOrder(async () => {
      const message = get().thread?.messages.find((one) => one.id === id);
      if (!message) return;
      const { enabled, other } = paneMenuState(get(), message);
      if (!enabled.includes(name)) return;
      const isOther = other.includes(name);
      const place = [placeOf(message)];
      if (name === 'reply' || name === 'reply-all' || name === 'forward') await write(name, id);
      if (name === 'again' || name === 'edit-draft') await write(name, id);
      if (name === 'headers' || name === 'source') reading.unfold(id);
      if (name === 'headers') reading.toggleHeaders(id);
      if (name === 'source') await reading.toggleSource(id);
      if (name === 'light-background') reading.toggleBackground(id);
      if (name === 'move') {
        set({ dialog: { kind: 'move', account: message.account, places: place } });
      }
      if (name === 'read') await fileAt({ type: isOther ? 'unread' : 'read' }, place);
      if (name === 'flag') await fileAt({ type: isOther ? 'unflag' : 'flag' }, place);
      if (name === 'junk') await fileAt({ type: isOther ? 'not-junk' : 'junk' }, place);
      if (name === 'archive') await fileAt({ type: 'archive' }, place);
      const isInTrash = get().folders[message.account]?.some(
        ({ path, role }) => path === message.folder && role === 'trash',
      );
      if (name === 'delete-forever' || (name === 'delete' && isInTrash)) {
        await file({ type: 'delete-forever' }, [id]);
      } else if (name === 'delete') await fileAt({ type: 'trash' }, place);
    });
  }

  /** Opens a window for writing. */
  async function write(name: AnswerKind | 'edit-draft', id: number): Promise<void> {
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

  const openInbox = () => goToFolder(allAccounts, 'inbox');

  /** Into the flagged messages goes what gets a flag, and it stays where it is too. */
  function moveInto(
    account: string,
    { path, role }: MailFolder,
    places: readonly FilingPlace[],
  ): Promise<void> {
    set({ dialog: undefined, dragged: undefined });
    if (!areOfOneAccount(places, account)) return Promise.resolve();
    const action: MailAction = role === 'flagged' ? { type: 'flag' } : { type: 'move', to: path };
    return inOrder(() => fileAt(action, places));
  }

  async function dropInto(account: string, folder: MailFolder): Promise<void> {
    const { dragged } = get();
    set({ dragged: undefined });
    if (!dragged) return;
    try {
      await moveInto(account, folder, await placesOf(dragged.ids));
    } catch (failure) {
      tell(failure as CallFailure);
    }
  }

  /** Opens the menu of a row, for all that are selected or for this one alone. */
  async function openMenu(id: number): Promise<void> {
    const { list } = get();
    const ids = list?.selected.has(id) ? [...list.selected] : [id];
    set({ pointed: id });
    try {
      const { enabled, other } = menuState(get(), ids);
      // These are about an open message, which can be another one.
      const ofOpen: readonly CommandName[] = ['headers', 'source', 'light-background'];
      const ofRow = enabled.filter((name) => !ofOpen.includes(name));
      const name = await macmail.openMessageMenu({ enabled: ofRow, other });
      if (name && get().list?.view === list?.view) void carryOut(name, ids);
    } catch (failure) {
      tell(failure as CallFailure);
    } finally {
      set({ pointed: undefined });
    }
  }

  /** Opens the menu of the message that is alone in the pane. */
  async function openAloneMenu(): Promise<void> {
    const { open } = get();
    if (!open) return;
    try {
      const name = await macmail.openMessageMenu(menuState(get(), [open.id]));
      if (name && get().open?.id === open.id) await carryOut(name, [open.id]);
    } catch (failure) {
      tell(failure as CallFailure);
    }
  }

  /** Opens the menu of one message of the conversation in the pane. */
  async function openPaneMenu(message: ConversationMessage): Promise<void> {
    try {
      const name = await macmail.openMessageMenu(paneMenuState(get(), message));
      if (name) await carryOutFor(message, name);
    } catch (failure) {
      tell(failure as CallFailure);
    }
  }

  /** Opens the menu of a folder, or of an account. */
  async function openFolderMenu(target: FolderTarget): Promise<void> {
    try {
      const name = await macmail.openFolderMenu(folderMenuState(get().folders, target));
      if (name && isFolderCommand(name) && !get().dialog) folderActions.carryOut(name, target);
    } catch (failure) {
      tell(failure as CallFailure);
    }
  }

  /** The dragged rows are the selected ones, or one that is not among them. */
  function startDragging(row: number): number {
    const { list } = get();
    if (!list) return 0;
    const rows = list.selected.has(row) ? [...list.selected] : [row];
    const ids = messagesOf(list, rows);
    const { account } = list.view;
    const all = rows.map((one) => list.rows.get(one)?.account);
    // Messages of two accounts have no folder in common. Rows that are not read yet are looked at
    // when they are dropped.
    const accounts = new Set(
      account === allAccounts || list.view.search?.isEverywhere ? all : [account],
    );
    accounts.delete(undefined);
    const [only, another] = accounts;
    if (only !== undefined && another === undefined) set({ dragged: { account: only, ids } });
    return ids.length;
  }

  // The window

  /** At the password of an account when one is given. */
  function openSettings(account: string | null = null): void {
    macmail.openSettings(account).catch(tell);
  }

  const say = (text: string | undefined) =>
    set({ notice: text === undefined ? undefined : { text, canUndo: false } });

  const folderActions = createFolderActions({
    macmail,
    store: use,
    show: (dialog) => set({ dialog }),
    isShown: (kind) => get().dialog?.kind === kind,
    tell,
    say,
    loadFolders,
    setLayout,
    isListed: (account, path) => current?.account === account && current.folder === path,
    openFolder,
    file: fileAt,
  });

  function zoomTo(name: ZoomCommand): void {
    const zoom = zoomsFrom(get().layout.zoom)[name];
    if (zoom !== undefined) setLayout({ zoom });
  }

  async function follow({ isByConversation, marksRead }: ReadingSettings): Promise<void> {
    const isOther = isByConversation !== get().isByConversation;
    set({ isByConversation, marksRead });
    if (isOther) await current?.refresh();
  }

  const hasSettings = macmail.readingSettings().then(follow, () => {});

  /** Shows it at once, and goes back to what is saved when it cannot be saved. */
  async function organize(isByConversation: boolean): Promise<void> {
    unsaved += 1;
    const isShown = follow({ isByConversation, marksRead: get().marksRead });
    try {
      await macmail.organize(isByConversation);
    } catch (failure) {
      tell(failure as CallFailure);
    }
    unsaved -= 1;
    if (unsaved === 0) await macmail.readingSettings().then(follow, () => {});
    await isShown;
  }

  /** Shows a message that a notification was about, in the Inboxes. */
  async function showNewMail({ id, account }: NewMailTarget): Promise<void> {
    await loadAll();
    showOutbox(false);
    const inbox = get().folders[account]?.find(({ role }) => role === 'inbox');
    const isInSight =
      current?.search === undefined &&
      current?.filters.length === 0 &&
      ((current.account === allAccounts && current.folder === 'inbox') ||
        (current.account === account && current.folder === inbox?.path));
    if (!isInSight) openFolder(allAccounts, 'inbox');
    const view = current;
    await view?.refresh();
    const row = rowFinder(get().list ?? noRows)(id);
    // It can have been filed since, by another device too.
    if (view === current && row !== undefined) select(selections.only(row), true);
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
      void loadFlaggedCount();
      if (current && isTouched(current, event, get().folders)) void current.refresh();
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
    reading.readAgain();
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
    stopServerSearch();
    current = undefined;
    behindSearch = undefined;
    fresh.clear();
    set({ list: undefined, searchText: '' });
    reading.selectionChanged();
  }

  // Not only when the window is drawn: a click can be what has opened it.
  macmail.onNewMailChosen((target) => void showNewMail(target));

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
    const stops = [
      macmail.onMailEvent(heard),
      macmail.onReadingSettings((settings) => {
        if (unsaved === 0) void follow(settings);
      }),
      use.subscribe(tellMenu),
    ];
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
    say,
    showRows,
    select,
    setSearchText,
    setSearchEverywhere,
    endSearch,
    showEverything: () => void setFilters([]),
    searchServers: () => void searchServers(),
    haltServerSearch,
    messageShown: reading.messageShown,
    readAgain: reading.readAgain,
    unfold: reading.unfold,
    fold: reading.fold,
    focusMessage: reading.focus,
    picturesFound: reading.picturesFound,
    loadPictures: (id: number) => void reading.loadPictures(id),
    loadPicturesAlways: (id: number) => void reading.loadPicturesAlways(id),
    tell,
    carryOut,
    carryOutFor,
    moveInto,
    dropInto,
    openMenu,
    openAloneMenu,
    openPaneMenu,
    openFolderMenu,
    nameFolder: folderActions.giveName,
    startDragging,
    stopDragging: () => set({ dragged: undefined }),
    setLayout,
    setDark: (isDark: boolean) => set({ isDark }),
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
