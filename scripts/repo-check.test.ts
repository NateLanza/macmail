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

test.each([
  ['a name with an accent', `ren\u00e9${at('mail-host.com').slice(7)}`],
  ['a name with the accent stored apart', `rene\u0301${at('mail-host.com').slice(7)}`],
  ['a domain with an accent', at('b\u00fcro-host.com')],
  ['a domain in another alphabet', at('\u043f\u043e\u0447\u0442\u0430.\u0440\u0444')],
  ['a domain with a letter right after it', `${at('mail-host.com')}\u00e9`],
  ['a Windows home folder in lower case', ['c:', 'users', 'someone'].join('\\')],
  ['a home folder on a Mac in lower case', homePath.toLowerCase()],
  ['a name that starts like an allowed one', ['', 'Users', 'example,someone'].join('/')],
])('finds %s', (_, sample) => {
  expect(findPrivate('notes.md', Buffer.from(`See ${sample} for it`))).toHaveLength(1);
});

test('an allowed home folder may stand in a sentence', () => {
  const text = 'In /Users/example, and in /home/runner. Or /Users/Shared; or /Users/example?!';
  expect(findPrivate('notes.md', Buffer.from(text))).toEqual([]);
});

test.each([
  ['a@'],
  ['a.'],
  ['a@a.'],
  ['\u00e9'],
  [`${'@'}a1.b1`],
  ['/Users/'],
  ['/Users/example'],
  ['c:\\'],
  ['\\'],
  [','],
])('is fast on a long line of %j', (piece) => {
  const long = piece.repeat(400_000 / piece.length);
  const started = performance.now();
  for (const start of ['', `a${'@'}a.`, `a${'@'}`, 'c:', '/Users/example', '/Users/']) {
    findPrivate('notes.md', Buffer.from(`${start}${long}1`));
  }
  // It takes a fraction of this. A pattern that needs quadratic time takes minutes.
  expect(performance.now() - started).toBeLessThan(4_000);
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

test.each([
  ['a computer name for a domain', `someone${'@'}macbook`, false],
  ['no domain', 'someone', false],
  ['an example domain with a real one after it', at('example.com.mail-host.com'), false],
  ["GitHub's noreply address", `1+someone${'@'}users.noreply.github.com`, true],
  ["GitHub's own address", `noreply${'@'}github.com`, true],
  ['an example address', at('mail.example.org'), true],
])('a commit signed with %s', (_, email, allowed) => {
  run('git', 'init', '-q', '-b', 'main');
  commit('1');
  commit('2', 'step', email);
  const check = () => run('node', script, 'HEAD~1..HEAD');
  if (allowed) expect(check()).toContain('No private-looking text found');
  else expect(check).toThrow("a person's own email address");
});

/** A repository in `folder` with the hook turned on and an empty remote beside it. */
function setUpHook(): void {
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
}

function tag(name: string, message: string, email = 't@example.com', target = 'HEAD'): void {
  const signer = ['-c', 'user.name=Test', '-c', `user.email=${email}`];
  run('git', ...signer, 'tag', '-a', '-m', message, name, target);
}

test('the push hook reads the message and the tagger of a tag', () => {
  setUpHook();
  // The first push of all has no main to compare with, and the later ones do.
  for (const round of ['first', 'later']) {
    tag(`${round}-message`, `See ${homePath}`);
    tag(`${round}-tagger`, 'version', at('mail-host.com'));
    tag(`${round}-around`, 'version', 't@example.com', `${round}-message`);
    tag(`${round}-fine`, 'version', `noreply${'@'}github.com`);
    const push = (name: string) => () => run('git', 'push', '-q', 'origin', name);
    expect(push(`${round}-message`)).toThrow('home folder');
    expect(push(`${round}-tagger`)).toThrow("a person's own email address");
    expect(push(`${round}-around`)).toThrow('home folder');
    push(`${round}-fine`)();
    push('main')();
  }
});

test('the push hook reads the names of branches and tags', () => {
  setUpHook();
  run('git', 'push', '-q', 'origin', 'main');
  run('git', 'tag', projectId);
  tag('fine', 'version');
  for (const pushed of [`main:refs/heads/${projectId}`, projectId, `fine:refs/tags/${projectId}`]) {
    expect(() => run('git', 'push', '-q', 'origin', pushed)).toThrow('an id from the private');
  }
  // A name that stays on this computer is not public.
  run('git', 'push', '-q', 'origin', `${projectId}:refs/tags/fine`);
  // The name inside a tag goes along with it, whatever the tag is called on the server.
  tag(`x-${projectId}`, 'version');
  expect(() => run('git', 'push', '-q', 'origin', `x-${projectId}:refs/tags/other`)).toThrow(
    'an id from the private',
  );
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
