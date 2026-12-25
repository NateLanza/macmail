import { expect, test } from 'vitest';
import { UnreadCount } from './unreadCount.ts';

const settled = () => new Promise((resolve) => setTimeout(resolve));

test('it shows the count of the last change, and nothing when it is turned off', async () => {
  const shown: number[] = [];
  let unread = 3;
  let isShown = true;
  const count = new UnreadCount({
    count: async () => unread,
    isShown: () => isShown,
    show: (number) => shown.push(number),
  });
  count.refresh();
  // While the first is counted.
  unread = 2;
  count.refresh();
  count.refresh();
  await settled();
  expect(shown.at(-1)).toBe(2);
  expect(shown).toHaveLength(2);
  isShown = false;
  count.refresh();
  await settled();
  expect(shown.at(-1)).toBe(0);
});

test('while mail is not available the number stays', async () => {
  const shown: number[] = [];
  let count = async () => 5;
  const unread = new UnreadCount({
    count: () => count(),
    isShown: () => true,
    show: (number) => shown.push(number),
  });
  unread.refresh();
  await settled();
  count = () => Promise.reject(new Error('stopped'));
  unread.refresh();
  await settled();
  expect(shown).toEqual([5]);
});
