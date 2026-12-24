import { join } from 'node:path';
import { expect, test } from 'vitest';
import { findUnfit, isAllowed, wronglyBundled } from './licenses.ts';

const allowed = new Set(['MIT', 'ISC']);

test.each([
  ['MIT', true],
  ['GPL-3.0-only', false],
  ['(GPL-2.0-only OR MIT)', true],
  ['MIT AND GPL-3.0-only', false],
  ['MIT AND ISC', true],
  ['(MIT AND GPL-3.0-only) OR ISC', true],
  ['(MIT OR ISC) AND GPL-3.0-only', false],
  ['GPL-3.0-only AND (ISC OR MIT)', false],
  ['(MIT OR GPL-3.0-only) AND (ISC OR GPL-3.0-only)', true],
  ['GPL-3.0-only WITH some-exception OR MIT', false],
  ['(MIT', false],
  ['', false],
])('%s: %s', (expression, expected) => {
  expect(isAllowed(expression, allowed)).toBe(expected);
});

test('a license that is fine for a build tool may not be fine inside the app', () => {
  const entry = { version: '1.0.0', license: 'MPL-2.0' };
  expect(findUnfit([['node_modules/tool', { ...entry, dev: true }]])).toEqual([]);
  expect(findUnfit([['node_modules/tool', entry]])).toEqual(['tool 1.0.0: MPL-2.0']);
});

test('a package that names no license is refused', () => {
  expect(findUnfit([['node_modules/a/node_modules/@b/c', { version: '2.0.0' }]])).toEqual([
    '@b/c 2.0.0: no license given',
  ]);
});

test('a build tool whose code ends up in the app is named', () => {
  const root = join(import.meta.dirname, '..');
  const modules = [
    `${root}/src/main/main.ts`,
    `${root}/node_modules/@electron/get/dist/index.js`,
    `${root}/node_modules/vite/dist/node/index.js`,
  ];
  expect(wronglyBundled(root, modules)).toEqual([
    'node_modules/@electron/get',
    'node_modules/vite',
  ]);
});
