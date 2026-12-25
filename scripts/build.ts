/**
 * Builds the main process, the engine, the preload script and the windows' pages into `dist/`. With
 * `--test-hooks`, the whole-app tests can switch the demo servers off and on, and load a script
 * into a window that lets them use parts of the page's code. The packed app is built without it,
 * and then the code for it is not in the app at all.
 */
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import react from '@vitejs/plugin-react';
import { build, type InlineConfig, type Plugin } from 'vite';
import manifest from '../package.json' with { type: 'json' };
import { measuringFrame, pages, writingFrame } from '../src/shared/bridge.ts';
import { wronglyBundled } from './licenses.ts';

const root = join(import.meta.dirname, '..');
const dist = join(root, 'dist');
const withTestHooks = process.argv.includes('--test-hooks');

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function versionLabel(): string {
  const changed = git('status', '--porcelain') ? ', with uncommitted changes' : '';
  return `${manifest.productName} ${manifest.version} (${git('rev-parse', '--short', 'HEAD')}${changed})`;
}

/** Code that runs under Node: bundled whole, so that the app carries no `node_modules`. */
function nodeBundle(name: 'main' | 'engine', entry: string): InlineConfig {
  return {
    root,
    configFile: false,
    logLevel: 'warn',
    define: {
      BUILD_VERSION: JSON.stringify(versionLabel()),
      TEST_HOOKS: JSON.stringify(withTestHooks),
    },
    ssr: { noExternal: true, external: ['electron'], target: 'node' },
    build: {
      ssr: join(root, entry),
      outDir: join(dist, name),
      target: 'node24',
      minify: false,
      rolldownOptions: { output: { format: 'es', entryFileNames: 'main.js' } },
    },
  };
}

const preload: InlineConfig = {
  root,
  configFile: false,
  logLevel: 'warn',
  ssr: { noExternal: true, external: ['electron'] },
  build: {
    // A sandboxed window can load only a CommonJS preload script, in one file.
    ssr: join(root, 'src/preload/preload.ts'),
    outDir: join(dist, 'preload'),
    minify: false,
    rolldownOptions: { output: { format: 'cjs', entryFileNames: 'preload.cjs' } },
  },
};

/** What Squire asks the page for, which `src/renderer/frameScope.ts` gives it. */
const squireScope =
  'document, window, Element, HTMLElement, HTMLAnchorElement, HTMLDivElement, HTMLInputElement, ' +
  'HTMLLIElement, HTMLOListElement, CharacterData, Text, DocumentFragment, Event';

/**
 * Squire edits the document of the page that it runs in. The text of a message is in a frame where
 * no script runs, so the editor has to work from the page around it. This makes a function of its
 * module, which is given the document of the frame.
 */
const squireForFrames: Plugin = {
  name: 'squire-for-frames',
  transform(code, id) {
    if (!id.endsWith('squire-rte/dist/squire-raw.mjs')) return undefined;
    const [body = '', end] = code.split('var Squire_default = Squire;');
    // Anything else would be another version of Squire, which somebody has to look at first.
    if (
      !end ||
      /^\s*import\b/m.test(body) ||
      !/^\s*export \{\s*Squire_default as default\s*\};\s*$/.test(end)
    ) {
      throw new Error('Squire is not built as it was, so it cannot be wrapped');
    }
    return {
      code: `export default ({ ${squireScope} }) => {\n${body}\nreturn { Squire, removeZWS };\n};`,
      map: null,
    };
  },
};

/** The style files that ended up in the app. The bundler does not name those a style imports. */
const styleFiles = new Set<string>();

const windowPages: InlineConfig = {
  root: join(root, 'src/renderer'),
  base: './',
  configFile: false,
  logLevel: 'warn',
  plugins: [react(), squireForFrames],
  css: {
    postcss: {
      plugins: [
        {
          postcssPlugin: 'note-style-files',
          Once(style) {
            style.walk(({ source }) => {
              if (source?.input.file) styleFiles.add(source.input.file);
            });
          },
        },
      ],
    },
  },
  build: {
    // Fonts and pictures stay files of their own. The window's policy refuses them inside a style,
    // and the check below needs their names.
    assetsInlineLimit: 0,
    outDir: join(dist, 'renderer'),
    emptyOutDir: true,
    target: 'chrome150',
    modulePreload: false,
    rolldownOptions: {
      input: [...Object.values(pages), writingFrame, measuringFrame].map((page) =>
        join(root, 'src/renderer', page),
      ),
      // One flat folder: the window's address handler serves plain file names only.
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: '[name]-[hash].js',
        assetFileNames: '[name][extname]',
      },
    },
  },
};

/** Built by itself, so that the pages are the same files with and without it. */
const testHooks: InlineConfig = {
  root,
  configFile: false,
  logLevel: 'warn',
  plugins: [squireForFrames],
  build: {
    outDir: join(dist, 'renderer'),
    emptyOutDir: false,
    target: 'chrome150',
    modulePreload: false,
    rolldownOptions: {
      input: join(root, 'src/renderer/testHooks.ts'),
      output: { entryFileNames: 'testHooks.js' },
    },
  },
};

rmSync(dist, { recursive: true, force: true });
const outputs = await Promise.all([
  build(nodeBundle('main', 'src/main/main.ts')),
  build(nodeBundle('engine', 'src/engine/main.ts')),
  build(preload),
  build(windowPages),
]);
// After the pages, whose build empties the folder.
if (withTestHooks) await build(testHooks);

// The license check trusts the lockfile to say what ships, so what is bundled has to agree.
const modules = outputs.flat().flatMap((result) => {
  if (!('output' in result)) throw new Error('Expected a finished build');
  // Scripts and the styles they or a page ask for, and then fonts, pictures and other files.
  return result.output.flatMap((file) =>
    file.type === 'chunk' ? file.moduleIds : file.originalFileNames,
  );
});
if (modules.length === 0) throw new Error('The build did not say what it bundled');
const wrong = wronglyBundled(root, [...modules, ...styleFiles]);
if (wrong.length > 0) {
  throw new Error(`In the app but listed under devDependencies: ${wrong.join(', ')}`);
}
