/**
 * Checks that every package in the lockfile has a license that fits this repository's own, and
 * writes the notices that ship inside the app.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

interface LockedPackage {
  version: string;
  license?: string;
  dev?: boolean;
  devOptional?: boolean;
}

/** Licenses that let their code ship inside the app, as long as the notice goes with it. */
const shippable = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MIT',
  'MIT-0',
]);
/** Also fine for tools that only build and test the app. */
const buildOnly = new Set([...shippable, 'MPL-2.0']);

/**
 * True when the license expression can be met with allowed licenses alone. In these expressions
 * AND binds tighter than OR. Anything the function cannot read counts as not allowed.
 */
export function isAllowed(expression: string, allowed: ReadonlySet<string>): boolean {
  const words = expression.match(/[()]|[^\s()]+/g) ?? [];
  let next = 0;
  let readable = true;

  function either(): boolean {
    let result = both();
    while (words[next] === 'OR') {
      next += 1;
      result = both() || result;
    }
    return result;
  }
  function both(): boolean {
    let result = single();
    while (words[next] === 'AND') {
      next += 1;
      result = single() && result;
    }
    return result;
  }
  function single(): boolean {
    const word = words[next++];
    if (word !== '(') return word !== undefined && allowed.has(word);
    const result = either();
    if (words[next++] !== ')') readable = false;
    return result;
  }

  const result = either();
  return readable && next === words.length && result;
}

function lockedPackages(root: string): [path: string, entry: LockedPackage][] {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, LockedPackage>;
  };
  return Object.entries(lock.packages).filter(([path]) => path !== '');
}

const nameOf = (path: string) => path.replace(/^.*node_modules\//, '');
const ships = (entry: LockedPackage) => !entry.dev && !entry.devOptional;

export function findUnfit(packages: readonly [string, LockedPackage][]): string[] {
  return packages.flatMap(([path, entry]) => {
    const allowed = ships(entry) ? shippable : buildOnly;
    if (entry.license && isAllowed(entry.license, allowed)) return [];
    return [`${nameOf(path)} ${entry.version}: ${entry.license ?? 'no license given'}`];
  });
}

/** Packages whose code is in the app although the lockfile lists them as build tools. */
export function wronglyBundled(root: string, moduleIds: Iterable<string>): string[] {
  const shipped = new Set(
    lockedPackages(root)
      .filter(([, entry]) => ships(entry))
      .map(([path]) => path),
  );
  const bundled = new Set<string>();
  for (const id of moduleIds) {
    const path = /node_modules\/.*(?<=node_modules\/)(?:@[^/]+\/)?[^/]+/.exec(id)?.[0];
    if (path) bundled.add(path);
  }
  return [...bundled].filter((path) => !shipped.has(path));
}

/** The license texts of the packages that ship inside the app. Electron brings its own files. */
export function thirdPartyNotices(root: string): string {
  const notices = lockedPackages(root)
    .filter(([, entry]) => ships(entry))
    .map(([path, entry]) => {
      const folder = join(root, path);
      const files = readdirSync(folder).filter((file) =>
        /^(licen[cs]e|notice|copying)/i.test(file),
      );
      if (files.length === 0) throw new Error(`${nameOf(path)} has no license file to include`);
      const texts = files.map((file) => readFileSync(join(folder, file), 'utf8').trim());
      return `${nameOf(path)} ${entry.version} (${entry.license})\n\n${texts.join('\n\n')}`;
    });
  return [
    'MacMail contains the software below, each part under its own license.',
    'Electron: see LICENSE.electron.txt and LICENSES.chromium.html in this folder.',
    ...notices,
  ].join(`\n\n${'-'.repeat(80)}\n\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const packages = lockedPackages(join(import.meta.dirname, '..'));
  const unfit = findUnfit(packages);
  for (const line of unfit) console.error(`License not on the allowed list: ${line}`);
  if (unfit.length > 0) process.exit(1);
  const shipped = packages.filter(([, entry]) => ships(entry)).length;
  console.log(`Licenses checked: ${packages.length} packages, ${shipped} of them in the app.`);
}
