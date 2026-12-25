import { expect, test } from 'vitest';
import { MailLinks, mailLinkIn } from './mailLinks.ts';

test('links that come before the app is ready wait for it, and only so many', () => {
  const opened: string[] = [];
  const links = new MailLinks((link) => opened.push(link));
  for (let count = 1; count <= 12; count += 1) links.take(`mailto:${count}@example.com`);
  expect(opened).toEqual([]);
  links.begin();
  expect(opened).toHaveLength(10);
  expect(opened[0]).toBe('mailto:1@example.com');
  links.take('MAILTO:kim@example.com');
  expect(opened.at(-1)).toBe('MAILTO:kim@example.com');
});

test('nothing but a mail link opens a window', () => {
  const opened: string[] = [];
  const links = new MailLinks((link) => opened.push(link));
  links.begin();
  for (const other of [undefined, 'https://a.example/?mailto:kim@example.com', 'file:///a', '']) {
    links.take(other);
  }
  expect(opened).toEqual([]);
  expect(mailLinkIn(['/app', '--flag', 'mailto:kim@example.com'])).toBe('mailto:kim@example.com');
  expect(mailLinkIn(['/app', '--url=mailto:kim@example.com'])).toBeUndefined();
});
