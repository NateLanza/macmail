import { expect, test } from 'vitest';
import { pictureAddress, pictureTypeOf } from './pictures.ts';

test.each([
  [' HTTP://Prints.example/a b.png#part ', 'http://prints.example/a%20b.png'],
  ['//prints.example/a.png', 'https://prints.example/a.png'],
  ['\\\\prints.example/a.png', 'https://prints.example/a.png'],
  ['file:///etc/hosts', undefined],
  ['data:image/png;base64,AAAA', undefined],
  ['cid:logo', undefined],
  ['a.png', undefined],
  ['https://', undefined],
])('the address of a picture at %s', (written, address) => {
  expect(pictureAddress(written)).toBe(address);
});

test.each([
  ['\x89PNG\r\n\x1a\n', 'image/png'],
  ['\xff\xd8\xff\xe0', 'image/jpeg'],
  ['GIF89a', 'image/gif'],
  ['RIFF\0\0\0\0WEBPVP8 ', 'image/webp'],
  ['RIFF\0\0\0\0WAVEfmt ', undefined],
  ['\0\0\0\x20ftypavif', 'image/avif'],
  ['\0\0\0\x20ftypmif1\0\0\0\0mif1avif', 'image/avif'],
  ['\0\0\0\x20ftypmp42', undefined],
  ['BM\x36\0\0\0\0\0\0\0\x36\0\0\0', 'image/bmp'],
  ['BMW is a car, not a picture', undefined],
  ['\0\0\x01\0\x01\0', 'image/x-icon'],
  ['<svg xmlns="http://www.w3.org/2000/svg">', undefined],
  ['', undefined],
])('what %j begins', (text, type) => {
  expect(pictureTypeOf(Buffer.from(text, 'latin1'))).toBe(type);
});
