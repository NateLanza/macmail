import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Bridge } from '../shared/bridge.ts';
import type { CallFailure } from '../shared/callError.ts';
import type { DraftSummary } from '../shared/drafts.ts';
import type {
  Account,
  FolderRole,
  FoundMessage,
  MailAction,
  MailEvent,
  MailFolder,
  SearchQuery,
} from '../shared/mail.ts';
import {
  createMailWindow,
  draftsOnlyHere,
  firstInbox,
  isTouched,
  type MailWindow,
  menuState,
  oneAtATime,
  selectedIds,
} from './mailWindow.ts';
import { only } from './selection.ts';

const failure = (code: string, message: string, role?: FolderRole) =>
  ({ code, message, ...(role ? { role } : {}) }) as CallFailure;

/** An engine with two accounts that does what it is asked at once, or when a test lets it. */
function fakeMail() {
  const account = (id: string): Account => ({
    id,
    name: `Account ${id}`,
    address: `${id}@example.com`,
    status: { state: 'up-to-date' },
  });
  const accounts = [account('a'), account('b')];
  const places = new Map<string, number[]>([
    ['a INBOX', [5, 4, 3, 2, 1]],
    ['a Work', [30]],
    ['a Trash', [40]],
    ['a Junk', []],
    ['a Drafts', [50]],
    ['a Sent', [60]],
    ['b INBOX', [12, 11]],
    ['b Trash', []],
  ]);
  const roles: Record<string, FolderRole> = {
    INBOX: 'inbox',
    Trash: 'trash',
    Junk: 'junk',
    Archive: 'archive',
    Drafts: 'drafts',
    Sent: 'sent',
  };
  const unread = new Set([5, 4]);
  const undos: (() => void)[] = [];
  let tell: (event: MailEvent) => void = () => {};

  const row = (id: number) => ({
    id,
    subject: `Subject ${id}`,
    from: [],
    to: [],
    date: id,
    unread: unread.has(id),
    flagged: false,
    answered: false,
    draft: false,
    hasAttachments: false,
    size: 1,
  });
  const foldersOf = (id: string): MailFolder[] =>
    [...places].flatMap(([key, ids]) => {
      const [owner, path = ''] = key.split(' ');
      if (owner !== id) return [];
      const count = { total: ids.length, unread: 0 };
      const role = roles[path] ?? null;
      return [{ path, name: path, delimiter: '/', role, selectable: true, ...count }];
    });
  const act = async (id: string, folder: string, ids: number[], action: MailAction) => {
    const targets: Partial<Record<MailAction['type'], string>> = {
      archive: 'Archive',
      trash: 'Trash',
      junk: 'Junk',
      'not-junk': 'INBOX',
    };
    const to = action.type === 'move' ? action.to : targets[action.type];
    const from = places.get(`${id} ${folder}`) ?? [];
    if (action.type === 'read') for (const one of ids) unread.delete(one);
    if (action.type === 'unread') for (const one of ids) unread.add(one);
    if (to) {
      const target = places.get(`${id} ${to}`);
      if (!target) throw failure('missing-folder', `No ${to}.`, 'archive');
      const before = [...from];
      const targetBefore = [...target];
      undos.push(() => {
        places.set(`${id} ${folder}`, before);
        places.set(`${id} ${to}`, targetBefore);
      });
      places.set(`${id} ${to}`, [...ids, ...target]);
    } else undos.push(() => {});
    if (to || action.type === 'delete-forever') {
      places.set(
        `${id} ${folder}`,
        from.filter((one) => !ids.includes(one)),
      );
    }
    return String(undos.length - 1);
  };
  const search = async ({ text, account: only, folder, offset, limit }: SearchQuery) => {
    const found = [...places].flatMap(([key, ids]): FoundMessage[] => {
      const [owner = '', path = ''] = key.split(' ');
      if ((only && owner !== only) || (folder && path !== folder)) return [];
      return ids
        .filter((id) => `Subject ${id}`.includes(text))
        .map((id) => ({ ...row(id), account: owner, folders: [path] }));
    });
    return { total: found.length, messages: found.slice(offset, offset + limit) };
  };
  const calls = {
    accounts: vi.fn(async () => accounts),
    folders: vi.fn(async (id: string) => foldersOf(id)),
    messageIds: vi.fn(async (id: string, folder: string) => places.get(`${id} ${folder}`) ?? []),
    page: vi.fn(async (id: string, folder: string, offset: number, limit: number) => {
      const ids = places.get(`${id} ${folder}`) ?? [];
      return { total: ids.length, messages: ids.slice(offset, offset + limit).map(row) };
    }),
    message: vi.fn(async (id: number) => ({ ...row(id), cc: [], bcc: [] })),
    readMessage: vi.fn(async (id: number) => ({ id, text: `Text ${id}`, attachments: [] })),
    source: vi.fn(async (id: number) => `Source ${id}`),
    search: vi.fn(search),
    act: vi.fn(act),
    undo: vi.fn(async (id: string) => {
      undos[Number(id)]?.();
      return true;
    }),
    createFolder: vi.fn(async (id: string, path: string) => {
      places.set(`${id} ${path}`, []);
      return path;
    }),
    checkNow: vi.fn(async () => {}),
    networkReturned: vi.fn(async () => {}),
    setMenuState: vi.fn(async () => {}),
    openSettings: vi.fn(async () => {}),
    drafts: vi.fn(async (): Promise<DraftSummary[]> => []),
    newMessage: vi.fn(async () => {}),
    answerMessage: vi.fn(async () => {}),
    editMessage: vi.fn(async () => {}),
    editDraft: vi.fn(async () => {}),
    openMessageMenu: vi.fn(async (): Promise<string | null> => null),
    onMailEvent: (listener: typeof tell) => {
      tell = listener;
      return () => {};
    },
  };
  return { calls, places, accounts, tell: (event: MailEvent) => tell(event) };
}

