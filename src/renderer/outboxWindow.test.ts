import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Bridge } from '../shared/bridge.ts';
import type { MailEvent } from '../shared/mail.ts';
import type { OutboxEvent, OutboxMessage, OutboxState, OutboxView } from '../shared/outbox.ts';
import { createMailWindow, type MailWindow } from './mailWindow.ts';
import { counted, createOutboxWindow, noticesOf, type OutboxWindow } from './outboxWindow.ts';

const start = new Date(2026, 2, 11, 14, 0).getTime();

const message = (id: number, state: OutboxState, changes: Partial<OutboxMessage> = {}) =>
  ({
    ...{ id, state, account: 'a', subject: `Subject ${id}`, savedAt: start + id, nextAt: null },
    recipients: [{ name: 'Kim', address: 'kim@example.com', state: 'open', bounce: null }],
    ...{ reason: null, needsAnswer: false, hasNewBounce: false },
    ...{ acceptedAt: null, bouncedAt: null, isSignInRefused: false },
    ...changes,
  }) as OutboxMessage;

let view: OutboxView;
let tellOutbox: (event: OutboxEvent) => void;
let tellMail: (event: MailEvent) => void;
let act: ReturnType<typeof vi.fn<Bridge['actOnSending']>>;
let mail: MailWindow;
let outbox: OutboxWindow;

const settle = () => vi.advanceTimersByTimeAsync(0);
const kinds = () =>
  noticesOf(outbox.use.getState(), Date.now()).map((one) => `${one.kind} ${one.message.id}`);
const notice = () => mail.use.getState().notice?.text;

/** The engine has these now, and says that something has changed. */
async function set(...messages: OutboxMessage[]): Promise<void> {
  view = { ...view, messages };
  tellOutbox({ type: 'changed', account: 'a', id: messages[0]?.id ?? 0, message: null });
  await settle();
}

beforeEach(async () => {
  vi.useFakeTimers({ now: start });
  view = { messages: [], isFinishing: false, demoServers: 'working' };
  act = vi.fn<Bridge['actOnSending']>(async () => {});
  const listeners: ((event: MailEvent) => void)[] = [];
  tellMail = (event) => {
    for (const listener of listeners) listener(event);
  };
  const macmail = {
    accounts: async () => [],
    drafts: async () => [],
    readingSettings: async () => ({ marksRead: 'after-a-second', isByConversation: true }),
    onReadingSettings: () => () => {},
    onNewMailChosen: () => () => {},
    setMenuState: async () => {},
    outbox: async () => view,
    actOnSending: act,
    onMailEvent: (listener: (event: MailEvent) => void) => {
      listeners.push(listener);
      return () => {};
    },
    onOutboxEvent: (listener: typeof tellOutbox) => {
      tellOutbox = listener;
      return () => {};
    },
  } as unknown as Bridge;
  mail = createMailWindow(macmail, { getItem: () => null, setItem: () => {} });
  outbox = createOutboxWindow(macmail, mail);
  mail.start();
  await settle();
});
afterEach(() => {
  vi.useRealTimers();
});

test('says what becomes of a message from the time to undo until a moment after', async () => {
  await set(message(1, 'waiting', { nextAt: start + 8_000 }));
  expect(kinds()).toEqual(['undo 1']);
  expect(mail.use.getState().canUndoSend).toBe(true);
  await set(message(1, 'sending'));
  expect(kinds()).toEqual(['sending 1']);
  expect(mail.use.getState().canUndoSend).toBe(false);
  await set(message(1, 'accepted', { acceptedAt: Date.now() }));
  expect(kinds()).toEqual(['sent 1']);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(kinds()).toEqual([]);
});

test('says once that a message did not go, and not at each attempt after that', async () => {
  await set(message(1, 'sending'));
  await set(message(1, 'retrying', { reason: '450 Later', nextAt: start + 10_000 }));
  expect(kinds()).toEqual(['failed 1']);
  await vi.advanceTimersByTimeAsync(8_000);
  expect(kinds()).toEqual([]);
  await set(message(1, 'sending', { reason: '450 Later' }));
  expect(kinds()).toEqual([]);
  await set(message(1, 'retrying', { reason: '450 Later', nextAt: start + 60_000 }));
  expect(kinds()).toEqual([]);
});

