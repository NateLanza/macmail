import { expect, test } from 'vitest';
import { introduction, ownWords, speaksOfFiles } from './quoting.ts';

const quote = {
  from: { name: 'Kim Example', address: 'kim@example.com' },
  date: new Date(2026, 0, 5, 9, 30).getTime(),
  subject: 'Plans',
  to: [
    { name: '', address: 'robin@example.com' },
    { name: 'Sam', address: 'sam@example.com' },
  ],
  cc: [],
};

test('says above a quote who wrote it and when', () => {
  const [line] = introduction({ kind: 'reply', quote }, 'en-US');
  expect(line).toMatch(/^On January 5, 2026 at 9:30\sAM, Kim Example wrote:$/);
  expect(introduction({ kind: 'reply-all', quote: { ...quote, date: null } })).toEqual([
    'Kim Example wrote:',
  ]);
  expect(introduction({ kind: 'reply', quote: { ...quote, date: null, from: null } })).toEqual([
    'Someone wrote:',
  ]);
  const from = { name: 'Two\nlines\n> x', address: 'a@example.com' };
  expect(introduction({ kind: 'reply', quote: { ...quote, date: null, from } })).toEqual([
    'Two lines > x wrote:',
  ]);
});

test('has the usual block above a forwarded message', () => {
  const lines = introduction({ kind: 'forward', quote }, 'en-US');
  expect(lines.map((line) => line.replace(/ at 9.*/, ''))).toEqual([
    'Begin forwarded message:',
    '',
    'From: Kim Example <kim@example.com>',
    'Date: January 5, 2026',
    'Subject: Plans',
    'To: robin@example.com, Sam <sam@example.com>',
    '',
  ]);
});

test('an attachment counts only where the user speaks of it', () => {
  const answer = (own: string) => `${own}\n\nOn Monday, Kim wrote:\n> the file is attached`;
  expect(speaksOfFiles(ownWords(answer('Thanks!')))).toBe(false);
  expect(speaksOfFiles(ownWords(answer('See attachment.')))).toBe(true);
  const forward = [
    'For you.',
    ...introduction({ kind: 'forward', quote: { ...quote, subject: 'Attached plans' } }),
    '> enclosed',
  ].join('\n');
  expect(speaksOfFiles(ownWords(forward))).toBe(false);
  expect(speaksOfFiles(ownWords(`${forward}\nI attach the plan too.`))).toBe(true);
  for (const [text, isMeant] of [
    ['I have attached it', true],
    ['The plan is ENCLOSED.', true],
    ['two attachments', true],
    ['an attaché case', false],
    ['the file is on the table', false],
  ] as const) {
    expect([text, speaksOfFiles(text)]).toEqual([text, isMeant]);
  }
});
