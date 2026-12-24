/**
 * Installs the packed app on this Mac the way its owner does, opens it, and reads its self-test.
 * It replaces /Applications/MacMail.app, so it is meant for a test machine.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import manifest from '../package.json' with { type: 'json' };
import { product } from '../src/shared/product.ts';
import { type CheckId, type CheckResult, formatReport } from '../src/shared/selfTest.ts';

/** A person has to allow notifications, so a test machine can only show that result. */
const mustPass: readonly CheckId[] = ['system', 'signature', 'keychain', 'disk'];

const archive = join(
  import.meta.dirname,
  '..',
  'out',
  `${product.name}-${manifest.version}-arm64.tgz`,
);
const installed = `/Applications/${product.name}.app`;
const folder = mkdtempSync(join(tmpdir(), 'macmail-mac-check-'));

function run(command: string, ...args: string[]): void {
  execFileSync(command, args, { stdio: 'inherit', timeout: 180_000 });
}

async function waitUntil(isTrue: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (isTrue()) return;
    await pause(500);
  }
  throw new Error('Waited 30 seconds for the app to open');
}

try {
  run('tar', '-xzf', archive, '-C', folder);
  // A browser marks what it downloads, and macOS refuses to open a marked app that is not from a
  // registered developer. Unpacking in Finder marks the install script too.
  run('xattr', '-rw', 'com.apple.quarantine', '0083;00000000;Browser;', folder);
  // The second run is an update over the first.
  run('bash', join(folder, 'install.sh'), '--no-open');
  run('bash', join(folder, 'install.sh'), '--no-open');

  const report = join(folder, 'report.json');
  run('open', '-n', '-W', installed, '--args', `--self-test-report=${report}`);
  const { version, results } = JSON.parse(readFileSync(report, 'utf8')) as {
    version: string;
    results: CheckResult[];
  };
  console.log(formatReport(version, results));
  const missing = mustPass.filter(
    (id) => results.find((result) => result.id === id)?.status !== 'pass',
  );
  if (missing.length > 0) throw new Error(`Did not pass: ${missing.join(', ')}`);

  // An open app must not be replaced, however the folder is written.
  const program = `${installed}/Contents/MacOS/${product.name}`;
  run('open', '-n', installed);
  await waitUntil(() => spawnSync('pgrep', ['-f', `^${program}`]).status === 0);
  const link = join(folder, 'link (to the same folder)');
  symlinkSync('/Applications', link);
  const updates = ['/Applications/', link].map((destination) =>
    spawnSync('bash', [join(folder, 'install.sh'), destination, '--no-open'], { encoding: 'utf8' }),
  );
  spawnSync('pkill', ['-f', `^${program}`]);
  for (const { status, stderr } of updates) {
    if (status !== 1 || !stderr.includes('MacMail is open')) {
      throw new Error(`The install script did not stop for an open app: ${stderr}`);
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
