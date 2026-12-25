import { expect, test } from 'vitest';
import { MessagePages } from './messagePages.ts';

test('a message can be loaded once, and only in the window that shows it', async () => {
  const pages = new MessagePages();
  const address = pages.show(1, 'text', '<p>One</p>');
  const other = pages.show(1, 'text', '<p>Two</p>');
  expect(pages.isShownIn(1, address)).toBe(true);
  expect(pages.isShownIn(2, address)).toBe(false);
  expect(pages.isShownIn(undefined, address)).toBe(false);
  expect(await pages.answer(address).text()).toContain('<p>One</p>');
  expect(pages.isShownIn(1, address)).toBe(false);
  expect(pages.answer(address).status).toBe(404);
  expect(await pages.answer(other).text()).toContain('<p>Two</p>');
});

test('messages that no frame loads are forgotten, the oldest first and all with their window', () => {
  const pages = new MessagePages();
  const [first = '', ...others] = Array.from({ length: 21 }, () => pages.show(1, 'text', ''));
  expect(pages.isShownIn(1, first)).toBe(false);
  expect(others.every((address) => pages.isShownIn(1, address))).toBe(true);
  pages.forget(1);
  expect(others.some((address) => pages.isShownIn(1, address))).toBe(false);
});
