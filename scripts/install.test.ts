import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

/**
 * Stands in for the Mac's own tools. Bash reads this file before the script (BASH_ENV), and a
 * function wins over a program with the same name or path. PROGRAMS is the list of running
 * programs. A test adds its own functions to make a tool fail.
 */
const macTools = String.raw`
uname() { case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac; }
/bin/ps() {
  [ "$*" = "-axww -o command=" ] || { echo "ps does not know: $*" >&2; return 1; }
  printf '%s\n' "$PROGRAMS"
}
/usr/bin/plutil() { cat "$4"; }
/usr/bin/ditto() { cp -R "$1" "$2"; }
/usr/bin/xattr() { :; }
/usr/bin/codesign() { :; }
/usr/bin/open() { echo "opened $1"; }
`;

const bundleId = 'io.github.natelanza.macmail';
const other = '/usr/libexec/other --flag';

let folder: string;
let unpacked: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'macmail-install-')));
  unpacked = join(folder, 'unpacked');
  makeApp(unpacked, 'new');
  cpSync(join(import.meta.dirname, 'install.sh'), join(unpacked, 'install.sh'));
});
afterEach(() => rmSync(folder, { recursive: true }));

function makeApp(parent: string, version: string, id = bundleId): void {
  const contents = join(parent, 'MacMail.app', 'Contents');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  writeFileSync(join(contents, 'Info.plist'), id);
  writeFileSync(join(contents, 'MacOS', 'MacMail'), version);
}

/** A folder to install into, with an older MacMail in it. */
function withOldApp(name: string): string {
  makeApp(join(folder, name), 'old');
  return join(folder, name);
}

const program = (destination: string) => `${destination}/MacMail.app/Contents/MacOS/MacMail`;
const version = (destination: string) => readFileSync(program(destination), 'utf8');

function install(args: string[], { programs = other, broken = '' } = {}) {
  writeFileSync(join(folder, 'tools.sh'), `${macTools}\n${broken}\n`);
  return spawnSync('bash', [join(unpacked, 'install.sh'), ...args], {
    cwd: folder,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      BASH_ENV: join(folder, 'tools.sh'),
      PROGRAMS: programs,
    },
  });
}

const hasBash = spawnSync('bash', ['-c', ':']).status === 0;

describe.skipIf(!hasBash)('install.sh', () => {
  test('installs, updates, opens the app, and leaves nothing else behind', () => {
    const apps = join(folder, 'Apps');
    mkdirSync(apps);
    for (const _ of ['install', 'update']) {
      const result = install([apps]);
      expect(result).toMatchObject({ status: 0, stderr: '' });
      expect(result.stdout).toContain(`opened ${apps}/MacMail.app`);
      expect(version(apps)).toBe('new');
      expect(readdirSync(apps)).toEqual(['MacMail.app']);
      writeFileSync(program(apps), 'old');
    }
  });

  test.each([
    ['in a folder with special characters', 'Apps (new) [a]*+.$', ''],
    ['with arguments', 'Apps', ' --user-data-dir=/tmp/x -n'],
    ['with a very long path', `Apps/${'long folder name/'.repeat(12)}Apps`, ''],
  ])('stops when the app is open %s', (_, name, programArguments) => {
    const apps = withOldApp(name);
    const programs = [other, `${program(apps)}${programArguments}`, other].join('\n');
    const result = install([apps, '--no-open'], { programs });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('MacMail is open');
    expect(version(apps)).toBe('old');
  });

  test('stops when the app is open and the folder is given through a link', () => {
    const apps = withOldApp('Apps');
    symlinkSync(apps, join(folder, 'link'));
    // The app itself can be a link too.
    mkdirSync(join(folder, 'More'));
    symlinkSync(join(apps, 'MacMail.app'), join(folder, 'More', 'MacMail.app'));
    for (const name of ['link', 'More']) {
      const result = install([name, '--no-open'], { programs: program(apps) });
      expect(result.stderr).toContain('MacMail is open');
    }
    expect(version(apps)).toBe('old');
  });

  test('goes on when only another copy or a program with a similar name is open', () => {
    const apps = withOldApp('Apps.1');
    const programs = [
      program(join(folder, 'Apps-1')),
      `${program(apps)}-tool`,
      `/bin/tail ${program(apps)}`,
    ].join('\n');
    expect(install([apps, '--no-open'], { programs }).status).toBe(0);
    expect(version(apps)).toBe('new');
  });

  test('takes --no-open before and after the folder', () => {
    const apps = withOldApp('Apps');
    for (const args of [
      ['--no-open', apps],
      [apps, '--no-open'],
    ]) {
      const result = install(args);
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain('opened');
    }
  });

  test.each([
    ['an unknown option', ['--noopen', 'Apps'], 'does not know the option --noopen'],
    ['an unknown option after the folder', ['Apps', '-n'], 'does not know the option -n'],
    ['two folders', ['Apps', 'Apps'], 'one folder only'],
    ['an empty folder name', [''], 'has no name'],
  ])('refuses %s', (_, args, message) => {
    const apps = withOldApp('Apps');
    const result = install(args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(version(apps)).toBe('old');
  });

  test('does not touch a different app with the same name', () => {
    makeApp(join(folder, 'Apps'), 'theirs', 'com.example.other');
    expect(install(['Apps']).stderr).toContain('different app');
    expect(version(join(folder, 'Apps'))).toBe('theirs');
  });

  test('puts the old app back when the new one cannot be moved in', () => {
    const apps = withOldApp('Apps');
    const result = install([apps], {
      broken: 'mv() { case "$1" in *-incoming.app) return 1 ;; esac; command mv "$@"; }',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('the new app cannot be moved');
    expect(result.stdout).not.toContain('installed');
    expect(version(apps)).toBe('old');
    expect(readdirSync(apps)).toEqual(['MacMail.app']);
  });

  test('stops when it cannot tell which programs are running', () => {
    const apps = withOldApp('Apps');
    expect(install([apps], { broken: '/bin/ps() { return 1; }' }).status).toBe(1);
    expect(version(apps)).toBe('old');
  });

  test('leaves the old app alone when it cannot be moved aside', () => {
    const apps = withOldApp('Apps');
    const result = install([apps], { broken: 'mv() { return 1; }' });
    expect(result.status).toBe(1);
    expect(version(apps)).toBe('old');
    expect(readdirSync(apps)).toEqual(['MacMail.app']);
  });

  test('installs the new app even when the old one cannot be deleted', () => {
    const apps = withOldApp('Apps');
    const previous = join(apps, '.MacMail-previous.app');
    // The first deletion clears the way and has to work. The one after the move is refused.
    const result = install([apps], {
      broken: 'rm() { case "$2" in *-previous.app) [ ! -e "$2" ] ;; *) command rm "$@" ;; esac; }',
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain(`The old app is still at ${previous}`);
    expect(version(apps)).toBe('new');
    expect(existsSync(previous)).toBe(true);
  });

  test('a run that was cut off between the two moves loses no app', () => {
    const apps = withOldApp('Apps');
    cpSync(join(apps, 'MacMail.app'), join(apps, '.MacMail-previous.app'), { recursive: true });
    rmSync(join(apps, 'MacMail.app'), { recursive: true });
    expect(install([apps], { broken: '/usr/bin/codesign() { return 1; }' }).status).toBe(1);
    expect(version(apps)).toBe('old');
    expect(readdirSync(apps)).toEqual(['MacMail.app']);
  });
});
