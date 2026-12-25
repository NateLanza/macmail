import { expect, test, vi } from 'vitest';
import type { Address, MessageDetails } from '../shared/mail.ts';
import { MessagePictures } from './messagePictures.ts';
import type { RemotePictures } from './remotePictures.ts';

const pat: Address = { name: 'Pat Example', address: 'Pat@Prints.example' };
let details: Partial<MessageDetails> | undefined;
let isJunk = false;
const load = vi.fn(async () => []);
const pictures = new MessagePictures({
  pictures: { load } as unknown as RemotePictures,
  message: () => details as MessageDetails | undefined,
  isInJunk: () => isJunk,
});

function show(from: Address[], junk = false): void {
  details = { from, folders: ['INBOX'] };
  isJunk = junk;
  load.mockClear();
}
const ask = (isAsked = false) => pictures.load(1, ['http://prints.example/a.png'], isAsked);

test('nothing is loaded until the user allows it', async () => {
  show([pat]);
  expect(await ask()).toEqual({ pictures: null, sender: 'pat@prints.example' });
  expect(load).not.toHaveBeenCalled();
  expect(await ask(true)).toEqual({ pictures: [], sender: 'pat@prints.example' });
  expect(load).toHaveBeenCalledOnce();
});

test('"Always" is for an address and not for a name, and not in Junk', async () => {
  pictures.senders = ['pat@prints.example'];
  show([pat]);
  expect((await ask()).pictures).toEqual([]);
  show([{ ...pat, address: 'pat@other.example' }]);
  expect((await ask()).pictures).toBeNull();
  show([{ name: 'pat@prints.example', address: 'pat@other.example' }]);
  expect((await ask()).pictures).toBeNull();
  show([pat], true);
  expect(await ask()).toEqual({ pictures: null, sender: null });
  pictures.senders = [];
});

test('a message that does not name one sender is asked about each time', async () => {
  pictures.senders = ['pat@prints.example'];
  for (const from of [
    [],
    [pat, { name: '', address: 'kim@example.com' }],
    [{ name: 'Pat', address: '' }],
  ]) {
    show(from);
    expect(await ask()).toEqual({ pictures: null, sender: null });
  }
  pictures.senders = [];
});

test('the setting for all senders does not count in Junk, or for a message that is gone', async () => {
  pictures.loadsAll = true;
  show([pat]);
  expect((await ask()).pictures).toEqual([]);
  show([pat], true);
  expect((await ask()).pictures).toBeNull();
  details = undefined;
  expect((await ask()).pictures).toBeNull();
  pictures.loadsAll = false;
});
