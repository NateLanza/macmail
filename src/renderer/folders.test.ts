import { expect, test } from 'vitest';
import type { Account, FolderRole, MailFolder } from '../shared/mail.ts';
import {
  type FolderNode,
  folderChoices,
  folderCount,
  folderKey,
  folderName,
  folderTree,
  placeNames,
  placeOf,
  visibleRows,
} from './folders.ts';

function folder(path: string, role: FolderRole | null = null, more: Partial<MailFolder> = {}) {
  const name = path.split('/').at(-1) ?? path;
  const usual = { delimiter: '/', selectable: true, total: 9, unread: 2 };
  return { path, name, role, ...usual, ...more } satisfies MailFolder;
}

const gmail = [
  folder('INBOX', 'inbox'),
  folder('Receipts'),
  folder('[Gmail]', null, { selectable: false }),
  folder('[Gmail]/All Mail', 'all'),
  folder('[Gmail]/Drafts', 'drafts'),
  folder('[Gmail]/Sent Mail', 'sent'),
  folder('[Gmail]/Spam', 'junk'),
  folder('[Gmail]/Starred', 'flagged'),
  folder('[Gmail]/Trash', 'trash'),
];

/** The names, with those of the folders inside in brackets. */
const outline = (nodes: readonly FolderNode[]): string =>
  nodes
    .map(({ folder, children }) => {
      const inside = children.length > 0 ? ` (${outline(children)})` : '';
      return folderName(folder) + inside;
    })
    .join(', ');

test('the special folders come first, in one order and with their usual names', () => {
  expect(outline(folderTree(gmail))).toBe(
    'Inbox, Flagged, Drafts, Sent, All Mail, Junk, Trash, Receipts',
  );
  // Gmail's folder for them is there once it holds another one.
  expect(outline(folderTree([...gmail, folder('[Gmail]/Important')]))).toMatch(
    /Trash, \[Gmail\] \(Important\), Receipts$/,
  );
});

test('the own folders are a tree in the order of their names', () => {
  const folders = [
    folder('Work/Budget 10'),
    folder('work b'),
    folder('Work'),
    folder('Work/Budget 9'),
    folder('Work/Missing/Deep'),
    folder('INBOX', 'inbox'),
    folder('INBOX/Below'),
    folder('A.B', null, { delimiter: '' }),
  ];
  expect(outline(folderTree(folders))).toBe(
    'Inbox, A.B, Below, Work (Budget 9, Budget 10, Deep), work b',
  );
});

test('the numbers are those that mean something', () => {
  expect(gmail.map(folderCount)).toEqual([2, 2, 2, 2, 9, 0, 2, 2, 0]);
});

test('only what is open can be reached with the arrow keys', () => {
  const account: Account = {
    id: 'a',
    name: 'A',
    address: 'a@example.com',
    status: { state: 'up-to-date' },
  };
  const folders = { a: [folder('Work'), folder('Work/Budget')] };
  const paths = (open: string[]) =>
    visibleRows([account, { ...account, id: 'b' }], folders, new Set(open)).map(
      ({ node, parent }) => [node.folder.path, parent],
    );
  expect(paths([])).toEqual([['Work', undefined]]);
  const key = folderKey('a', 'Work');
  expect(paths([key])).toEqual([
    ['Work', undefined],
    ['Work/Budget', key],
  ]);
});

test('a found message is filed from the Inbox or a label before All Mail', () => {
  expect(placeOf(['[Gmail]/All Mail', 'INBOX', 'Receipts'], gmail)).toBe('INBOX');
  expect(placeOf(['[Gmail]/All Mail', '[Gmail]/Starred', 'Receipts'], gmail)).toBe('Receipts');
  expect(placeOf(['[Gmail]/All Mail'], gmail)).toBe('[Gmail]/All Mail');
  expect(placeOf([], gmail)).toBe('');
});

test('All Mail is only named for a message that is nowhere else', () => {
  expect(placeNames(['[Gmail]/All Mail', 'INBOX', 'Receipts'], gmail)).toBe('Inbox, Receipts');
  expect(placeNames(['[Gmail]/All Mail'], gmail)).toBe('All Mail');
});

test('folders to move to are found by any words of their path', () => {
  const folders = [...gmail, folder('Work'), folder('Work/Budget 2026')];
  const found = (typed: string, from?: string) =>
    folderChoices(folders, from, typed).map(({ name, above }) => [above, name].join('>'));
  expect(found('', 'INBOX')).not.toContain('>Inbox');
  expect(found('')).toContain('>Inbox');
  expect(found('')).not.toContain('>[Gmail]');
  expect(found('budg wor')).toEqual(['Work>Budget 2026']);
  expect(found('JUNK')).toEqual(['>Junk']);
  // The name that the server uses is known too.
  expect(found('spam')).toEqual(['>Junk']);
  expect(found('nowhere')).toEqual([]);
});
