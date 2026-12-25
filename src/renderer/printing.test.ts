import { expect, test } from 'vitest';
import type { MessageDetails, ReadableMessage } from '../shared/mail.ts';
import { heights, heightWithin } from './measuring.ts';
import { messageToPrint, printedLines } from './printing.ts';
import type { OpenMessage, Thread } from './reading.ts';

const message = (id: number, isRead = true) =>
  ({
    ...{ id, details: { id } as MessageDetails },
    body: isRead ? ({ id } as ReadableMessage) : undefined,
  }) as OpenMessage;
const threadOf = (opened: OpenMessage[], hasFocus: boolean) =>
  ({
    messages: [1, 2, 3].map((id) => ({ id })),
    opened: new Map(opened.map((one) => [one.id, one])),
    hasFocus,
  }) as unknown as Thread;
const wanted = (open: OpenMessage | undefined, thread?: Thread, isOutboxShown = false) =>
  messageToPrint({ open, thread, isOutboxShown })?.id;

test('the open message is printed, once it can be read', () => {
  expect(wanted(message(1))).toBe(1);
  expect(wanted(message(1, false))).toBeUndefined();
  expect(wanted(undefined)).toBeUndefined();
  expect(wanted(message(1), undefined, true)).toBeUndefined();
});

test('in a conversation it is the one with the keyboard, or the newest that is open', () => {
  const [first, second] = [message(1), message(2)];
  expect(wanted(first, threadOf([first, second], true))).toBe(1);
  expect(wanted(first, threadOf([first, second], false))).toBe(2);
});

test('the head has the people, the date and the names of the files, each on one line', () => {
  const kim = { name: 'Kim\nExample', address: 'kim@example.com' };
  const head = { from: [kim], to: [kim, { name: '', address: 'pat@example.com' }], date: 0 };
  const lines = printedLines(head, ['plan.pdf', 'a\nb.txt']);
  expect(lines.map(({ label }) => label)).toEqual(['From', 'To', 'Date', 'Attachments']);
  expect(lines[1]?.text).toBe('Kim Example <kim@example.com>, pat@example.com');
  expect(lines[3]?.text).toBe('plan.pdf, a b.txt');
  expect(printedLines({ from: [], to: [], date: 0 }, [])[0]?.text).toBe('No Sender');
});

test('a height is a number with limits, whatever a message says', () => {
  expect(heightWithin(500.2)).toBe(501);
  expect(heightWithin(0)).toBe(heights.least);
  expect(heightWithin(10_000_000)).toBe(heights.most);
  for (const wrong of [Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(heightWithin(wrong)).toBe(heights.least);
  }
});
