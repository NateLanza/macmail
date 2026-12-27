import { vi } from 'vitest';
import type { CallFailure } from '../shared/callError.ts';
import type { MenuState } from '../shared/commands.ts';
import type { DraftSummary } from '../shared/drafts.ts';
import {
  allAccounts,
  type ListQuery,
  type Mailbox,
  type RowIds,
  type ServerFindings,
} from '../shared/lists.ts';
import type {
  Account,
  FolderRole,
  FoundMessage,
  MailAction,
  MailEvent,
  MailFolder,
  NewMailTarget,
  ReadableMessage,
  SearchQuery,
} from '../shared/mail.ts';
import type { PictureAnswer } from '../shared/pictures.ts';
import type { ReadingSettings } from '../shared/settings.ts';

/** Helpers for the tests of what the main window does. */

export const failure = (code: string, message: string, role?: FolderRole) =>
  ({ code, message, ...(role ? { role } : {}) }) as CallFailure;

/** An engine with two accounts that does what it is asked at once, or when a test lets it. */
export function fakeMail() {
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
  /** Messages that belong together, newest first. */
  const conversations: number[][] = [];
  /** The addresses that messages are from, where a test needs them. */
  const senders = new Map<number, string>();
  const undos: (() => void)[] = [];
  let tell: (event: MailEvent) => void = () => {};
  const settings = {
    now: { marksRead: 'after-a-second', isByConversation: true } as ReadingSettings,
  };
  let tellSettings: (settings: ReadingSettings) => void = () => {};
  let chooseNewMail: (target: NewMailTarget) => void = () => {};
  const changeSettings = (change: Partial<ReadingSettings>) => {
    settings.now = { ...settings.now, ...change };
    tellSettings(settings.now);
  };

  const row = (id: number) => ({
    id,
    subject: `Subject ${id}`,
    from: senders.has(id) ? [{ name: '', address: senders.get(id) ?? '' }] : [],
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
  const placeWith = (id: number) => {
    const [key = ''] = [...places].find(([, ids]) => ids.includes(id)) ?? [];
    const [account = '', path = ''] = key.split(' ');
    return { account, path };
  };
  const listRow = (id: number) => {
    const { account, path } = placeWith(id);
    return { ...row(id), account, folders: [path], count: 1 };
  };
  const listed = async ({ account, folder, text, isEverywhere }: ListQuery): Promise<number[]> => {
    if (text !== null) {
      const place = isEverywhere || account === allAccounts ? {} : { account, folder };
      const { messages } = await calls.search({ text, ...place, offset: 0, limit: 1_000 });
      return messages.map(({ id }) => id);
    }
    if (account !== allAccounts) return calls.messageIds(account, folder);
    const keys = [...places.keys()].filter((key) => roles[key.split(' ')[1] ?? ''] === folder);
    return keys.flatMap((key) => places.get(key) ?? []).sort((a, b) => b - a);
  };
  const list = async (query: ListQuery): Promise<RowIds[]> => {
    const ids = [...new Set([...(await listed(query)), ...query.found])];
    const shown = ids.filter(
      (id) => !query.filters.includes('unread') || unread.has(id) || query.kept.includes(id),
    );
    if (!query.isByConversation) return shown;
    return shown.flatMap((id): RowIds[] => {
      const together = conversations.find((one) => one.includes(id)) ?? [id];
      const there = together.filter((one) => shown.includes(one));
      if (there[0] !== id) return [];
      return there.length > 1 ? [there] : [id];
    });
  };
  const placesToFile = async (_mailbox: Mailbox, ids: number[]) => {
    const found = Map.groupBy(ids, (id) => Object.values(placeWith(id)).join(' '));
    return [...found].map(([key, ids]) => {
      const [account = '', folder = ''] = key.split(' ');
      return { account, folder, ids };
    });
  };
  const conversation = async (_mailbox: Mailbox, ids: number[]) => {
    const all = conversations.find((one) => one.includes(ids[0] ?? 0)) ?? ids;
    return all.toReversed().flatMap((id) => {
      const { path } = placeWith(id);
      const isContext = !ids.includes(id);
      if (isContext && path !== 'Sent') return [];
      return [{ ...listRow(id), folder: path, isContext }];
    });
  };
  const calls = {
    list: vi.fn(list),
    rows: vi.fn(async (rows: number[][]) =>
      rows.map((ids) => ({ ...listRow(ids[0] ?? 0), count: ids.length })),
    ),
    placesToFile: vi.fn(placesToFile),
    conversation: vi.fn(conversation),
    countFlagged: vi.fn(async () => 0),
    searchServers: vi.fn(
      async (_mailbox: Mailbox, _text: string): Promise<ServerFindings> => ({
        ...{ found: [], cut: [], failures: [] },
      }),
    ),
    stopServerSearch: vi.fn(async () => {}),
    renameFolder: vi.fn(async (id: string, path: string, newPath: string) => {
      places.set(`${id} ${newPath}`, places.get(`${id} ${path}`) ?? []);
      places.delete(`${id} ${path}`);
      return newPath;
    }),
    lookIntoFolder: vi.fn(async (id: string, path: string) => ({
      ...{ count: places.get(`${id} ${path}`)?.length ?? 0, uidNext: 9, uidValidity: 1 },
    })),
    deleteFolder: vi.fn(async (id: string, path: string) => {
      places.delete(`${id} ${path}`);
    }),
    openFolderMenu: vi.fn(async (): Promise<string | null> => null),
    accounts: vi.fn(async () => accounts),
    folders: vi.fn(async (id: string) => foldersOf(id)),
    messageIds: vi.fn(async (id: string, folder: string) => places.get(`${id} ${folder}`) ?? []),
    message: vi.fn(async (id: number) => ({ ...row(id), cc: [], bcc: [] })),
    readMessage: vi.fn(
      async (id: number): Promise<Partial<ReadableMessage>> => ({
        ...{ id, text: `Text ${id}`, html: null, attachments: [] },
      }),
    ),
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
    openMessageMenu: vi.fn(async (_: MenuState): Promise<string | null> => null),
    loadPictures: vi.fn(
      async (_id: number, _addresses: string[], _isAsked: boolean): Promise<PictureAnswer> => ({
        pictures: null,
        sender: null,
      }),
    ),
    allowPicturesFrom: vi.fn(async () => {}),
    printMessage: vi.fn(async () => {}),
    readingSettings: vi.fn(async () => settings.now),
    // The main process tells every window, also the one that has asked for it.
    organize: vi.fn(async (isByConversation: boolean) => changeSettings({ isByConversation })),
    onMailEvent: (listener: typeof tell) => {
      tell = listener;
      return () => {};
    },
    onReadingSettings: (listener: typeof tellSettings) => {
      tellSettings = listener;
      return () => {};
    },
    onNewMailChosen: (listener: typeof chooseNewMail) => {
      chooseNewMail = listener;
      return () => {};
    },
  };
  return {
    calls,
    changeSettings,
    chooseNewMail: (target: NewMailTarget) => chooseNewMail(target),
    places,
    conversations,
    unread,
    accounts,
    senders,
    tell: (event: MailEvent) => tell(event),
  };
}

/** A call that answers when the test says so. */
export function held<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
