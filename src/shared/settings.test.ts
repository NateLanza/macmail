import { expect, test } from 'vitest';
import { whyNotAddresses } from './settings.ts';

const why = (...addresses: string[]) =>
  whyNotAddresses(
    'kim@example.com',
    addresses.map((address) => ({ name: '', address })),
  );

test('another address has to be one plain address that is not there yet', () => {
  expect(why()).toBe('');
  expect(why('team@example.com', 'shop@example.org')).toBe('');
  for (const wrong of [
    '',
    'kim',
    'Kim <team@example.com>',
    'team@example.com, sam@example.com',
    'team@example.com\r\nBcc: sam@example.com',
    'team@example.com\n',
  ]) {
    expect(why(wrong)).toBe(`“${wrong}” is not a single mail address.`);
  }
  expect(why('KIM@example.com')).toContain('is there twice');
  expect(why('team@example.com', 'team@example.com')).toContain('is there twice');
  expect(whyNotAddresses('kim@example.com', [{ name: 'A\nB', address: 'b@example.com' }])).toMatch(
    /^The name for b@example\.com/,
  );
  expect(why(...Array.from({ length: 51 }, (_, at) => `a${at}@example.com`))).toContain('at most');
});
