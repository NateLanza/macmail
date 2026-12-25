import { hostname } from 'node:os';
import PostalMime from 'postal-mime';
import { expect, test } from 'vitest';
import { sizeWhenSent } from '../../shared/messageSize.ts';
import type { OutgoingMessage } from '../../shared/outbox.ts';
import { outgoingMail } from '../testing.ts';
import { addressKey, finishMessage } from './compose.ts';

const finish = (changes: Partial<OutgoingMessage> = {}) =>
  finishMessage(outgoingMail('any', changes));
const to = (address: string) => ({ to: [{ name: '', address }] });
const file = (name: string, content: Uint8Array, type = '') => ({
  name,
  type,
  content,
  contentId: null,
});

test('everything arrives as it was handed in', async () => {
  const bytes = Uint8Array.from({ length: 70_000 }, (_, index) => (index * 7) % 256);
  const mail = 'From: a@example.com\n\nA mail with ünusual lines\r\nand one end.\r';
  const picture = Uint8Array.from([137, 80, 78, 71]);
  const files = [
    file('Übersicht "neu" – 100%.pdf', bytes, 'application/pdf'),
    file("it's; a, name.txt", Buffer.from('one\ntwo\r\nthree')),
    file('empty', new Uint8Array(0)),
    file('forwarded.eml', Buffer.from(mail), 'message/rfc822'),
    file('odd type', picture, 'nonsense "with" quotes'),
    { ...file('dot.png', picture, 'image/png'), contentId: 'dot@example.com' },
  ];
  const text = `Grüße 👋\n\n.\n..two dots\nFrom here\n${'long '.repeat(400)}\n  trailing  \n`;
  const html = `<p>Grüße =3D 👋</p>\n<img src="cid:dot@example.com">\n.\n${'x'.repeat(3000)}`;
  const { source } = await finish({ text, html, files });
  expect(source.toString('latin1')).not.toMatch(/[^\r]\n|\r[^\n]|[^\r\n]{999}|[\x80-\xff]/);

  const read = await PostalMime.parse(source);
  expect(read.text?.replace(/\n$/, '')).toBe(text.replace(/\n$/, ''));
  expect(read.html?.replace(/\n$/, '')).toBe(html);
  const got = new Map(read.attachments.map((one) => [one.filename, one]));
  expect(got.size).toBe(files.length);
  for (const { name, content } of files) {
    const arrived = got.get(name)?.content;
    expect(Buffer.from(arrived as ArrayBuffer).equals(content), name).toBe(true);
  }
  expect(got.get('dot.png')).toMatchObject({ contentId: '<dot@example.com>', related: true });
});

test('the headers say what they should and no more', async () => {
  const { source, messageId, mark, subject, recipients } = await finish({
    from: { name: 'Zoë "Z" Marlow', address: 'zoe@example.com' },
    to: [
      { name: 'Kim, Example', address: 'Kim@example.com' },
      { name: '', address: 'jo@müller.example' },
    ],
    cc: [{ name: 'Kim again', address: 'kim@example.com' }],
    bcc: [{ name: 'Nobody Knows', address: 'secret@example.com' }],
    subject: 'One\r\nBcc: more@example.com\n\nTwo',
    inReplyTo: '<b@example.com>',
    references: ['<a@example.com>', '<b@example.com>'],
  });
  const read = await PostalMime.parse(source);
  expect(read.from).toEqual({ name: 'Zoë "Z" Marlow', address: 'zoe@example.com' });
  expect(read.to?.map((one) => one.address)).toEqual([
    'Kim@example.com',
    'jo@xn--mller-kva.example',
  ]);
  expect(read.to?.[0]?.name).toBe('Kim, Example');
  expect(read.subject).toBe('One Bcc: more@example.com Two');
  expect(subject).toBe(read.subject);
  expect(read.inReplyTo).toBe('<b@example.com>');
  expect(read.references).toBe('<a@example.com> <b@example.com>');
  expect(read.messageId).toBe(messageId);
  expect(messageId).toMatch(/^<[0-9a-f-]{36}@example\.com>$/);
  const names = read.headers.map(({ key }) => key);
  // The Date comes with the first attempt.
  expect(names.toSorted()).toEqual([
    'cc',
    'content-transfer-encoding',
    'content-type',
    'from',
    'in-reply-to',
    'message-id',
    'mime-version',
    'references',
    'subject',
    'to',
    'x-macmail-mark',
  ]);
  expect(read.headers.find(({ key }) => key === 'x-macmail-mark')?.value).toBe(mark);
  expect(source.toString()).not.toContain('secret');
  expect(source.toString()).not.toContain('Nobody');
  expect(source.toString()).not.toContain(hostname());
  // Each address once, whatever its case.
  expect(recipients.map(({ address, kind }) => [address, kind])).toEqual([
    ['Kim@example.com', 'to'],
    ['jo@xn--mller-kva.example', 'to'],
    ['secret@example.com', 'bcc'],
  ]);
  expect(addressKey('KIM@Müller.example')).toBe('kim@xn--mller-kva.example');
});

test('a file in a message is never read from the disk or the network', async () => {
  // What a page could put there: the library knows both as places to read from.
  const html = '<img src="file:///etc/hosts"><img src="http://example.com/a.png">';
  const { source } = await finish({ html, text: '' });
  const read = await PostalMime.parse(source);
  expect(read.html?.trim()).toBe(html);
  expect(read.attachments).toEqual([]);
});

const name = (text: string) => ({ to: [{ name: text, address: 'kim@example.com' }] });

test.each<[string, Partial<OutgoingMessage>]>([
  ['no recipient', { to: [] }],
  ['an empty address', to('')],
  ['an address without a domain', to('kim')],
  ['two addresses in one', to('kim@example.com,jo@example.com')],
  ['a name in the address', to('Kim <kim@example.com>')],
  ['a line break in an address', to('kim@example.com\r\nRCPT TO:<jo@example.com>')],
  ['a line break in a name', name('Kim\nBcc: jo@example.com')],
  ['a wrong sender', { from: { name: '', address: 'alex' } }],
  ['a line break in an ID', { inReplyTo: '<a@example.com>\r\nBcc: jo@example.com' }],
  ['a line break in the references', { references: ['<a@example.com>\nX: y'] }],
  ['a line break in the name of a file', { files: [file('a\r\nb', new Uint8Array(1))] }],
  ['files of more than 25 MB', { files: [file('a', new Uint8Array(25_000_001))] }],
  // Files grow by a third on the way.
  ['a message of more than 25 MB', { files: [file('a', new Uint8Array(19_000_000))] }],
])('refuses %s', async (_, changes) => {
  await expect(finish(changes)).rejects.toMatchObject({ code: 'unfit-message' });
});

test('the size that a window counts is a little above the real one', async () => {
  for (const sizes of [[], [0], [1], [57, 58, 1_000_000], [3_000_001]]) {
    const files = sizes.map((size, index) => file(`${index}.bin`, new Uint8Array(size)));
    const html = `<p>${'word '.repeat(2_000)}</p>`;
    const text = 'word '.repeat(2_000);
    const { source: raw } = await finish({ files, html, text });
    const counted = sizeWhenSent(
      sizes.map((size) => ({ size })),
      html.length + text.length,
    );
    expect(counted).toBeGreaterThanOrEqual(raw.length);
    expect(counted).toBeLessThan(raw.length * 1.02 + 6_000);
  }
});
