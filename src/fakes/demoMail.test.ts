import PostalMime from 'postal-mime';
import { expect, test } from 'vitest';
import { gmailDemoMail, zohoDemoMail } from './demoMail.ts';

const now = Date.UTC(2026, 0, 15, 12);

test.each([
  ['Gmail', gmailDemoMail(now)],
  ['Zoho', zohoDemoMail(now, true)],
])('the invented %s mail has something of everything', async (_, mail) => {
  expect(mail.length).toBeGreaterThanOrEqual(50);
  expect(mail.length).toBeLessThanOrEqual(70);
  const messages = await Promise.all(
    mail.map(async ({ raw, flags }) => ({ flags, ...(await PostalMime.parse(raw)) })),
  );
  const count = (isIt: (message: (typeof messages)[number]) => unknown) =>
    messages.filter(isIt).length;
  expect(count(({ inReplyTo }) => inReplyTo)).toBeGreaterThan(5);
  expect(count(({ html }) => html)).toBeGreaterThan(3);
  expect(count(({ html }) => !html)).toBeGreaterThan(3);
  expect(count(({ attachments }) => attachments.length > 0)).toBeGreaterThan(1);
  const foreign = /[\u0370-\u{1ffff}]/u;
  expect(count(({ from }) => foreign.test(from?.name ?? ''))).toBeGreaterThan(1);
  expect(count(({ subject }) => foreign.test(subject ?? ''))).toBeGreaterThan(1);
  expect(count(({ flags }) => !flags.includes('\\Seen'))).toBeGreaterThan(3);
  expect(count(({ flags }) => flags.includes('\\Flagged'))).toBeGreaterThan(1);

  const ids = new Set(messages.map(({ messageId }) => messageId));
  expect(ids.size).toBe(mail.length);
  for (const { date, from, to = [], cc = [], inReplyTo, text, attachments } of messages) {
    expect(Date.parse(date ?? '')).toBeLessThanOrEqual(now);
    if (inReplyTo) expect(ids).toContain(inReplyTo);
    expect(text?.trim()).not.toBe('');
    for (const { content } of attachments) expect(content).not.toHaveProperty('byteLength', 0);
    for (const person of [from, ...to, ...cc]) {
      expect(person?.address).toMatch(/@(example\.com|[a-z0-9.-]+\.(example|test))$/);
    }
  }
});