/** A call that answers when the test says so. */
function held<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

let fake: ReturnType<typeof fakeMail>;
let mail: MailWindow;
let saved: Record<string, string>;

const state = () => mail.use.getState();
const order = () => state().list?.order;
const selected = () => [...(state().list?.selected ?? [])];
/** Lets all that can go on now go on. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(async () => {
  vi.useFakeTimers();
  saved = {};
  fake = fakeMail();
  mail = createMailWindow(fake.calls as unknown as Bridge, {
    getItem: (key) => saved[key] ?? null,
    setItem: (key, value) => {
      saved[key] = value;
    },
  });
  mail.start();
  await settle();
});
afterEach(() => {
  vi.useRealTimers();
});

test('begins with the first Inbox and nothing selected', () => {
  expect(state().list?.view).toMatchObject({ account: 'a', folder: 'INBOX' });
  expect(order()).toEqual([5, 4, 3, 2, 1]);
  expect(selected()).toEqual([]);
  expect(fake.calls.readMessage).not.toHaveBeenCalled();
});

test('an account that cannot be reached and has no mail does not hold up the next one', () => {
  const { accounts } = fake;
  const [a, b] = accounts as [Account, Account];
  const inbox = { path: 'INBOX', role: 'inbox' } as MailFolder;
  const offline: Account = { ...a, status: { state: 'offline', reason: '' } };
  expect(firstInbox([{ ...a, status: { state: 'connecting' } }, b], { b: [inbox] })).toBe(
    undefined,
  );
  expect(firstInbox([offline, b], { b: [inbox] })).toEqual({ account: 'b', folder: 'INBOX' });
  expect(firstInbox([offline, b], { a: [inbox], b: [inbox] })?.account).toBe('a');
});

test('work that is asked for while it runs is done once more, and not at the same time', async () => {
  const runs = [held<void>(), held<void>()];
  let count = 0;
  const run = oneAtATime(async () => runs[count++]?.promise);
  const first = run();
  const second = run();
  expect(run()).toBe(second);
  expect(count).toBe(1);
  runs[0]?.resolve();
  await first;
  await settle();
  expect(count).toBe(2);
  runs[1]?.resolve();
  await second;
});

test('only an event about what is shown reads the list again', async () => {
  const view = { account: 'a', folder: 'INBOX', search: undefined };
  const everywhere = { ...view, search: { text: 'x', isEverywhere: true } };
  expect(isTouched(view, { account: 'a', folders: ['Work', 'INBOX'] })).toBe(true);
  expect(isTouched(view, { account: 'a', folders: ['Work'] })).toBe(false);
  expect(isTouched(view, { account: 'b', folders: ['INBOX'] })).toBe(false);
  expect(isTouched(everywhere, { account: 'b', folders: ['Work'] })).toBe(true);

  fake.places.set('a INBOX', [6, 5, 4, 3, 2, 1]);
  mail.select(only(3));
  fake.tell({ type: 'changed', account: 'a', folders: ['INBOX'] });
  await settle();
  expect(order()).toEqual([6, 5, 4, 3, 2, 1]);
  expect(selected()).toEqual([3]);
});

test('a late answer does not replace the folder that was opened after', async () => {
  const slow = held<number[]>();
  fake.calls.messageIds.mockImplementationOnce(() => slow.promise);
  mail.openFolder('a', 'Work');
  mail.openFolder('b', 'INBOX');
  await settle();
  expect(order()).toEqual([12, 11]);
  slow.resolve([30]);
  await settle();
  expect(state().list?.view.account).toBe('b');
  expect(order()).toEqual([12, 11]);
});

test('a late message does not replace the one that was opened after', async () => {
  const slow = held<{ id: number; text: string; attachments: never[] }>();
  fake.calls.readMessage.mockImplementationOnce(() => slow.promise);
  mail.select(only(5));
  mail.select(only(4));
  await vi.advanceTimersByTimeAsync(200);
  expect(state().open?.body?.text).toBe('Text 4');
  slow.resolve({ id: 5, text: 'Text 5', attachments: [] });
  await settle();
  expect(state().open).toMatchObject({ id: 4, body: { id: 4 } });
});

test('someone who hurries through the list downloads only where they begin and stop', async () => {
  for (const id of [5, 4, 3, 2]) mail.select(only(id));
  await vi.advanceTimersByTimeAsync(500);
  expect(fake.calls.readMessage.mock.calls).toEqual([[5], [2]]);
});

test('a message is marked as read after a second, once, and not against the user', async () => {
  mail.select(only(5));
  await settle();
  mail.messageShown(5);
  await vi.advanceTimersByTimeAsync(999);
  expect(fake.calls.act).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fake.calls.act.mock.calls).toEqual([['a', 'INBOX', [5], { type: 'read' }]]);
  // Nobody has to be told, and there is nothing to undo.
  expect(state().notice).toBeUndefined();

  fake.tell({ type: 'changed', account: 'a', folders: ['INBOX'] });
  await settle();
  await mail.carryOut('read');
  expect(fake.calls.act).toHaveBeenLastCalledWith('a', 'INBOX', [5], { type: 'unread' });
  mail.messageShown(5);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(fake.calls.act).toHaveBeenCalledTimes(2);
});

test('a message that was left within a second stays unread', async () => {
  mail.select(only(5));
  mail.messageShown(5);
  await vi.advanceTimersByTimeAsync(500);
  mail.select(only(3));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(fake.calls.act).not.toHaveBeenCalled();
});

test('two quick presses of Delete are for two messages, and Undo brings both back', async () => {
  mail.select(only(4));
  void mail.carryOut('delete');
  await mail.carryOut('delete');
  expect(fake.calls.act.mock.calls.map(([, , ids]) => ids)).toEqual([[4], [3]]);
  expect(order()).toEqual([5, 2, 1]);
  expect(selected()).toEqual([2]);
  expect(state().notice).toEqual({ text: 'Moved 1 message to Trash', canUndo: true });

  await mail.carryOut('undo');
  expect(order()).toEqual([5, 3, 2, 1]);
  expect(selected()).toEqual([3]);
  expect(state().notice).toEqual({ text: 'Undone: moved 1 message to Trash', canUndo: false });
  await mail.carryOut('undo');
  expect(order()).toEqual([5, 4, 3, 2, 1]);
  // Nothing is left to undo.
  await mail.carryOut('undo');
  expect(fake.calls.undo).toHaveBeenCalledTimes(2);
});

test('what cannot be undone any more is said', async () => {
  mail.select(only(4));
  await mail.carryOut('flag');
  fake.calls.undo.mockResolvedValueOnce(false);
  await mail.carryOut('undo');
  expect(state().notice).toEqual({ text: 'This can no longer be undone.', canUndo: false });
});

test('a missing Archive folder is offered, and made only after a yes', async () => {
  mail.select(only(4));
  const refused = mail.carryOut('archive');
  await settle();
  const answer = (isYes: boolean) => {
    const { dialog } = state();
    if (dialog?.kind !== 'create-archive') throw new Error('There is no question');
    dialog.answer(isYes);
  };
  answer(false);
  await refused;
  expect(fake.calls.createFolder).not.toHaveBeenCalled();
  expect(order()).toContain(4);
  expect(state()).toMatchObject({ dialog: undefined, notice: undefined, problems: [] });

  // The folder can be refused by the server too, and then the question stays with the reason.
  fake.calls.createFolder.mockRejectedValueOnce(failure('folder-not-created', 'Not allowed.'));
  const archived = mail.carryOut('archive');
  await settle();
  answer(true);
  await settle();
  expect(state().dialog).toMatchObject({ isBusy: false, error: 'Not allowed.' });
  answer(true);
  await archived;
  expect(fake.places.get('a Archive')).toEqual([4]);
  expect(selected()).toEqual([3]);
  expect(state().notice?.text).toBe('Archived 1 message');
});

test('deleting forever asks first, and only in Trash and Junk', async () => {
  mail.select(only(4));
  await mail.carryOut('delete-forever');
  expect(state().dialog).toBeUndefined();

  mail.openFolder('a', 'Trash');
  await settle();
  mail.select(only(40));
  const deleting = mail.carryOut('delete');
  await settle();
  const { dialog } = state();
  expect(dialog).toMatchObject({ kind: 'delete-forever', count: 1 });
  expect(fake.calls.act).not.toHaveBeenCalled();
  if (dialog?.kind === 'delete-forever') dialog.answer(true);
  await deleting;
  expect(order()).toEqual([]);
  expect(state().notice).toEqual({ text: 'Deleted 1 message forever', canUndo: false });
});

test('a search waits for a pause, and Escape gives back the list with its place', async () => {
  mail.select(only(2));
  const before = state().list;
  if (before) before.view.scrollTop = 77;
  mail.setSearchText('Subject');
  await vi.advanceTimersByTimeAsync(100);
  mail.setSearchText('Subject 1');
  await vi.advanceTimersByTimeAsync(149);
  expect(fake.calls.search).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fake.calls.search).toHaveBeenCalledOnce();
  expect(order()).toEqual([1, 12, 11]);
  expect(selected()).toEqual([]);

  mail.setSearchEverywhere(false);
  await settle();
  expect(fake.calls.search.mock.lastCall?.[0]).toMatchObject({ account: 'a', folder: 'INBOX' });
  expect(order()).toEqual([1]);

  mail.endSearch();
  await settle();
  expect(order()).toEqual([5, 4, 3, 2, 1]);
  expect(selected()).toEqual([2]);
  expect(state().list?.view).toBe(before?.view);
  expect(state().list?.view.scrollTop).toBe(77);
  expect(state().searchText).toBe('');
});

test('the results of an older search do not replace newer ones, or the folder', async () => {
  const slow = [held(), held()];
  const results = { total: 1, messages: [{ id: 99, account: 'a', folders: ['Work'] }] };
  for (const { promise } of slow) {
    fake.calls.search.mockImplementationOnce(() => promise as never);
  }
  mail.setSearchText('old');
  await vi.advanceTimersByTimeAsync(150);
  mail.setSearchText('older');
  await vi.advanceTimersByTimeAsync(150);
  mail.setSearchText('Subject 12');
  await vi.advanceTimersByTimeAsync(150);
  expect(order()).toEqual([12]);
  slow[0]?.resolve(results);
  await settle();
  expect(order()).toEqual([12]);
  mail.endSearch();
  slow[1]?.resolve(results);
  await settle();
  expect(order()).toEqual([5, 4, 3, 2, 1]);
});

test('results are filed through their own account and folder', async () => {
  mail.setSearchText('Subject');
  await vi.advanceTimersByTimeAsync(150);
  mail.select({ selected: new Set([12, 5, 30]), anchor: 5, cursor: 5 });
  await mail.carryOut('delete');
  expect(fake.calls.act.mock.calls).toEqual([
    ['b', 'INBOX', [12], { type: 'trash' }],
    ['a', 'INBOX', [5], { type: 'trash' }],
    ['a', 'Work', [30], { type: 'trash' }],
  ]);
  expect(state().notice?.text).toBe('Moved 3 messages to Trash');
  await mail.carryOut('undo');
  expect(fake.calls.undo.mock.calls).toEqual([['2'], ['1'], ['0']]);
});

test('messages of two accounts cannot be moved to one folder', async () => {
  mail.setSearchText('Subject');
  await vi.advanceTimersByTimeAsync(150);
  expect(menuState(state(), [5, 4]).enabled).toContain('move');
  expect(menuState(state(), [5, 12]).enabled).not.toContain('move');
  mail.select({ selected: new Set([12, 5]), anchor: 5, cursor: 5 });
  expect(mail.startDragging(5)).toBe(2);
  expect(state().dragged).toBeUndefined();
  mail.startDragging(11);
  expect(state().dragged).toEqual({ account: 'b', ids: [11] });
});

test('what the menus offer fits what is selected', async () => {
  expect(menuState(state(), []).enabled).not.toContain('archive');
  expect(menuState(state(), [5]).other).toEqual([]);
  // Only when all are read does the menu offer the opposite.
  expect(menuState(state(), [5, 3]).other).toEqual([]);
  expect(menuState(state(), [3, 2]).other).toEqual(['read']);
  expect(menuState(state(), [5]).enabled).not.toContain('delete-forever');
  mail.openFolder('a', 'Trash');
  await settle();
  const inTrash = menuState(state(), [40]).enabled;
  expect(inTrash).toContain('delete-forever');
  expect(inTrash).not.toContain('archive');
  mail.openFolder('a', 'Junk');
  await settle();
  expect(menuState(state(), [1]).other).toContain('junk');
});

test('the main process hears what the menus offer, and only when that changes', async () => {
  const { setMenuState } = fake.calls;
  mail.select(only(3));
  expect(setMenuState).toHaveBeenLastCalledWith(menuState(state(), [3]));
  const count = setMenuState.mock.calls.length;
  mail.select(only(2));
  expect(setMenuState).toHaveBeenCalledTimes(count);
});

test('refused changes of one kind are one line, with their number', () => {
  const event = { type: 'change-failed', account: 'a', action: 'trash', reason: 'Full.' } as const;
  fake.tell({ ...event, messages: [1, 2] });
  fake.tell({ ...event, messages: [3] });
  fake.tell({ ...event, reason: 'Locked.', messages: [4] });
  const lines = () => state().problems.map(({ count, text }) => text(count));
  expect(lines()).toEqual([
    '1 message could not be moved to Trash in Account a. Locked.',
    '3 messages could not be moved to Trash in Account a. Full.',
  ]);
  mail.dismissProblem(state().problems[0]?.key ?? '');
  expect(lines()).toHaveLength(1);
});

test('while mail is not available, the list stays and that is said once', async () => {
  mail.select(only(3));
  await settle();
  const down = failure('engine-stopped', 'The engine process stopped (code 9)');
  fake.calls.accounts.mockRejectedValueOnce(down);
  fake.calls.messageIds.mockRejectedValueOnce(down);
  fake.tell({ type: 'everything-changed', sameIds: true });
  await settle();
  expect(state()).toMatchObject({ isAvailable: false, problems: [] });
  expect(order()).toHaveLength(5);

  fake.tell({ type: 'everything-changed', sameIds: true });
  await settle();
  expect(state().isAvailable).toBe(true);
  expect(selected()).toEqual([3]);
  expect(state().open?.body?.text).toBe('Text 3');
});

test('an action while mail is not available says that it was not done', async () => {
  mail.select(only(3));
  fake.calls.act.mockRejectedValueOnce(failure('engine-stopped', 'stopped (code 9)'));
  await mail.carryOut('delete');
  expect(state().notice).toBeUndefined();
  expect(selected()).toEqual([3]);
  expect(state().problems.map(({ text }) => text(1))).toEqual([
    'Mail is not available right now. Try this again in a moment.',
  ]);
});

test('after a new engine there is nothing to undo', async () => {
  mail.select(only(3));
  await mail.carryOut('delete');
  fake.tell({ type: 'everything-changed', sameIds: true });
  await settle();
  expect(state().notice?.canUndo).toBe(false);
  await mail.carryOut('undo');
  expect(fake.calls.undo).not.toHaveBeenCalled();
});

test('after a reset nothing is remembered by id, and an open question is answered with no', async () => {
  mail.openFolder('a', 'Trash');
  await settle();
  mail.select(only(40));
  const deleting = mail.carryOut('delete');
  await settle();
  fake.tell({ type: 'everything-changed', sameIds: false });
  await deleting;
  await settle();
  expect(fake.calls.act).not.toHaveBeenCalled();
  expect(state()).toMatchObject({ dialog: undefined, open: undefined, notice: undefined });
  expect(state().list?.view.folder).toBe('INBOX');
  expect(selected()).toEqual([]);
});

test('the open folder goes away, and the Inbox takes its place', async () => {
  mail.openFolder('a', 'Work');
  await settle();
  fake.places.delete('a Work');
  fake.tell({ type: 'changed', account: 'a', folders: ['Work'] });
  await settle();
  expect(state().list?.view.folder).toBe('INBOX');
});

test('the menu of a message is for the selected ones, or for that one alone', async () => {
  mail.select({ selected: new Set([5, 4]), anchor: 5, cursor: 5 });
  fake.calls.openMessageMenu.mockResolvedValue('delete');
  await mail.openMenu(1);
  await settle();
  expect(fake.calls.act.mock.lastCall?.[2]).toEqual([1]);
  expect(selected()).toEqual([5, 4]);
  await mail.openMenu(4);
  await settle();
  expect(fake.calls.act.mock.lastCall?.[2]).toEqual([5, 4]);
  expect(selected()).toEqual([3]);
});

test('checking asks every account, and ends by itself', async () => {
  await mail.carryOut('check');
  expect(fake.calls.checkNow.mock.calls).toEqual([['a'], ['b']]);
  expect(state().isChecking).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(state().isChecking).toBe(false);
});

test('a check is seen for a moment, however quick the answers are', async () => {
  await mail.carryOut('check');
  await vi.advanceTimersByTimeAsync(700);
  expect(state().isChecking).toBe(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(state().isChecking).toBe(false);
});

test('a check goes on until every account has answered, whatever their states are', async () => {
  const answers = [held<void>(), held<void>()];
  for (const { promise } of answers) fake.calls.checkNow.mockImplementationOnce(() => promise);
  await mail.carryOut('check');
  fake.tell({ type: 'status', account: 'a', status: { state: 'checking' } });
  answers[0]?.resolve();
  fake.tell({ type: 'status', account: 'a', status: { state: 'up-to-date' } });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(state().isChecking).toBe(true);
  answers[1]?.resolve();
  await settle();
  expect(state().isChecking).toBe(false);
});

test('asked for again during a check, it goes on until the second one has ended', async () => {
  const slow = held<void>();
  await mail.carryOut('check');
  await vi.advanceTimersByTimeAsync(500);
  fake.calls.checkNow.mockImplementationOnce(() => slow.promise);
  await mail.carryOut('check');
  expect(fake.calls.checkNow).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(state().isChecking).toBe(true);
  slow.resolve();
  await settle();
  expect(state().isChecking).toBe(false);
});

test('a server that says nothing does not keep the check going for ever', async () => {
  fake.calls.checkNow.mockImplementationOnce(() => new Promise(() => {}));
  await mail.carryOut('check');
  await vi.advanceTimersByTimeAsync(29_999);
  expect(state().isChecking).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().isChecking).toBe(false);
});

test('a check that cannot be made says so once and ends', async () => {
  const down = failure('engine-stopped', 'stopped (code 9)');
  fake.calls.checkNow.mockRejectedValueOnce(down).mockRejectedValueOnce(down);
  await mail.carryOut('check');
  await vi.advanceTimersByTimeAsync(800);
  expect(state()).toMatchObject({ isChecking: false, isAvailable: false });
  expect(state().problems).toHaveLength(1);
});

test('the source is read once, and a failure is said', async () => {
  mail.select(only(3));
  await settle();
  fake.calls.source.mockRejectedValueOnce(failure('offline', 'No connection.'));
  await mail.carryOut('source');
  expect(state().open?.isSource).toBe(false);
  expect(state().problems).toHaveLength(1);
  await mail.carryOut('source');
  expect(state().open).toMatchObject({ isSource: true, source: 'Source 3' });
  await mail.carryOut('source');
  await mail.carryOut('source');
  expect(fake.calls.source).toHaveBeenCalledTimes(2);
});

test('without accounts there is no list, and it comes back with an account', async () => {
  const [a, b] = fake.accounts.splice(0) as [Account, Account];
  mail.setSearchText('Subject');
  fake.tell({ type: 'everything-changed', sameIds: true });
  await settle();
  expect(state()).toMatchObject({ hasNoAccounts: true, list: undefined, searchText: '' });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(state().list).toBe(undefined);
  mail.openSettings();
  expect(fake.calls.openSettings).toHaveBeenCalledWith(null);

  fake.accounts.push(a, b);
  fake.tell({ type: 'everything-changed', sameIds: true });
  await settle();
  expect(state().hasNoAccounts).toBe(false);
  expect(order()).toEqual([5, 4, 3, 2, 1]);
});

test('the account of the open folder is removed, and the next one takes its place', async () => {
  fake.accounts.shift();
  fake.tell({ type: 'everything-changed', sameIds: true });
  await settle();
  expect(state().list?.view).toMatchObject({ account: 'b', folder: 'INBOX' });
  expect(order()).toEqual([12, 11]);
});

test('when deleting forever is turned off, it is said where to turn it on', async () => {
  mail.openFolder('a', 'Trash');
  await settle();
  mail.select(only(40));
  for (const isYes of [false, true]) {
    fake.calls.act.mockRejectedValueOnce(failure('deleting-forever-off', 'It is off.'));
    const done = mail.carryOut('delete');
    await settle();
    const { dialog: question } = state();
    if (question && 'answer' in question) question.answer(true);
    await done;
    const { dialog } = state();
    expect(dialog?.kind).toBe('deleting-forever-off');
    expect(fake.calls.openSettings).not.toHaveBeenCalled();
    if (dialog && 'answer' in dialog) dialog.answer(isYes);
    expect(state().dialog).toBe(undefined);
  }
  expect(fake.calls.openSettings).toHaveBeenCalledOnce();
  expect(state().problems).toEqual([]);
  expect(order()).toEqual([40]);
});

test('a message can be answered where that makes sense, and one at a time', async () => {
  const writing = ['new', 'reply', 'reply-all', 'forward', 'again', 'edit-draft'];
  const offered = (ids: number[]) =>
    menuState(state(), ids).enabled.filter((name) => writing.includes(name));
  expect(offered([])).toEqual(['new']);
  expect(offered([5])).toEqual(['new', 'reply', 'reply-all', 'forward']);
  expect(offered([5, 4])).toEqual(['new']);
  mail.openFolder('a', 'Drafts');
  await settle();
  expect(offered([50])).toEqual(['new', 'edit-draft']);
  mail.openFolder('a', 'Sent');
  await settle();
  expect(offered([60])).toEqual(['new', 'reply', 'reply-all', 'forward', 'again']);
  // In a search of all folders, the message itself says where it is.
  mail.setSearchText('Subject');
  await vi.advanceTimersByTimeAsync(150);
  expect(offered([60])).toContain('again');
  expect(offered([50])).toEqual(['new', 'edit-draft']);
  expect(offered([5])).not.toContain('again');
});

test('writing opens a window for the selected message, or from the shown account', async () => {
  mail.openFolder('b', 'INBOX');
  await settle();
  await mail.carryOut('new');
  mail.select(only(12));
  await mail.carryOut('reply-all');
  await mail.carryOut('again');
  await mail.carryOut('edit-draft');
  expect(fake.calls.newMessage.mock.calls).toEqual([['b']]);
  expect(fake.calls.answerMessage.mock.calls).toEqual([['reply-all', 12]]);
  expect(fake.calls.editMessage).not.toHaveBeenCalled();
  mail.openFolder('a', 'Drafts');
  await settle();
  fake.calls.editMessage.mockRejectedValueOnce(failure('too-late', 'It was sent.'));
  await mail.carryOut('edit-draft', [50]);
  expect(fake.calls.editMessage).toHaveBeenCalledExactlyOnceWith(50);
  expect(state().problems.map(({ key }) => key)).toEqual(['It was sent.']);
});

test('drafts that no folder has are shown with the drafts of their account', async () => {
  const draft = (id: number, change: Partial<DraftSummary>): DraftSummary => ({
    ...{ id, account: 'a', subject: '', to: [], cc: [], bcc: [], changedAt: id },
    ...{ isCopied: false, isInFolder: false, isOpen: false },
    ...change,
  });
  const drafts = [
    draft(1, {}),
    draft(2, { account: 'b' }),
    draft(3, { isCopied: true, isInFolder: true }),
    draft(4, { isInFolder: true }),
  ];
  fake.calls.drafts.mockResolvedValue(drafts);
  fake.tell({ type: 'draft', account: 'a', id: 1, draft: null });
  await settle();
  expect(draftsOnlyHere(state())).toEqual([]);
  mail.openFolder('a', 'Drafts');
  expect(draftsOnlyHere(state()).map(({ id }) => id)).toEqual([1]);
});

test('a status that is told while the accounts are read is newer than what was read', async () => {
  const slow = held<MailFolder[]>();
  fake.calls.folders.mockImplementationOnce(() => slow.promise);
  fake.tell({ type: 'everything-changed', sameIds: true });
  await settle();
  fake.tell({ type: 'status', account: 'a', status: { state: 'offline', reason: 'Away' } });
  slow.resolve([]);
  await settle();
  expect(state().accounts.map(({ status }) => status.state)).toEqual(['offline', 'up-to-date']);
});

test('while the Outbox is shown, nothing happens to what is selected behind it', async () => {
  mail.select(only(4));
  await mail.carryOut('outbox');
  expect(state().isOutboxShown).toBe(true);
  expect(menuState(state(), selectedIds(state())).enabled).toEqual([
    ...['undo', 'redo', 'delete', 'select-all', 'search', 'sidebar', 'check', 'inbox', 'outbox'],
    'new',
  ]);
  for (const name of ['delete', 'archive', 'flag', 'select-all', 'headers', 'source'] as const) {
    await mail.carryOut(name);
  }
  expect(fake.calls.act).not.toHaveBeenCalled();
  expect(selected()).toEqual([4]);
  expect(state().open).toMatchObject({ hasAllHeaders: false, isSource: false });
  // New mail does not take the Outbox away, and the user does.
  fake.tell({ type: 'changed', account: 'a', folders: ['INBOX'] });
  await settle();
  expect(state().isOutboxShown).toBe(true);
  mail.openFolder('a', 'INBOX');
  expect(state().isOutboxShown).toBe(false);
  mail.showOutbox();
  mail.setSearchText('Subject');
  expect(state().isOutboxShown).toBe(false);
});
