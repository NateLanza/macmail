import { expect, test } from 'vitest';
import { mailLinkLimits, readMailLink } from './mailLink.ts';

const people = (link: string) => {
  const { to, cc, bcc } = readMailLink(link);
  return [to, cc, bcc].map((list) => list.map(({ address }) => address));
};

test('reads the five fields, with their signs and lines', () => {
  const link =
    'mailto:kim@example.com,robin%40example.com?To=lee@example.com&cc=a@example.com%2Cb@example.com' +
    '&BCC=c@example.com&subject=Caf%C3%A9%20%26%20cake%3F&body=Hi%20Kim%2C%0D%0A%0D%0A1+1=2';
  const read = readMailLink(link);
  expect(people(link)).toEqual([
    ['kim@example.com', 'robin@example.com', 'lee@example.com'],
    ['a@example.com', 'b@example.com'],
    ['c@example.com'],
  ]);
  expect(read.subject).toBe('Café & cake?');
  expect(read.body).toBe('Hi Kim,\n\n1+1=2');
  expect(read.problem).toBe('');
});

test('no other field of a link counts', () => {
  const link =
    'mailto:kim@example.com?attach=/etc/passwd&attachment=%2Fetc%2Fpasswd&From=boss@example.com' +
    '&in-reply-to=%3Ca@example.com%3E&html=%3Cb%3E&__proto__=x&constructor=y&subject=Hi#body=no';
  expect(readMailLink(link)).toEqual({
    to: [{ name: '', address: 'kim@example.com' }],
    cc: [],
    bcc: [],
    subject: 'Hi',
    body: '',
    problem: '',
  });
});

test('hostile text stays text', () => {
  const link =
    'mailto:?subject=One%0D%0ABcc:%20eve@example.com&body=%3Cimg%20src=x%3E%00%1b%5B0m%7F&to=no%20address';
  const read = readMailLink(link);
  expect(read.subject).toBe('One Bcc: eve@example.com');
  expect(read.body).toBe('<img src=x>[0m');
  expect(read.bcc).toEqual([]);
  // The user sees it, and the window sends no message to it.
  expect(read.to).toEqual([{ name: '', address: 'no address' }]);
});

test('broken percent signs stay as they are written', () => {
  const read = readMailLink('mailto:a%zz@example.com?subject=100%&body=%E0%A4%A%20%C3%A9%FF');
  expect(read.subject).toBe('100%');
  expect(read.body).toBe('%E0%A4%A é%FF');
  expect(read.to[0]?.address).toBe('a%zz@example.com');
});

test('length and number have limits, and the user is told', () => {
  const many = Array.from({ length: 1_000 }, (_, at) => `p${at}@example.com`);
  const read = readMailLink(`mailto:${many.join(',')}?cc=kim@example.com`);
  expect(read.to).toHaveLength(mailLinkLimits.recipients);
  expect(read.cc).toEqual([]);
  expect(read.problem).toMatch(/more than 100 recipients/);
  const long = readMailLink(`mailto:kim@example.com?body=${'x'.repeat(500_000)}`);
  expect(long.body.length).toBeLessThan(mailLinkLimits.length);
  expect(long.problem).toMatch(/too long/);
});
