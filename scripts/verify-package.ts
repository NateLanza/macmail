/**
 * Checks the packed app: it is built for Apple Silicon and opens mail links, unpacking gives back
 * the same files, and it has none of the code that only the whole-app tests use.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import { product } from '../src/shared/product.ts';

const out = join(import.meta.dirname, '..', 'out');
const archive = join(out, `${product.name}-${manifest.version}-arm64.tgz`);

/** One line for each file, folder and link: its path, kind, permissions and content. */
function describeTree(folder: string): string[] {
  const entries = readdirSync(folder, { recursive: true, encoding: 'utf8' }).sort();
  return entries.map((entry) => {
    const path = join(folder, entry);
    const stats = lstatSync(path);
    const mode = (stats.mode & 0o777).toString(8);
    if (stats.isSymbolicLink()) return `${entry} link ${readlinkSync(path)}`;
    if (stats.isDirectory()) return `${entry} folder ${mode}`;
    const hash = createHash('sha256').update(readFileSync(path)).digest('hex');
    return `${entry} file ${mode} ${hash}`;
  });
}

/** Reads the start of a Mach-O file: 0xfeedfacf is a 64-bit Mac program, 0x0100000c is arm64. */
function isAppleSilicon(path: string): boolean {
  const header = Buffer.alloc(8);
  const file = openSync(path, 'r');
  try {
    readSync(file, header, 0, 8, 0);
  } finally {
    closeSync(file);
  }
  return header.readUInt32LE(0) === 0xfeedfacf && header.readUInt32LE(4) === 0x0100000c;
}

const unpacked = mkdtempSync(join(tmpdir(), 'macmail-package-'));
try {
  execFileSync('tar', ['-xzf', archive, '-C', unpacked]);
  const before = describeTree(join(out, 'bundle'));
  const after = describeTree(unpacked);
  const lost = before.filter((line) => !after.includes(line));
  const added = after.filter((line) => !before.includes(line));
  if (lost.length > 0 || added.length > 0) {
    throw new Error(`Unpacking changed files:\n${[...lost, ...added].join('\n')}`);
  }
  const program = join(unpacked, `${product.name}.app`, 'Contents', 'MacOS', product.name);
  if (!isAppleSilicon(program)) throw new Error('The program is not built for Apple Silicon');
  const about = readFileSync(
    join(unpacked, `${product.name}.app`, 'Contents', 'Info.plist'),
    'utf8',
  );
  if (!/<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>mailto<\/string>/.test(about)) {
    throw new Error('The app does not say that it opens mail links');
  }
  const code = readFileSync(
    join(unpacked, `${product.name}.app`, 'Contents', 'Resources', 'app.asar'),
  );
  // The first name shows that this looks in the right place.
  if (!code.includes('resetDemo')) throw new Error('The code of the app was not found');
  const forTests = [
    ...['setDemoServer', 'demo-servers-off', 'servers-off', 'testHooks'],
    ...['testSend', 'testFaults', 'testTaken', 'testSkip', 'SkippingClock'],
    ...['testEngine', 'testNotices', 'testMailNotices', 'testPrints', 'testBadge'],
  ];
  for (const name of forTests) {
    if (code.includes(name)) throw new Error(`The app has code for tests in it: ${name}`);
  }
  const links = before.filter((line) => line.includes(' link ')).length;
  console.log(`Package checked: ${before.length} entries (${links} links), arm64`);
} finally {
  rmSync(unpacked, { recursive: true });
}
