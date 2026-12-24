import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

const root = join(import.meta.dirname, '..');
let project: string;

// A copy of the project, so that invented packages can stand beside the installed ones.
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'macmail-build-'));
  for (const name of ['src', 'scripts', 'package.json']) {
    cpSync(join(root, name), join(project, name), { recursive: true });
  }
  mkdirSync(join(project, 'node_modules'));
  for (const name of readdirSync(join(root, 'node_modules'))) {
    symlinkSync(join(root, 'node_modules', name), join(project, 'node_modules', name));
  }
  const signer = ['-c', 'user.name=Test', '-c', 'user.email=t@example.com'];
  run('git', 'init', '-q');
  run('git', ...signer, 'commit', '-q', '--allow-empty', '-m', 'start');
});
afterEach(() => rmSync(project, { recursive: true }));

function run(command: string, ...args: string[]): void {
  execFileSync(command, args, { cwd: project, stdio: 'pipe' });
}

/** Adds packages that hold one file each. The lockfile lists them as build tools, or not. */
function addPackages(files: Record<string, string>, dev: boolean): void {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  for (const [path, content] of Object.entries(files)) {
    const [name = ''] = path.split('/');
    mkdirSync(join(project, 'node_modules', name));
    writeFileSync(join(project, 'node_modules', path), content);
    lock.packages[`node_modules/${name}`] = { version: '1.0.0', ...(dev ? { dev } : {}) };
  }
  writeFileSync(join(project, 'package-lock.json'), JSON.stringify(lock));
}

test('no file of a build tool gets into the app, whatever its kind', () => {
  const files = {
    'test-script/a.js': 'export default () => document.title;',
    'test-style/a.css': '.a { color: red }',
    'test-import/a.css': '.b { color: red }',
    'test-font/a.woff2': 'font',
    'test-picture/a.png': 'picture',
  };
  const renderer = join(project, 'src', 'renderer');
  const style = readFileSync(join(renderer, 'index.css'), 'utf8');
  writeFileSync(
    join(renderer, 'index.css'),
    `@import 'test-import/a.css';
    @font-face { font-family: a; src: url('../../node_modules/test-font/a.woff2') }
    .c { background: url('../../node_modules/test-picture/a.png') }
    ${style}`,
  );
  appendFileSync(
    join(renderer, 'index.ts'),
    "\nimport 'test-style/a.css';\nimport title from 'test-script/a.js';\ntitle();\n",
  );
  const build = () => run('node', 'scripts/build.ts');

  addPackages(files, true);
  for (const path of Object.keys(files)) {
    expect(build).toThrow(`node_modules/${path.split('/')[0]}`);
  }
  for (const path of Object.keys(files)) {
    rmSync(join(project, 'node_modules', path.split('/')[0] ?? ''), { recursive: true });
  }
  addPackages(files, false);
  build();
}, 60_000);
