/** What the main window does with conversations, filters, searches on the server and folders. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Bridge } from '../shared/bridge.ts';
import type { FolderContents, ServerFindings } from '../shared/lists.ts';
import { allAccounts } from '../shared/lists.ts';
import type { Account } from '../shared/mail.ts';
import {
  createMailWindow,
  isTouched,
  type MailWindow,
  menuState,
  paneMenuState,
} from './mailWindow.ts';
import { only } from './selection.ts';
import { failure, fakeMail, held } from './testing.ts';

let fake: ReturnType<typeof fakeMail>;
let mail: MailWindow;
let saved: Record<string, string>;

const state = () => mail.use.getState();
const order = () => state().list?.order;
const selected = () => [...(state().list?.selected ?? [])];
const acts = () => fake.calls.act.mock.calls;
const unfolded = () => [...(state().thread?.opened.keys() ?? [])];
const inThread = () => state().thread?.messages.map(({ id }) => id);
const problems = () => state().problems.map(({ text, count }) => text(count));
/** Lets all that can go on now go on. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const changed = async (account = 'a', folders = ['INBOX']) => {
  fake.tell({ type: 'changed', account, folders });
  await settle();
};

async function open(): Promise<void> {
  mail = createMailWindow(fake.calls as unknown as Bridge, {
    getItem: (key) => saved[key] ?? null,
    setItem: (key, value) => {
      saved[key] = value;
    },
  });
  mail.start();
  await settle();
}

beforeEach(async () => {
  vi.useFakeTimers();
  saved = {};
  fake = fakeMail();
  // 4, 3 and 1 belong together, with an answer in Sent, and 30 is of the same conversation.
  fake.conversations.push([60, 4, 3, 1, 30]);
  await open();
  mail.openFolder('a', 'INBOX');
  await settle();
});
afterEach(() => {
  vi.useRealTimers();
});

const openThread = async () => {
  mail.select(only(4));
  await settle();
};

test('a conversation is one row, and stays apart where that is turned off, also later', async () => {
  expect(order()).toEqual([5, 4, 2]);
  expect(state().list?.rows.get(4)?.count).toBe(3);
  expect(state().list?.total).toBe(5);
  await mail.carryOut('organize');
  expect(order()).toEqual([5, 4, 3, 2, 1]);
  await open();
  expect(state().list?.view.folder).toBe('inbox');
  expect(order()).toEqual([12, 11, 5, 4, 3, 2, 1]);
  await mail.carryOut('organize');
  expect(order()).toEqual([12, 11, 5, 4, 2]);
});

test('an action on a row is for its messages in the mailbox, and Undo gives all of them back', async () => {
  await openThread();
  expect(inThread()).toEqual([30, 1, 3, 4, 60].filter((id) => id !== 30));
  await mail.carryOut('delete');
  expect(acts()).toEqual([['a', 'INBOX', [4, 3, 1], { type: 'trash' }]]);
  expect(state().notice?.text).toBe('Moved 3 messages to Trash');
  expect(selected()).toEqual([2]);
  await mail.carryOut('undo');
  expect(order()).toEqual([5, 4, 2]);
  expect(selected()).toEqual([4]);
});

test('the pane unfolds the newest and the unread, and only those are read after a second', async () => {
  fake.unread.clear();
  for (const id of [1, 4]) fake.unread.add(id);
  await openThread();
  expect(inThread()).toEqual([1, 3, 4, 60]);
  expect(unfolded()).toEqual([1, 4, 60]);
  expect(state().open?.id).toBe(60);
  for (const id of unfolded()) mail.messageShown(id);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(acts().map(([, , ids]) => ids)).toEqual([[1], [4]]);

  mail.unfold(3);
  await settle();
  expect(state().open).toMatchObject({ id: 3, body: { id: 3 } });
  mail.fold(3);
  mail.fold(60);
  expect(unfolded()).toEqual([1, 4]);
  expect(state().open?.id).toBe(4);
});

test('a message that comes into the open conversation stays folded and unread', async () => {
  await openThread();
  fake.places.get('a INBOX')?.unshift(6);
  fake.conversations[0]?.unshift(6);
  fake.unread.add(6);
  await changed();
  expect(order()).toEqual([6, 5, 2]);
  expect(selected()).toEqual([6]);
  expect(inThread()).toEqual([1, 3, 4, 60, 6]);
  expect(unfolded()).not.toContain(6);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(acts().flatMap(([, , ids]) => ids)).not.toContain(6);
});

test('an action in the pane is for that message alone', async () => {
  await openThread();
  const message = (id: number) => {
    const found = state().thread?.messages.find((one) => one.id === id);
    if (!found) throw new Error('The message is not in the pane');
    return found;
  };
  await mail.carryOutFor(message(3), 'delete');
  expect(acts()).toEqual([['a', 'INBOX', [3], { type: 'trash' }]]);
  expect(order()).toEqual([5, 4, 2]);
  expect(inThread()).toEqual([1, 4, 60]);
  // The copy in Sent is filed from there, when that is what was asked for.
  await mail.carryOutFor(message(60), 'flag');
  expect(acts()[1]).toEqual(['a', 'Sent', [60], { type: 'flag' }]);
  await mail.carryOutFor(message(1), 'move');
  expect(state().dialog).toMatchObject({ kind: 'move', places: [{ folder: 'INBOX', ids: [1] }] });
});

test('in a conversation the light background is for one message, and only while it is open', async () => {
  fake.calls.readMessage.mockImplementation(async (id) => {
    return { id, text: '', html: '<p>Hi</p>', attachments: [] };
  });
  mail.setDark(true);
  await openThread();
  const message = (id: number) => {
    const found = state().thread?.messages.find((one) => one.id === id);
    if (!found) throw new Error('The message is not in the pane');
    return found;
  };
  const isOffered = (id: number) =>
    paneMenuState(state(), message(id)).enabled.includes('light-background');
  expect([4, 60, 1].map(isOffered)).toEqual([true, true, false]);
  await mail.carryOutFor(message(4), 'light-background');
  await mail.carryOutFor(message(1), 'light-background');
  const { opened } = state().thread ?? {};
  expect([...(opened ?? [])].map(([id, { isOnLight }]) => [id, isOnLight])).toEqual([
    [4, true],
    [60, false],
  ]);
  expect(paneMenuState(state(), message(4)).other).toContain('light-background');
  mail.setDark(false);
  expect([4, 60].map(isOffered)).toEqual([false, false]);
});

test('Reply answers the newest message of others, or the one that has the keyboard', async () => {
  await openThread();
  await mail.carryOut('reply');
  mail.unfold(1);
  mail.focusMessage(1);
  await mail.carryOut('reply');
  mail.focusMessage(undefined);
  await mail.carryOut('forward');
  // The same for a row that is not open.
  mail.select(only(5));
  await mail.carryOut('reply', [4]);
  expect(fake.calls.answerMessage.mock.calls).toEqual([
    ['reply', 4],
    ['reply', 1],
    ['forward', 4],
    ['reply', 4],
  ]);
});

test('Reply leaves out what the user has written from another address of the account', async () => {
  fake.accounts[0] = { ...fake.accounts[0], aliases: ['Studio@example.com'] } as Account;
  fake.senders.set(4, 'studio@example.com');
  await open();
  await mail.carryOut('reply', [4]);
  expect(fake.calls.answerMessage.mock.calls).toEqual([['reply', 3]]);
});

test('all Inboxes: each message is filed in its own account, and only one account can be moved', async () => {
  mail.openFolder(allAccounts, 'inbox');
  await settle();
  expect(order()).toEqual([12, 11, 5, 4, 2]);
  mail.select({ selected: new Set([12, 4]), anchor: 4, cursor: 4 });
  expect(mail.startDragging(4)).toBe(4);
  expect(state().dragged).toBeUndefined();
  await mail.carryOut('move');
  expect(state().dialog).toBeUndefined();
  expect(problems()).toHaveLength(1);
  await mail.carryOut('delete');
  expect(acts()).toEqual([
    ['b', 'INBOX', [12], { type: 'trash' }],
    ['a', 'INBOX', [4, 3, 1], { type: 'trash' }],
  ]);
  await mail.carryOut('undo');
  expect(selected()).toEqual([12, 4, 4, 4].filter((id, at, all) => all.indexOf(id) === at));
});

test('an event about any Inbox reads the list of all Inboxes again, and no other', () => {
  const view = { account: allAccounts, folder: 'inbox', search: undefined };
  const { folders } = state();
  expect(isTouched(view, { account: 'b', folders: ['INBOX'] }, folders)).toBe(true);
  expect(isTouched(view, { account: 'b', folders: ['Trash'] }, folders)).toBe(false);
  expect(isTouched({ ...view, folder: 'flagged' }, { account: 'b', folders: ['x'] })).toBe(true);
});

test('what was just read stays in a filtered list until the filter changes', async () => {
  await mail.carryOut('organize');
  await mail.carryOut('only-unread');
  expect(order()).toEqual([5, 4]);
  expect(menuState(state(), []).other).toEqual(['only-unread']);
  mail.select(only(5));
  await settle();
  mail.messageShown(5);
  await vi.advanceTimersByTimeAsync(1_000);
  fake.places.get('a INBOX')?.unshift(6);
  fake.unread.add(6);
  await changed();
  expect(order()).toEqual([6, 5, 4]);
  expect(selected()).toEqual([5]);
  // What has gone elsewhere does not stay.
  await mail.carryOut('delete');
  expect(order()).toEqual([6, 4]);

  mail.select(only(4));
  await mail.carryOut('read');
  expect(order()).toEqual([6, 4]);
  await mail.carryOut('only-flagged');
  await mail.carryOut('only-flagged');
  await settle();
  expect(order()).toEqual([6]);
  mail.showEverything();
  await settle();
  expect(order()).toHaveLength(5);
});

test('a filter holds in a search and after it, and goes off with another mailbox', async () => {
  await mail.carryOut('only-unread');
  mail.setSearchText('Subject');
  await vi.advanceTimersByTimeAsync(150);
  expect(fake.calls.list.mock.lastCall?.[0]).toMatchObject({
    text: 'Subject',
    filters: ['unread'],
  });
  expect(order()).toEqual([5, 4]);
  await mail.carryOut('only-flagged');
  mail.endSearch();
  await settle();
  expect(state().list?.view.filters).toEqual(['unread', 'flagged']);
  mail.openFolder('a', 'Work');
  expect(state().list?.view.filters).toEqual([]);
});

test('what the servers find joins the results, unless the search is another one by then', async () => {
  const answers = [held<ServerFindings>(), held<ServerFindings>()];
  for (const { promise } of answers) fake.calls.searchServers.mockImplementationOnce(() => promise);
  mail.setSearchText('Subject 5');
  await vi.advanceTimersByTimeAsync(150);
  expect(order()).toEqual([5, 50]);
  mail.searchServers();
  expect(state().serverSearch).toMatchObject({ isRunning: true });
  // Another filter is still the same search.
  await mail.carryOut('only-flagged');
  await mail.carryOut('only-flagged');
  const failures = [{ account: 'b', reason: 'Away.' }];
  answers[0]?.resolve({ found: [30], cut: ['a'], failures });
  await settle();
  expect(order()).toEqual([5, 50, 30]);
  expect(state().serverSearch).toMatchObject({ isRunning: false, count: 1, cut: ['a'], failures });

  mail.searchServers();
  mail.setSearchText('Subject 1');
  await vi.advanceTimersByTimeAsync(150);
  expect(fake.calls.stopServerSearch).toHaveBeenCalledOnce();
  answers[1]?.resolve({ found: [40], cut: [], failures: [] });
  await settle();
  expect(order()).not.toContain(40);
  expect(state().serverSearch).toBeUndefined();
});

test('a folder gets a name that fits, or says what is wrong with it', async () => {
  mail.openFolder('a', 'Work');
  await settle();
  await mail.carryOut('new-folder');
  const place = { renamed: undefined, account: 'a', parent: 'Work' };
  expect(state().dialog).toMatchObject({ kind: 'name-folder', ...place });
  await mail.nameFolder(place, 'a/b');
  expect(state().dialog).toMatchObject({ error: 'The name must not have “/” in it.' });
  expect(fake.calls.createFolder).not.toHaveBeenCalled();
  fake.calls.createFolder.mockRejectedValueOnce(failure('folder-not-created', 'It says: “No”'));
  await mail.nameFolder(place, 'Plans');
  expect(state().dialog).toMatchObject({ error: 'It says: “No”', isBusy: false });
  await mail.nameFolder(place, ' Plans ');
  expect(fake.calls.createFolder).toHaveBeenLastCalledWith('a', 'Work/Plans');
  expect(state().dialog).toBeUndefined();
  expect(state().layout.openFolders).toEqual(['a\nWork']);

  // The list of the folder stays open under the new name.
  await mail.carryOut('rename-folder');
  const { dialog } = state();
  if (dialog?.kind !== 'name-folder') throw new Error('Nothing asks for a name');
  expect(dialog.renamed?.path).toBe('Work');
  await mail.nameFolder(dialog, 'Office');
  expect(state().list?.view).toMatchObject({ account: 'a', folder: 'Office' });
  expect(state().layout.openFolders).toEqual(['a\nOffice']);
});

test('a folder is deleted after a yes to the number that the server has', async () => {
  mail.openFolder('a', 'Work');
  await settle();
  const looking = held<FolderContents>();
  fake.calls.lookIntoFolder.mockImplementationOnce(() => looking.promise);
  await mail.carryOut('delete-folder');
  expect(state().dialog).toMatchObject({ kind: 'delete-folder', isBusy: true });
  const contents = { count: 7, uidNext: 8, uidValidity: 1 };
  looking.resolve(contents);
  await settle();
  const { dialog } = state();
  expect(dialog).toMatchObject({ kind: 'delete-folder', isBusy: false, contents });
  expect(fake.calls.deleteFolder).not.toHaveBeenCalled();
  if (dialog && 'answer' in dialog) dialog.answer(true);
  await settle();
  expect(fake.calls.deleteFolder).toHaveBeenCalledExactlyOnceWith('a', 'Work', contents);
  expect(state().notice?.text).toBe('Deleted the folder Work');
  expect(state().list?.view.folder).toBe('INBOX');
});

test('no question is left when a folder cannot be deleted, and nothing happens after a no', async () => {
  mail.openFolder('a', 'Work');
  await settle();
  fake.calls.lookIntoFolder.mockRejectedValueOnce(failure('folder-not-deleted', 'There is more.'));
  await mail.carryOut('delete-folder');
  await settle();
  expect(state().dialog).toBeUndefined();
  expect(problems()).toEqual(['There is more.']);
  const looking = held<FolderContents>();
  fake.calls.lookIntoFolder.mockImplementationOnce(() => looking.promise);
  await mail.carryOut('delete-folder');
  const { dialog } = state();
  if (dialog && 'answer' in dialog) dialog.answer(false);
  looking.resolve({ count: 0, uidNext: 1, uidValidity: 1 });
  await settle();
  expect(state().dialog).toBeUndefined();
  expect(fake.calls.deleteFolder).not.toHaveBeenCalled();
});

test('emptying Trash deletes the messages that were counted, and none that came after', async () => {
  fake.places.set('a Trash', [42, 41]);
  fake.places.set('b Trash', [43]);
  mail.openFolder(allAccounts, 'inbox');
  await settle();
  await mail.carryOut('empty-trash');
  await settle();
  const { dialog } = state();
  expect(dialog).toMatchObject({ kind: 'empty-folder', role: 'trash', count: 3 });
  fake.places.get('a Trash')?.unshift(44);
  if (dialog && 'answer' in dialog) dialog.answer(true);
  await settle();
  expect(acts()).toEqual([
    ['a', 'Trash', [42, 41], { type: 'delete-forever' }],
    ['b', 'Trash', [43], { type: 'delete-forever' }],
  ]);
  expect(fake.places.get('a Trash')).toEqual([44]);
  await mail.carryOut('empty-junk');
  await settle();
  expect(state()).toMatchObject({ dialog: undefined, notice: { text: 'Junk is empty.' } });
});

test('only folders of the user can be renamed or deleted', async () => {
  const offered = () => menuState(state(), []).enabled.filter((name) => name.endsWith('-folder'));
  expect(offered()).toEqual(['new-folder']);
  mail.openFolder('a', 'Work');
  await settle();
  expect(offered()).toEqual(['new-folder', 'rename-folder', 'delete-folder']);
  mail.openFolder('a', 'Trash');
  await settle();
  await mail.carryOut('delete-folder');
  expect(state().dialog).toBeUndefined();
});
