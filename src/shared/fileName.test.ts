import { expect, test } from 'vitest';
import { safeFileName } from './fileName.ts';

const bytes = (text: string) => Buffer.byteLength(text);

test.each([
  ['report.pdf', 'report.pdf'],
  ['../../evil', 'evil'],
  ['..\\..\\evil.command', 'evil.command'],
  ['/etc/hosts', 'etc-hosts'],
  ['.hidden', 'hidden'],
  ['...', 'Attachment'],
  ['', 'Attachment'],
  ['a/b:c', 'a-b-c'],
  ['invoice\u202efdp.command', 'invoicefdp.command'],
  ['zero\u200bwidth\u2060\ufeff.txt', 'zerowidth.txt'],
  ['line\r\nbreak\0\u0007.txt', 'line break.txt'],
  ['photo.jpg                              .command', 'photo.jpg .command'],
  ['photo.jpg\u00a0\u3000\u2800.command', 'photo.jpg .command'],
  ['\u3164\u115f.txt', 'txt'],
  ['half \ud83d.txt', 'half \ufffd.txt'],
  ['田中 budget.csv', '田中 budget.csv'],
  ['a.tar.gz', 'a.tar.gz'],
])('%j becomes %j', (sent, saved) => {
  expect(safeFileName(sent)).toBe(saved);
  expect(safeFileName(saved)).toBe(saved);
});

test('a long name is cut to 255 bytes and keeps its ending', () => {
  expect(safeFileName(`${'x'.repeat(300)}.pdf`)).toBe(`${'x'.repeat(251)}.pdf`);
  expect(safeFileName('x'.repeat(300))).toBe('x'.repeat(255));
  // An ending as long as this is no ending.
  expect(safeFileName(`a.${'x'.repeat(300)}`)).toBe(`a.${'x'.repeat(253)}`);
  const wide = safeFileName(`${'🎈'.repeat(100)}.pdf`);
  expect(wide).toBe(`${'🎈'.repeat(62)}.pdf`);
  expect(bytes(wide)).toBeLessThanOrEqual(255);
});

test('a number goes before the ending, also in a long name', () => {
  expect(safeFileName('report.pdf', 2)).toBe('report 2.pdf');
  expect(safeFileName('.hidden', 3)).toBe('hidden 3');
  expect(safeFileName(`${'x'.repeat(300)}.pdf`, 12)).toBe(`${'x'.repeat(248)} 12.pdf`);
});
