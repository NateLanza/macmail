import { expect, test } from 'vitest';
import { readLink } from './links.ts';

test('finds the address that is meant, and none that could run something', () => {
  expect(readLink(' example.com ')).toBe('https://example.com/');
  expect(readLink('example.com:8080/a?b=c')).toBe('https://example.com:8080/a?b=c');
  expect(readLink('http://example.com/')).toBe('http://example.com/');
  expect(readLink('kim@example.com')).toBe('mailto:kim@example.com');
  expect(readLink('mailto:kim@example.com')).toBe('mailto:kim@example.com');
  for (const text of ['', 'word', 'two words.', 'javascript:alert(1.0)', 'file:///etc/hosts']) {
    expect([text, readLink(text)]).toEqual([text, undefined]);
  }
});
