import { expect, test } from 'vitest';
import type { NewMessage } from '../shared/mail.ts';
import { newMailNotices } from './newMailText.ts';

const mail = (id: number, name: string, account = 'a'): NewMessage => ({
  id,
  account,
  from: [{ name, address: `${name.toLowerCase() || 'nobody'}@example.com` }],
  subject: `Subject ${id}`,
});
const four = [mail(4, 'Dana'), mail(3, 'Kim'), mail(2, 'Pat', 'b'), mail(1, 'Kim')];
const now = (messages: NewMessage[]) => ({ messages, isAfterGap: false });
const texts = (notices: ReturnType<typeof newMailNotices>) =>
  notices.map(({ title, body, message }) => [title, body, message.id]);

test('up to three messages have a notification each, and the newest comes last', () => {
  expect(texts(newMailNotices(now(four.slice(0, 3))))).toEqual([
    ['Pat', 'Subject 2', 2],
    ['Kim', 'Subject 3', 3],
    ['Dana', 'Subject 4', 4],
  ]);
});

test('more messages have one together, and so have two after a time offline', () => {
  expect(texts(newMailNotices(now(four)))).toEqual([
    ['4 new messages', 'From Dana, Kim and Pat', 4],
  ]);
  expect(texts(newMailNotices({ messages: four.slice(0, 2), isAfterGap: true }))).toEqual([
    ['2 new messages', 'From Dana and Kim', 4],
  ]);
  expect(texts(newMailNotices({ messages: four.slice(0, 1), isAfterGap: true }))).toEqual([
    ['Dana', 'Subject 4', 4],
  ]);
});

test('only the accounts that the user chose have any', () => {
  expect(newMailNotices(now(four), 'none')).toEqual([]);
  expect(texts(newMailNotices(now(four), ['b']))).toEqual([['Pat', 'Subject 2', 2]]);
  expect(newMailNotices(now(four), [])).toEqual([]);
});

test('names and subjects are one line that is cut', () => {
  const [notice] = newMailNotices(
    now([
      {
        ...mail(1, ''),
        from: [{ name: `A\nB\u202e ${'n'.repeat(500)}`, address: 'x@example.com' }],
        subject: `First\r\nsecond ${'s'.repeat(500)}`,
      },
    ]),
  );
  expect(notice?.title).toMatch(/^\u2068A B/);
  expect(notice?.body).toMatch(/^First second/);
  for (const text of [notice?.title ?? '', notice?.body ?? '']) {
    expect(text.length).toBeLessThanOrEqual(83);
    expect(text).not.toMatch(/[\r\n]/);
  }
  const [unknown] = newMailNotices(now([{ ...mail(1, ''), from: [], subject: '' }]));
  expect(unknown).toMatchObject({ title: 'No Sender' });
  expect(unknown?.body).not.toBe('');
});
