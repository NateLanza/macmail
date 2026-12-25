import { afterEach, expect, test } from 'vitest';
import { laterChoices, laterWords, readFields, toFields } from './sendLater.ts';

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const local = (...parts: [number, number, number, number, number?]) => new Date(...parts).getTime();

test('this evening is offered until 17:00, and tomorrow morning always', () => {
  const labels = (time: number) => laterChoices(time).map(({ label, at }) => [label, at]);
  const morning = ['Tomorrow Morning', local(2026, 2, 12, 8)];
  expect(labels(local(2026, 2, 11, 16, 59))).toEqual([
    ['This Evening', local(2026, 2, 11, 18)],
    morning,
  ]);
  expect(labels(local(2026, 2, 11, 17))).toEqual([morning]);
  // Over the end of a year.
  expect(labels(local(2026, 11, 31, 20))).toEqual([['Tomorrow Morning', local(2027, 0, 1, 8)]]);
});

test('eight in the morning is eight, also after a night with 23 or 25 hours', () => {
  process.env.TZ = 'Europe/Berlin';
  const hoursUntil = (now: number) => ((laterChoices(now).at(-1)?.at ?? 0) - now) / 3_600_000;
  expect(hoursUntil(local(2026, 2, 28, 20))).toBe(11);
  expect(hoursUntil(local(2026, 9, 24, 20))).toBe(13);
  // An hour that does not exist on that day is the one after it.
  const skipped = readFields('2026-03-29', '02:30') ?? 0;
  expect(toFields(skipped)).toEqual({ day: '2026-03-29', clock: '03:30' });
});

test('the same moment is shown in the zone of now', () => {
  const now = Date.UTC(2026, 11, 24, 12);
  const at = Date.UTC(2026, 11, 25, 7);
  process.env.TZ = 'Europe/Berlin';
  expect(laterWords(at, now, 'en-GB')).toBe('on Friday at 08:00');
  expect(toFields(at)).toEqual({ day: '2026-12-25', clock: '08:00' });
  process.env.TZ = 'America/Los_Angeles';
  expect(laterWords(at, now, 'en-GB')).toBe('today at 23:00');
});

test('the words name the day of the week for a week, and then the date', () => {
  const now = local(2026, 11, 24, 12);
  expect(laterWords(local(2026, 11, 30, 8), now, 'en-GB')).toBe('on Wednesday at 08:00');
  expect(laterWords(local(2026, 11, 31, 8), now, 'en-GB')).toBe('on 31 December 2026 at 08:00');
});

test('fields that are not filled in are no time', () => {
  expect(readFields('', '08:00')).toBeUndefined();
  expect(readFields('2026-12-24', '')).toBeUndefined();
  const time = local(2026, 11, 24, 9, 5);
  const { day, clock } = toFields(time);
  expect(readFields(day, clock)).toBe(time);
});
