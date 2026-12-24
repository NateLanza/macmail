import type { MessageStructureObject } from 'imapflow';
import { expect, test } from 'vitest';
import { hasAttachments, toFolderMessage, toHeaders } from './messages.ts';
import { fromRange, toRange } from './uids.ts';

const text = { type: 'text/plain' };
const mixed = (...childNodes: MessageStructureObject[]) => ({
  type: 'multipart/mixed',
  childNodes,
});

test.each([
  ['plain text', text, false],
  ['text with HTML', { type: 'multipart/alternative', childNodes: [text, text] }, false],
  ['a file', mixed(text, { type: 'application/pdf' }), true],
  ['a text file', mixed(text, { ...text, disposition: 'attachment' }), true],
  ['a picture in the text', mixed(text, { type: 'image/png', id: '<logo>' }), false],
  ['a forwarded message', mixed(text, { type: 'message/rfc822' }), true],
  ['a signature', mixed(text, { type: 'application/pgp-signature' }), false],
  [
    'an attached signature',
    mixed(text, { type: 'application/pkcs7-signature', disposition: 'attachment' }),
    false,
  ],
])('attachments: %s', (_, structure, expected) => {
  expect(hasAttachments(structure)).toBe(expected);
});

test('a message with nothing in it is still a message', () => {
  const empty = { seq: 1, uid: 1 };
  expect(toFolderMessage(empty)).toEqual({ uid: 1, flags: [], gmailId: null, date: 0 });
  expect(toHeaders({ ...empty, envelope: { date: 'yesterday-ish' } })).toMatchObject({
    subject: '',
    from: [],
    sentAt: null,
    messageId: null,
    references: [],
  });
});

test('writes and reads ranges of message numbers', () => {
  expect(toRange([9, 1, 3, 2, 7, 8, 5])).toBe('1:3,5,7:9');
  expect(toRange([4])).toBe('4');
  expect(fromRange('1:3,5,9:7', 10)).toEqual([1, 2, 3, 5, 7, 8, 9]);
  expect(fromRange('', 10)).toEqual([]);
  expect(() => fromRange('1:4294967295', 1000)).toThrow('more messages than it has');
});
