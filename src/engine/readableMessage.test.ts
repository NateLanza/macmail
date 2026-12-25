import { expect, test } from 'vitest';
import { CallError } from '../shared/callError.ts';
import { readAttachments, readMessage, readSource } from './readableMessage.ts';
import { rawMail } from './testing.ts';

/** A message of several parts. Each is its headers, an empty line and its text. */
const mixed = (...parts: string[]) =>
  Buffer.from(
    [
      'Subject: Parts',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary=limit',
      '',
      ...parts.map((part) => `--limit\n${part}`),
      '--limit--',
      '',
    ]
      .join('\n')
      .replaceAll('\n', '\r\n'),
  );
const html = (text: string) => `Content-Type: text/html; charset=utf-8\n\n${text}`;

test('plain text has no HTML', async () => {
  const raw = rawMail('Plain', 'One\r\nTwo <b>');
  const message = await readMessage(7, Buffer.from(raw));
  expect(message).toMatchObject({ id: 7, html: null, pictures: [], attachments: [] });
  expect(message.text.trimEnd()).toBe('One\nTwo <b>');
  expect(message.headers).toBe(raw.slice(0, raw.indexOf('\r\n\r\n')));
});

test('HTML comes as it was sent, with the pictures it asks for', async () => {
  const text =
    '<script>a</script><img src="cid:a%40b"><p style="background:url(CID:c&amp;d)"><img src=cid:e>';
  const message = await readMessage(
    1,
    mixed(
      html(text),
      'Content-Type: image/PNG\nContent-ID: <a@b>\n\nA',
      'Content-Type: image/gif\nContent-ID: <c&d>\n\nCC',
      'Content-Type: image/svg+xml; name=drawing.svg\nContent-ID: <e>\n\n<svg/>',
      'Content-Type: image/jpeg; name=other.jpg\nContent-ID: <f>\n\nF',
    ),
  );
  expect(message.html).toContain(text);
  expect(message.pictures).toEqual([
    { cid: 'a@b', address: 'data:image/png;base64,QQ==' },
    { cid: 'c&d', address: 'data:image/gif;base64,Q0M=' },
  ]);
  // Nothing that the text does not show may be missing from the list.
  expect(message.attachments).toEqual([
    { index: 2, name: 'drawing.svg', type: 'image/svg+xml', size: 6 },
    { index: 3, name: 'other.jpg', type: 'image/jpeg', size: 1 },
  ]);
});

test('attachments come by their index or all at once, under cleaned names', async () => {
  const source = mixed(
    html('<img src="cid:a">'),
    'Content-Type: image/png\nContent-ID: <a>\n\nA',
    'Content-Type: text/plain; name="../../evil"\nContent-Disposition: attachment\n\nB',
    'Content-Type: message/rfc822\n\nSubject: Inside\n\nC',
    'Content-Type: application/octet-stream\nContent-Disposition: attachment\n\nD',
  );
  const { attachments } = await readMessage(1, source);
  const names = ['evil', 'Message.eml', 'Attachment'];
  expect(attachments.map(({ index, name }) => [index, name])).toEqual(
    names.map((name, index) => [index + 1, name]),
  );
  const all = await readAttachments(source, null);
  expect(all.map(({ name }) => name)).toEqual(names);
  expect(all.map(({ content }) => content.length)).toEqual(attachments.map(({ size }) => size));
  const [inside] = await readAttachments(source, 2);
  expect(Buffer.from(inside?.content ?? []).toString()).toContain('Subject: Inside');
  await expect(readAttachments(source, 4)).rejects.toMatchObject({ code: 'attachment-not-saved' });
});

test('a message that cannot be taken apart still has a source', async () => {
  const nested = Array.from({ length: 300 }, (_, index) => [
    `Content-Type: multipart/mixed; boundary=b${index}`,
    '',
    `--b${index}`,
  ]);
  const source = Buffer.from(nested.flat().join('\r\n'));
  const failure = await readMessage(1, source).catch((error) => error);
  expect(failure).toBeInstanceOf(CallError);
  expect(failure.code).toBe('unreadable-message');
  expect(readSource(source)).toBe(source.toString());
});

test('the source keeps letters of old mail', () => {
  expect(readSource(Buffer.from('Grüße'))).toBe('Grüße');
  expect(readSource(Buffer.from('Grüße', 'latin1'))).toBe('Grüße');
});
