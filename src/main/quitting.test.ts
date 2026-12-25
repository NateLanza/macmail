import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { OutboxMessage } from '../shared/outbox.ts';
import { describeWaiting, finishLimits, Quitting } from './quitting.ts';

const message = (subject: string) =>
  ({
    subject,
    recipients: [{ name: 'Kim Example', address: 'kim@example.com' }],
  }) as unknown as OutboxMessage;

const stopped = () => Promise.reject(new Error('The engine process stopped'));
const never = () => new Promise<never>(() => {});

let steps: ReturnType<typeof makeSteps>;
let quitting: Quitting;

function makeSteps() {
  return {
    saveAll: vi.fn(async (_limitMs: number) => {}),
    finishSending: vi.fn(async (_limitMs: number): Promise<OutboxMessage[]> => []),
    resumeSending: vi.fn(async () => {}),
    showFinishing: vi.fn((_isFinishing: boolean) => {}),
    ask: vi.fn(async (_waiting: readonly OutboxMessage[]) => true),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  steps = makeSteps();
  quitting = new Quitting(steps);
});
afterEach(() => {
  vi.useRealTimers();
});

/** What came of it, as far as it has come. */
function begin() {
  const result: { mayQuit?: boolean } = {};
  void quitting.mayQuit().then((mayQuit) => {
    result.mayQuit = mayQuit;
  });
  return result;
}
const pass = (milliseconds: number) => vi.advanceTimersByTimeAsync(milliseconds);

test('saves first, then finishes sending, and asks only about what is left', async () => {
  const result = begin();
  await pass(0);
  expect(result.mayQuit).toBe(true);
  expect(steps.saveAll.mock.invocationCallOrder[0]).toBeLessThan(
    steps.finishSending.mock.invocationCallOrder[0] ?? 0,
  );
  expect(steps.finishSending).toHaveBeenCalledExactlyOnceWith(finishLimits.user);
  expect(steps.ask).not.toHaveBeenCalled();
  // It was over before anyone could read a notice.
  expect(steps.showFinishing).not.toHaveBeenCalledWith(true);

  const waiting = [message('Later')];
  steps.finishSending.mockResolvedValue(waiting);
  expect(await quitting.mayQuit()).toBe(true);
  expect(steps.ask).toHaveBeenCalledWith(waiting);
  expect(steps.resumeSending).not.toHaveBeenCalled();
  steps.ask.mockResolvedValue(false);
  expect(await quitting.mayQuit()).toBe(false);
  expect(steps.resumeSending).toHaveBeenCalledOnce();
});

test('windows that cannot save hold nothing up', async () => {
  steps.saveAll.mockImplementation(() => Promise.reject(new Error('A full disk')));
  expect(await quitting.mayQuit()).toBe(true);
  expect(steps.finishSending).toHaveBeenCalled();
});

test('the wait is shown and can be skipped, and what was going is named then', async () => {
  const left = [message('Large')];
  steps.finishSending.mockImplementation((limit) =>
    limit === 0 ? Promise.resolve(left) : never(),
  );
  const result = begin();
  await pass(600);
  expect(steps.showFinishing.mock.calls).toEqual([[true]]);
  quitting.skip();
  await pass(0);
  expect(steps.showFinishing.mock.calls).toEqual([[true], [false]]);
  expect(steps.ask).toHaveBeenCalledWith(left);
  expect(result.mayQuit).toBe(true);
});

test('an engine that stopped is asked once more, and one that says nothing is given up', async () => {
  const waiting = [message('Still here')];
  steps.finishSending.mockImplementationOnce(stopped).mockResolvedValueOnce(waiting);
  expect(await quitting.mayQuit()).toBe(true);
  expect(steps.ask).toHaveBeenCalledWith(waiting);

  steps.finishSending.mockReset().mockImplementation(never);
  const result = begin();
  await pass(finishLimits.user);
  expect(result.mayQuit).toBeUndefined();
  await pass(3 * finishLimits.answer);
  expect(result.mayQuit).toBe(true);
});

test('when the Mac shuts down, the limit is short and nobody is asked', async () => {
  steps.finishSending.mockImplementation((limit) =>
    limit === 0 ? Promise.resolve([message('Going')]) : never(),
  );
  // The user has asked to quit a moment before.
  const result = begin();
  await pass(1_000);
  quitting.hurry();
  await pass(finishLimits.system);
  expect(result.mayQuit).toBe(true);
  expect(steps.ask).not.toHaveBeenCalled();
});

test('a question that is open does not hold up a Mac that shuts down', async () => {
  steps.finishSending.mockResolvedValue([message('Waiting')]);
  steps.ask.mockImplementation(never);
  const result = begin();
  await pass(100);
  expect(result.mayQuit).toBeUndefined();
  quitting.hurry();
  await pass(0);
  expect(result.mayQuit).toBe(true);
});

test('the question names five messages at most, each in one short line', () => {
  const many = Array.from({ length: 7 }, (_, index) => message(`Number ${index + 1}`));
  expect(describeWaiting(many, 'MacMail is opened again')).toEqual({
    message: '7 messages are not sent yet',
    detail: [
      ...['1', '2', '3', '4', '5'].map((number) => `Kim Example: Number ${number}`),
      'and 2 more',
      '',
      'They are sent when MacMail is opened again.',
    ].join('\n'),
  });
  const { detail } = describeWaiting([message(`A\nB ${'x'.repeat(200)}`)], 'it is opened');
  expect(detail).toMatch(/^Kim Example: A B x{76}…\n\nIt is sent when it is opened\.$/);
  expect(describeWaiting([message(' ')], '').detail).toContain('Kim Example: (No Subject)');
});
