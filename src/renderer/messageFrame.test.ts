import { expect, test, vi } from 'vitest';
import type { ReadableMessage } from '../shared/mail.ts';
import { cleanMessage } from './messageFrame.ts';

// What cleaning really does needs a page, and is tested in the whole app.
vi.mock('./cleanHtml.ts', () => ({
  cleanHtml: (html: string) => {
    if (html.includes('endless')) throw new RangeError('Maximum call stack size exceeded');
    return { html, remotePictures: 0, addresses: [] };
  },
}));

test('HTML that cannot be cleaned is shown as text, and does not stop the window', () => {
  const message = (html: string | null) =>
    ({ html, text: 'Words', pictures: [] }) as unknown as ReadableMessage;
  const kindOf = (html: string | null, isDark: boolean) =>
    cleanMessage(message(html), new Map(), isDark).kind;
  expect(kindOf('<p>Words</p>', false)).toBe('html');
  expect(kindOf('<p>Words</p>', true)).toBe('dark');
  expect(kindOf(null, true)).toBe('text');
  for (const isDark of [false, true]) {
    const { kind, html } = cleanMessage(message('endless'), new Map(), isDark);
    expect(kind).toBe('text');
    expect(html).toContain('Words');
  }
});
