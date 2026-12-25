import { expect, test } from 'vitest';
import { assignRoles, type ListedFolder } from './roles.ts';

const folder = (path: string, flags: string[] = [], xlistFlags?: string[]): ListedFolder => ({
  path,
  name: path.split('/').at(-1) ?? path,
  flags,
  ...(xlistFlags ? { xlistFlags } : {}),
});

const roles = (folders: ListedFolder[], isGmail = false) =>
  Object.fromEntries(assignRoles(folders, isGmail));

test('special-use flags come before XLIST, and XLIST before names', () => {
  const folders = [
    folder('INBOX'),
    folder('Sent'),
    folder('Gesendet', ['\\Sent']),
    folder('Trash'),
    folder('Papierkorb', [], ['\\Trash']),
    folder('Entwürfe', ['\\Drafts']),
    folder('Other drafts', [], ['\\Drafts']),
    folder('Junk E-mail'),
  ];
  expect(roles(folders)).toEqual({
    INBOX: 'inbox',
    Gesendet: 'sent',
    Papierkorb: 'trash',
    Entwürfe: 'drafts',
    'Junk E-mail': 'junk',
  });
});

test('knows the older names that XLIST has', () => {
  const folders = [
    folder('A', [], ['\\AllMail']),
    folder('B', [], ['\\Spam']),
    folder('C', [], ['\\Starred']),
  ];
  expect(roles(folders)).toEqual({ A: 'all', B: 'junk', C: 'flagged' });
});

test('a name counts for one folder, the one nearest the top', () => {
  expect(roles([folder('Projects/Sent'), folder('Sent'), folder('Old/Archive')])).toEqual({
    Sent: 'sent',
    'Old/Archive': 'archive',
  });
});

test('a Gmail label is never taken for a special folder', () => {
  const folders = [folder('INBOX'), folder('Archive'), folder('[Gmail]/All Mail', ['\\All'])];
  expect(roles(folders, true)).toEqual({ INBOX: 'inbox', '[Gmail]/All Mail': 'all' });
});
