import { expect, test } from 'vitest';
import { isAddress } from './address.ts';

test('tells a mail address from what is none', () => {
  for (const one of ['kim@example.com', 'a.b+c@sub.example', "o'neil@example.test"]) {
    expect([one, isAddress(one)]).toEqual([one, true]);
  }
  for (const one of [
    ...['', 'kim', 'kim@', '@example.com', 'a b@example.com', 'a@b@example.com'],
    ...['Kim <kim@example.com>', 'kim@example.com,', 'kim@example.com\nBcc: x@example.com'],
  ]) {
    expect([one, isAddress(one)]).toEqual([one, false]);
  }
});
