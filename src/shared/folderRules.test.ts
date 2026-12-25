import { expect, test } from 'vitest';
import { isFixed, nameProblem, parentPath, pathIn } from './folderRules.ts';
import type { FolderRole } from './mail.ts';

const folder = (path: string, role: FolderRole | null = null) => ({ path, delimiter: '/', role });

test('what the app or the server needs cannot be renamed or deleted', () => {
  const folders = [
    folder('INBOX', 'inbox'),
    folder('INBOX/Team'),
    folder('Travel'),
    folder('Mail'),
    folder('Mail/Sent', 'sent'),
    folder('[Gmail]'),
    folder('[Gmail]/All Mail', 'all'),
    folder('[Gmail]/Important'),
  ];
  const free = folders.filter((one) => !isFixed(one, folders)).map(({ path }) => path);
  expect(free).toEqual(['INBOX/Team', 'Travel']);
  // Elsewhere there is nothing of Gmail's, and a server can have no folders in folders.
  expect(isFixed(folder('[Gmail]/Important'), [folder('INBOX', 'inbox')])).toBe(false);
  expect(isFixed({ ...folder('Travel'), delimiter: '' }, [folder('All', 'all')])).toBe(false);
});

test('a name that no server can have, or that is taken, is refused in words', () => {
  const folders = [folder('INBOX', 'inbox'), folder('Work'), folder('Work/Plans')];
  const problem = (name: string, parent?: string) =>
    nameProblem(name, pathIn(parent === undefined ? undefined : folder(parent), name), folders);
  expect(problem('  ')).toBe('Type a name for the folder.');
  expect(problem('a/b')).toBe('The name must not have “/” in it.');
  expect(problem('a*')).toBe('The name must not have *, %, " or \\ in it.');
  expect(problem('a\nb')).toBe('The name must not have *, %, " or \\ in it.');
  expect(problem('x'.repeat(201))).toBe('The name is too long.');
  expect(problem('work')).toBe('There is a folder “work” already.');
  expect(problem('Plans', 'Work')).toBe('There is a folder “Plans” already.');
  expect(problem('Plans')).toBe(undefined);
  expect(problem('Größe & Maß 2026')).toBe(undefined);
});

test('the parent of a folder is the path before its last part', () => {
  expect(parentPath(folder('Work/Plans/Old'))).toBe('Work/Plans');
  expect(parentPath(folder('Work'))).toBe('');
  expect(parentPath({ path: 'a.b', delimiter: '' })).toBe('');
});
