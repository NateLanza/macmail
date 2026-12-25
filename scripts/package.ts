/**
 * Packs `dist/` into an Apple Silicon app, on Linux or a Mac, and puts it with the install script
 * in one compressed file: `out/MacMail-<version>-arm64.tgz`.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { packager } from '@electron/packager';
import manifest from '../package.json' with { type: 'json' };
import { product } from '../src/shared/product.ts';
import { thirdPartyNotices } from './licenses.ts';

const root = join(import.meta.dirname, '..');
const out = join(root, 'out');
const staging = join(out, 'staging');
const bundle = join(out, 'bundle');

rmSync(out, { recursive: true, force: true });
mkdirSync(staging, { recursive: true });
cpSync(join(root, 'dist'), join(staging, 'dist'), { recursive: true });
writeFileSync(
  join(staging, 'package.json'),
  JSON.stringify({
    name: manifest.name,
    productName: product.name,
    version: manifest.version,
    type: 'module',
    main: manifest.main,
  }),
);

// The checksums come with the `electron` package, which the lockfile pins, so a changed download
// from the release page is refused.
const checksums = createRequire(import.meta.url)('electron/checksums.json') as Record<
  string,
  string
>;
const [packed] = await packager({
  dir: staging,
  out,
  name: product.name,
  platform: 'darwin',
  arch: 'arm64',
  electronVersion: manifest.devDependencies.electron,
  download: { checksums },
  appBundleId: product.bundleId,
  appVersion: manifest.version,
  appCategoryType: 'public.app-category.productivity',
  // macOS offers only programs that name the scheme here as the mail program.
  protocols: [{ name: 'Mail Address', schemes: ['mailto'] }],
  asar: true,
  overwrite: true,
  quiet: true,
});
if (typeof packed !== 'string') throw new Error('The packager returned no folder');

mkdirSync(bundle);
const app = join(bundle, `${product.name}.app`);
renameSync(join(packed, `${product.name}.app`), app);
const resources = join(app, 'Contents', 'Resources');
copyFileSync(join(root, 'LICENSE'), join(resources, 'LICENSE.txt'));
copyFileSync(join(packed, 'LICENSE'), join(resources, 'LICENSE.electron.txt'));
copyFileSync(join(packed, 'LICENSES.chromium.html'), join(resources, 'LICENSES.chromium.html'));
writeFileSync(join(resources, 'THIRD-PARTY-NOTICES.txt'), thirdPartyNotices(root));
copyFileSync(join(root, 'scripts', 'install.sh'), join(bundle, 'install.sh'));

const archive = join(out, `${product.name}-${manifest.version}-arm64.tgz`);
execFileSync('tar', ['-czf', archive, '-C', bundle, `${product.name}.app`, 'install.sh']);
rmSync(staging, { recursive: true });
rmSync(packed, { recursive: true });
console.log(archive);
