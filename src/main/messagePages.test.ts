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

test('a message for paper is for its own window alone, and holds its head as text', async () => {
  const pages = new MessagePages();
  const address = pages.showPrint(1, {
    ...{ kind: 'html', html: '<p>Words</p>', scale: 0.5, subject: '<b>Bold</b> & "more"' },
    lines: [{ label: 'From', text: '</template><script>Kim</script>' }],
  });
  expect(pages.isPrintedIn(1, address)).toBe(true);
  expect(pages.isPrintedIn(2, address)).toBe(false);
  // A frame cannot show it, and a window cannot open what is for a frame.
  expect(pages.isShownIn(1, address)).toBe(false);
  expect(pages.isPrintedIn(1, pages.show(1, 'html', ''))).toBe(false);
  const answer = pages.answer(address);
  expect(answer.headers.get('content-security-policy')).toContain("default-src 'none'");
  const page = await answer.text();
  expect(page).toContain('<p>Words</p>');
  expect(page).not.toContain('<b>Bold');
  expect(page).not.toContain('<script');
  expect(page.match(/<\/template>/g)).toHaveLength(1);
});