test('undo takes back the message that was sent last, and says when it was too late', async () => {
  const both = [1, 2].map((id) => message(id, 'waiting', { nextAt: start + 8_000 }));
  await set(...both);
  outbox.undoLast();
  await settle();
  expect(act.mock.calls).toEqual([[2, 'edit']]);
  expect(notice()).toBe('Not sent. The message is a draft again.');

  const tooLate = { code: 'too-late', message: '' };
  const cases: [OutboxMessage[], RegExp][] = [
    [[message(1, 'sending')], /too late to take the message back\. It is being sent\.$/],
    [[message(1, 'confirmed', { acceptedAt: start })], /too late .* It was sent\.$/],
    [[message(1, 'retrying', { nextAt: start })], /too late .* It was tried meanwhile\./],
    [[], /too late .* not in the Outbox any more\.$/],
  ];
  for (const [messages, words] of cases) {
    act.mockRejectedValueOnce(tooLate);
    view = { ...view, messages };
    await outbox.act(1, 'edit');
    expect(notice()).toMatch(words);
    expect(mail.use.getState().problems).toEqual([]);
  }
  act.mockRejectedValueOnce({ code: 'outbox-failed', message: 'The disk is full.' });
  await outbox.act(1, 'edit');
  expect(mail.use.getState().problems[0]?.text(1)).toBe('The disk is full.');
});

test('what is counted is not sent or needs the user', () => {
  const all = [
    message(1, 'waiting'),
    message(2, 'accepted'),
    message(3, 'confirmed', { hasNewBounce: true }),
    message(4, 'given-up'),
    message(5, 'unclear'),
  ];
  expect(counted(all).map(({ id }) => id)).toEqual([1, 3, 5]);
});

test('opens with a message that needs the user, and goes through both parts by key', async () => {
  await set(
    message(1, 'confirmed', { acceptedAt: start + 1 }),
    message(2, 'waiting', { nextAt: start + 90_000 }),
    message(3, 'confirmed', { acceptedAt: start + 3, hasNewBounce: true }),
  );
  expect(outbox.use.getState().selected).toBeUndefined();
  mail.showOutbox();
  const selected = () => outbox.use.getState().selected;
  expect(selected()).toBe(3);
  outbox.selectNext(-1);
  expect(selected()).toBe(2);
  outbox.selectNext(-1);
  expect(selected()).toBe(2);
  for (const id of [3, 1, 1]) {
    outbox.selectNext(1);
    expect(selected()).toBe(id);
  }
});

test('deleting asks first, and is offered only for what can be deleted', async () => {
  await set(message(1, 'sending'), message(2, 'waiting', { nextAt: start + 90_000 }));
  outbox.select(1);
  outbox.removeSelected();
  expect(mail.use.getState().dialog).toBeUndefined();
  outbox.select(2);
  for (const isYes of [false, true]) {
    outbox.removeSelected();
    const { dialog } = mail.use.getState();
    if (dialog?.kind !== 'delete-unsent') throw new Error('There is no question');
    expect(act).not.toHaveBeenCalled();
    dialog.answer(isYes);
    expect(mail.use.getState().dialog).toBeUndefined();
  }
  expect(act.mock.calls).toEqual([[2, 'delete']]);
});

test('when ids can stand for other messages, nothing of the old ones is left', async () => {
  await set(message(1, 'waiting', { nextAt: start + 8_000 }));
  mail.showOutbox();
  view = { ...view, messages: [], demoServers: null };
  tellMail({ type: 'everything-changed', sameIds: false });
  expect(outbox.use.getState()).toMatchObject({ messages: [], selected: undefined });
  expect(mail.use.getState()).toMatchObject({ canUndoSend: false, isOutboxShown: false });
  await settle();
  expect(outbox.use.getState().demoServers).toBeNull();
});

test('a click on a notification brings the Outbox with that message', async () => {
  await set(message(1, 'needs-attention'), message(2, 'needs-attention'));
  tellOutbox({ type: 'show', id: 1 });
  await settle();
  expect(mail.use.getState().isOutboxShown).toBe(true);
  expect(outbox.use.getState().selected).toBe(1);
});
