import { expect, test } from 'vitest';
import { realClock, TestClock } from './clock.ts';

test('the test clock runs timers in order, each at its own time', () => {
  const clock = new TestClock(1000);
  const ran: string[] = [];
  const note = (name: string) => () => ran.push(`${name} at ${clock.now()}`);
  clock.after(50, note('second'));
  clock.after(10, () => {
    note('first')();
    clock.after(20, note('nested'));
  });
  clock.after(30, note('cancelled')).cancel();
  clock.after(101, note('later'));
  clock.advance(100);
  expect(ran).toEqual(['first at 1010', 'nested at 1030', 'second at 1050']);
  expect(clock.now()).toBe(1100);
  clock.advance(1);
  expect(ran).toHaveLength(4);
});

test('the real clock runs a timer once, unless it is cancelled', async () => {
  const start = realClock.now();
  let count = 0;
  realClock.after(1, () => count++).cancel();
  await new Promise<void>((resolve) => realClock.after(20, resolve));
  expect(count).toBe(0);
  expect(realClock.now() - start).toBeGreaterThanOrEqual(15);
});
