import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Cache } from '../cache/cache.ts';
import { openCache } from '../cache/schema.ts';
import { TestClock } from '../clock.ts';
import { DownloadBudget } from './budget.ts';

const minute = 60_000;
const megabyte = 1_000_000;

let database: DatabaseSync;
let clock: TestClock;
beforeEach(() => {
  database = openCache(':memory:');
  clock = new TestClock(Date.UTC(2026, 0, 15, 12));
});
afterEach(() => database.close());

const budget = (kind: 'gmail' | 'zoho' | 'other') =>
  new DownloadBudget(new Cache(database), clock, kind, kind);

test('Zoho gets 100 MB in any 15 minutes', () => {
  const zoho = budget('zoho');
  zoho.count(60 * megabyte);
  clock.advance(5 * minute);
  zoho.count(40 * megabyte - 1);
  expect(zoho.wait()).toBe(0);
  zoho.count(1);
  // The first 60 MB count until every moment of their minute is 15 minutes ago.
  expect(zoho.wait()).toBe(11 * minute);
  expect(budget('zoho').wait()).toBe(11 * minute);
  clock.advance(11 * minute - 1);
  expect(zoho.wait()).toBe(1);
  clock.advance(1);
  expect(zoho.wait()).toBe(0);
  zoho.count(60 * megabyte);
  expect(zoho.wait()).toBe(5 * minute);
});

test('Gmail gets 1,000 MB in any 24 hours', () => {
  const gmail = budget('gmail');
  gmail.count(999 * megabyte);
  clock.advance(23 * 60 * minute);
  expect(gmail.wait()).toBe(0);
  gmail.count(megabyte);
  expect(gmail.wait()).toBe(61 * minute);
});

test('other accounts have no limit, and each account counts for itself', () => {
  const other = budget('other');
  other.count(1e12);
  expect(other.wait()).toBe(0);
  budget('gmail').count(1000 * megabyte);
  expect(budget('gmail').wait()).toBeGreaterThan(0);
  expect(budget('zoho').wait()).toBe(0);
});
