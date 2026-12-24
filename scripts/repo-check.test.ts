import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { checkFile, findPrivate } from './repo-check.ts';

// Each sample is put together here, so that this file does not hold what the check looks for.
const at = (domain: string) => `someone${'@'}${domain}`;
const homePath = ['', 'Users', 'someone', 'Desktop'].join('/');
const projectId = `cmsg${'_01'}ABCDEFGH1234`;
const projectLink = `https://claude${'.ai'}/code/abc`;

test.each([
  ['a real address', at('mail-host.com')],
  ['a real address that contains an example domain', at('example.com.mail-host.com')],
  ['a home folder on a Mac', homePath],
  ['a home folder on Linux', homePath.replace('Users', 'home')],
  ['a home folder on Windows', ['C:', 'Users', 'someone'].join('\\')],
  ['a Windows home folder inside JSON', ['C:', 'Users', 'someone'].join('\\\\')],
  ['a home folder with an accented name', ['', 'Users', 'Émile'].join('/')],
  ['a project id', projectId],
  ['a project link', projectLink],
])('finds %s in text, in UTF-16 and in a file name', (_, sample) => {
  expect(findPrivate('notes.md', Buffer.from(`See ${sample} for it`))).toHaveLength(1);
  const wide = Buffer.from(`See ${sample} for it`, 'utf16le');
  expect(findPrivate('notes.bin', wide)).toHaveLength(1);
  expect(findPrivate('notes.bin', Buffer.concat([Buffer.from([7]), wide]))).toHaveLength(1);
  expect(findPrivate(`copy of ${sample}`, Buffer.from('nothing'))).toHaveLength(1);
});

test('leaves example addresses, placeholders and package names alone', () => {
  const text = [
    at('example.com'),
    at('mail.example.org'),
    at('zoho-like.test'),
    '/Users/example/Library',
    'electron@45.8.2 @types/node@24.9.0',
    'user_01 session_1',
  ].join('\n');
  expect(findPrivate('notes.md', Buffer.from(text))).toEqual([]);
});

test('refuses a large file, except the lockfile', () => {
  const large = Buffer.alloc(600 * 1024, 'a');
  expect(checkFile('big.txt', large)).toEqual(['is larger than 512 KiB']);
  expect(checkFile('package-lock.json', large)).toEqual([]);
});

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'macmail-test-'));
});
afterEach(() => rmSync(folder, { recursive: true }));

const script = join(import.meta.dirname, 'repo-check.ts');

function run(command: string, ...args: string[]): string {
  return execFileSync(command, args, { cwd: folder, encoding: 'utf8', stdio: 'pipe' });
}

function commit(content: string, message = 'step', email = 't@example.com'): void {
  writeFileSync(join(folder, 'notes.md'), content);
  run('git', 'add', '.');
  run('git', '-c', 'user.name=Test', '-c', `user.email=${email}`, 'commit', '-qm', message);
}

test('finds text that a later commit removed', () => {
  run('git', 'init', '-q', '-b', 'main');
  commit('start');
  commit(homePath);
  commit('clean again');
  expect(run('node', script)).toContain('No private-looking text found');
  expect(() => run('node', script, 'HEAD~2..HEAD')).toThrow("a path in someone's home folder");
  expect(run('node', script, 'HEAD~1..HEAD')).toContain('No private-looking text found');
});

test('reads commit messages and the addresses that sign them', () => {
  const session = `Claude-Session: https://claude${'.ai'}/code/session${'_01'}ABCDEFGH1234`;
  const helper = `Co-Authored-By: Claude Opus <noreply${'@'}anthropic.com>`;
  run('git', 'init', '-q', '-b', 'main');
  commit('1');
  commit('2', `step\n\n${helper}\n${session}`, `noreply${'@'}anthropic.com`);
  expect(run('node', script, 'HEAD~1..HEAD')).toContain('No private-looking text found');
  commit('3', `See ${projectId}`);
  expect(() => run('node', script, 'HEAD~1..HEAD')).toThrow('an id from the private project');
  commit('4', `See ${session}`);
  expect(() => run('node', script, 'HEAD~1..HEAD')).toThrow('a link into the private project');
  commit('5', 'step', at('mail-host.com'));
  expect(() => run('node', script, 'HEAD~1..HEAD')).toThrow("a person's own email address");
});

test('the push hook checks what is pushed, not what is checked out', () => {
  const source = join(import.meta.dirname, '..');
  run('git', 'init', '-q', '-b', 'main');
  run('git', 'init', '-q', '--bare', 'remote.git');
  run('git', 'remote', 'add', 'origin', 'remote.git');
  writeFileSync(join(folder, '.gitignore'), 'remote.git\n');
  cpSync(join(source, '.githooks'), join(folder, '.githooks'), { recursive: true });
  mkdirSync(join(folder, 'scripts'));
  cpSync(script, join(folder, 'scripts', 'repo-check.ts'));
  run('git', 'config', 'core.hooksPath', '.githooks');
  commit('start');
  // The first push of all, when the remote has no main to compare with.
  run('git', 'push', '-q', 'origin', 'main');
  run('git', 'checkout', '-qb', 'private');
  commit(homePath);
  run('git', 'checkout', '-q', 'main');
  expect(() => run('git', 'push', '-q', 'origin', 'private')).toThrow('home folder');
  commit('more');
  run('git', 'push', '-q', 'origin', 'main');
  run('git', 'push', '-q', 'origin', 'main:other');
  run('git', 'push', '-q', 'origin', ':other');
});
