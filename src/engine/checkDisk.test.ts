import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { checkDisk } from './checkDisk.ts';
import { openDurable, readNumberPragma } from './database.ts';

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'macmail-test-'));
});
afterEach(() => rmSync(folder, { recursive: true }));

test('a durable database flushes every commit fully', () => {
  const database = openDurable(join(folder, 'a.db'));
  try {
    expect(readNumberPragma(database, 'synchronous')).toBe(2);
    expect(readNumberPragma(database, 'fullfsync')).toBe(1);
    expect(readNumberPragma(database, 'checkpoint_fullfsync')).toBe(1);
    expect(readNumberPragma(database, 'foreign_keys')).toBe(1);
  } finally {
    database.close();
  }
});

test('the disk check reports its timing and leaves nothing behind', () => {
  const result = checkDisk(folder);
  expect(result.fullFlush).toBe(true);
  expect(result.millisecondsPerWrite).toBeGreaterThan(0);
  expect(readdirSync(folder)).toEqual([]);
});

test('the disk check fails when it cannot write', () => {
  expect(() => checkDisk(join(folder, 'missing'))).toThrow();
});
