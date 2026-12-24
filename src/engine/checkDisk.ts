import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DiskCheck } from '../shared/engineCalls.ts';
import { openDurable, readNumberPragma } from './database.ts';

const writes = 50;

/** Writes rows to a throwaway database, reads them back from a second connection, and times it. */
export function checkDisk(directory: string): DiskCheck {
  const folder = mkdtempSync(join(directory, 'self-test-'));
  const path = join(folder, 'check.db');
  try {
    const database = openDurable(path);
    let elapsed: number;
    let fullFlush: boolean;
    try {
      database.exec('CREATE TABLE sample (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT');
      const insert = database.prepare('INSERT INTO sample (body) VALUES (?)');
      const body = 'x'.repeat(2_000);
      const start = performance.now();
      for (let i = 0; i < writes; i += 1) insert.run(body);
      elapsed = performance.now() - start;
      fullFlush =
        readNumberPragma(database, 'synchronous') === 2 &&
        readNumberPragma(database, 'fullfsync') === 1 &&
        readNumberPragma(database, 'checkpoint_fullfsync') === 1;
    } finally {
      database.close();
    }

    const reopened = openDurable(path);
    try {
      const row = reopened.prepare('SELECT count(*) AS rows FROM sample').get();
      if (row?.rows !== writes) throw new Error(`Read back ${row?.rows} rows of ${writes}`);
    } finally {
      reopened.close();
    }
    return { fullFlush, millisecondsPerWrite: elapsed / writes };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
