import { expect, test } from 'vitest';
import { isUnfinished, readRecipients, recipientText } from './recipients.ts';

const read = (text: string) => readRecipients(text).map(({ name, address }) => [name, address]);

test('reads one address or many, however they are written', () => {
  const kim = ['Kim Example', 'kim@example.com'];
  const robin = ['', 'robin@example.com'];
  expect(read('  robin@example.com ')).toEqual([robin]);
  expect(read('Kim Example <kim@example.com>, robin@example.com')).toEqual([kim, robin]);
  expect(read('Kim Example <kim@example.com>;robin@example.com;')).toEqual([kim, robin]);
  expect(read('Kim Example <kim@example.com>\r\nrobin@example.com\n\n')).toEqual([kim, robin]);
  expect(read('robin@example.com robin@example.com')).toEqual([robin, robin]);
  expect(read('"Example, Kim" <kim@example.com>, robin@example.com')).toEqual([
    ['Example, Kim', 'kim@example.com'],
    robin,
  ]);
  expect(read('mailto:robin@example.com')).toEqual([robin]);
  expect(read('robin@example.com <robin@example.com>')).toEqual([robin]);
  expect(read(' , ;\n')).toEqual([]);
});

test('what is no address stays as it was typed', () => {
  expect(read('Kim, robin@example.com, "open <a@example.com>\nb@')).toEqual([
    ['', 'Kim'],
    ['', 'robin@example.com'],
    ['"open', 'a@example.com'],
    ['', 'b@'],
  ]);
  expect(readRecipients('Kim <kim@>')[0]).toEqual({ name: '', address: 'Kim <kim@>' });
  expect(readRecipients('Kim, robin@example.com').map(isUnfinished)).toEqual([true, false]);
});

test('a recipient becomes a text that is read as the same again', () => {
  for (const one of [
    { name: '', address: 'robin@example.com' },
    { name: 'Kim Example', address: 'kim@example.com' },
    { name: 'Example, "Kim" \\ <x>', address: 'kim@example.com' },
    { name: '', address: 'not finished' },
  ]) {
    expect(readRecipients(recipientText(one))).toEqual([one]);
  }
});
