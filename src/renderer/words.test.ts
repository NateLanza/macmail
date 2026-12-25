import { expect, test } from 'vitest';
import {
  fileSize,
  inside,
  listDate,
  messages,
  nameOf,
  oneLine,
  statusDetails,
  statusText,
  subjectOf,
  whatFailed,
  whatWasDone,
} from './words.ts';

test('dates are as Apple Mail writes them', () => {
  const now = new Date(2026, 2, 11, 9, 30).getTime();
  const at = (...parts: [number, number, number, number, number]) =>
    listDate(new Date(...parts).getTime(), now, 'en-US').replace(/\s/g, ' ');
  expect(at(2026, 2, 11, 0, 5)).toBe('12:05 AM');
  expect(at(2026, 2, 10, 23, 59)).toBe('Yesterday');
  expect(at(2026, 2, 10, 0, 0)).toBe('Yesterday');
  // The clocks change in many places between these two days.
  expect(at(2026, 2, 5, 12, 0)).toBe('Thursday');
  expect(at(2026, 2, 4, 23, 59)).toBe('3/4/26');
  expect(at(2025, 11, 31, 12, 0)).toBe('12/31/25');
  // A sender or a server whose clock is ahead.
  expect(at(2026, 2, 12, 1, 0)).toBe('3/12/26');
});

test('sizes are as the Finder counts them', () => {
  const sizes = [0, 1, 999, 1_000, 48_200, 999_499, 999_500, 2_340_000, 250_000_000, 3e9, 5e12];
  expect(sizes.map((size) => fileSize(size, 'en-US'))).toEqual([
    '0 bytes',
    '1 byte',
    '999 bytes',
    '1 KB',
    '48 KB',
    '999 KB',
    '1 MB',
    '2.3 MB',
    '250 MB',
    '3 GB',
    '5,000 GB',
  ]);
});

test('texts of strangers fit into one line', () => {
  expect(oneLine('a\r\n\tb\u0000c   d')).toBe('a b c d');
  expect(oneLine('x'.repeat(10_000))).toHaveLength(500);
  expect(subjectOf(' \n ')).toBe('(No Subject)');
  expect(nameOf({ name: ' ', address: 'a@example.com' })).toBe('a@example.com');
});

test('a name that turns the writing direction around cannot reach the words after it', () => {
  expect(inside('Work')).toBe('Work');
  expect(inside('Work\u202e')).toBe('\u2068Work\u202e\u2069');
  expect(inside('דואר')).toBe('\u2068דואר\u2069');
  expect(whatWasDone('move', 2, '\u202egro')).toBe('Moved 2 messages to \u2068\u202egro\u2069');
});

test('says what was done and what was not', () => {
  expect(whatWasDone('archive', 3, '')).toBe('Archived 3 messages');
  expect(whatWasDone('unflag', 1, '')).toBe('Removed the flag from 1 message');
  expect(whatFailed({ action: 'trash', reason: 'It is locked.' }, 1, 'Gmail demo')).toBe(
    '1 message could not be moved to Trash in Gmail demo. It is locked.',
  );
  expect(messages(1_234)).toBe(`${(1_234).toLocaleString()} messages`);
});

test('an account says something only when there is something to say', () => {
  expect(statusText({ state: 'up-to-date' })).toBe('');
  expect(statusText({ state: 'checking' })).toBe('');
  expect(statusText({ state: 'sign-in-refused' })).toBe('Sign-in refused');
  const offline = { state: 'offline', reason: 'No answer.' } as const;
  expect(statusText(offline)).toBe('Offline');
  expect(statusDetails(offline)).toBe('Offline. No answer.');
  const downloading = { state: 'downloading', done: 5, total: 10, paused: false } as const;
  expect(statusText(downloading)).toBe('Downloading 5 of 10');
  expect(statusText({ ...downloading, paused: true })).toBe('Paused at 5 of 10');
});
