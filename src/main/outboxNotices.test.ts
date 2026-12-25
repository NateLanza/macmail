import { expect, test, vi } from 'vitest';
import type { OutboxAlert, OutboxMessage } from '../shared/outbox.ts';
import { noticeText } from './outboxNotices.ts';

vi.mock('electron', () => ({ Notification: class {} }));

const message: OutboxMessage = {
  ...{ id: 1, account: 'a', messageId: '<1@example.com>', subject: 'Plans', state: 'retrying' },
  from: { name: '', address: 'alex@example.com' },
  recipients: [
    {
      ...{ name: 'Kim', address: 'kim@example.com', kind: 'to', state: 'open' },
      ...{ words: null, bounce: null },
    },
  ],
  ...{ savedAt: 1, nextAt: null, reason: null, isSignInRefused: false, needsAnswer: false },
  ...{ acceptedAt: null, confirmedAt: null, bouncedAt: null, hasNewBounce: false },
};

test('a notification does not say that a message was not sent when it may have arrived', () => {
  const title = (alert: OutboxAlert, changes: Partial<OutboxMessage> = {}) =>
    noticeText(alert, { ...message, ...changes }).title;
  expect(noticeText('late', message)).toEqual({
    title: 'Not sent after 15 minutes',
    body: 'Kim: Plans',
  });
  expect(title('needs-attention')).toBe('A message could not be sent');
  const again = { mayHaveArrived: true } as const;
  expect(title('late', again)).toBe('Not sent again after 15 minutes');
  expect(title('needs-attention', again)).toBe('A message could not be sent again');
  expect(title('needs-answer', again)).toBe('Did this message arrive?');
});
