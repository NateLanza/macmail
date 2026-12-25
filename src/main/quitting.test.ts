import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { OutboxMessage } from '../shared/outbox.ts';
import { describeUnsaved, describeWaiting, finishLimits, Quitting } from './quitting.ts';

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
    holdWindows: vi.fn(async (_limitMs: number): Promise<string[]> => []),
    askUnsaved: vi.fn(async (_subjects: readonly string[]) => true),
    closeWindows: vi.fn(async (_limitMs: number) => {}),
    letGo: vi.fn(() => {}),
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

/** Everything that was called, in its order. */
const order = () =>
  Object.entries(steps)
    .flatMap(([name, { mock }]) => mock.invocationCallOrder.map((at) => [at, name] as const))
    .toSorted(([a], [b]) => a - b)
    .map(([, name]) => name)
    .filter((name) => name !== 'showFinishing');

test('the windows save once more and close after the last question', async () => {
  steps.finishSending.mockResolvedValue([message('Later')]);
  expect(await quitting.mayQuit()).toBe(true);
  expect(order()).toEqual(['saveAll', 'finishSending', 'ask', 'holdWindows', 'closeWindows']);
});

test('windows that cannot save are asked about, and each answer counts', async () => {
  steps.saveAll.mockImplementation(() => Promise.reject(new Error('A full disk')));
  steps.holdWindows.mockResolvedValue(['Precious']);
  steps.askUnsaved.mockResolvedValue(false);
  expect(await quitting.mayQuit()).toBe(false);
  expect(steps.finishSending).toHaveBeenCalled();
  expect(steps.askUnsaved).toHaveBeenCalledWith(['Precious']);
  expect(steps.closeWindows).not.toHaveBeenCalled();
  // The app is as before.
  expect(steps.letGo).toHaveBeenCalledOnce();
  expect(steps.resumeSending).toHaveBeenCalledOnce();

  steps.askUnsaved.mockResolvedValue(true);
  expect(await quitting.mayQuit()).toBe(true);
  expect(steps.closeWindows).toHaveBeenCalledOnce();
  expect(steps.letGo).toHaveBeenCalledOnce();
});

test('whatever fails, the app stays open as it was, and the next time begins anew', async () => {
  steps.finishSending.mockResolvedValue([message('Later')]);
  for (const step of ['ask', 'holdWindows', 'closeWindows'] as const) {
    steps[step].mockImplementationOnce(stopped);
    steps.letGo.mockClear();
    steps.resumeSending.mockClear();
    expect(await quitting.mayQuit()).toBe(false);
    expect(steps.letGo).toHaveBeenCalledOnce();
    expect(steps.resumeSending).toHaveBeenCalledOnce();
  }
  expect(await quitting.mayQuit()).toBe(true);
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

test('when the Mac shuts down, windows have little time and no question', async () => {
  steps.holdWindows.mockResolvedValue(['Precious']);
  quitting.hurry();
  expect(await quitting.mayQuit()).toBe(true);
  expect(steps.holdWindows).toHaveBeenCalledWith(finishLimits.saving);
  expect(steps.askUnsaved).not.toHaveBeenCalled();
  steps.holdWindows.mockImplementation(() => Promise.reject(new Error('Nobody expected this')));
  expect(await quitting.mayQuit()).toBe(true);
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

test('the question about drafts names one in a sentence, and more in lines', () => {
  expect(describeUnsaved(['Precious'])).toEqual({
    message: '“Precious” could not be saved',
    detail: 'If you quit now, the last changes to this draft are lost.',
  });
  expect(describeUnsaved(['One', 'Two\nlines'])).toEqual({
    message: '2 drafts could not be saved',
    detail: 'One\nTwo lines\n\nIf you quit now, the last changes to these drafts are lost.',
  });
  expect(describeUnsaved(Array(7).fill('x')).detail).toContain('\nand 2 more\n');
});

const forLater = (subject: string) => ({
  ...message(subject),
  state: 'waiting' as const,
  plannedAt: 1,
});

test('messages for later hold nobody up, and have one line when others do', async () => {
  steps.finishSending.mockResolvedValue([forLater('Tomorrow')]);
  const alone = begin();
  await pass(0);
  expect(alone).toEqual({ mayQuit: true });
  expect(steps.ask).not.toHaveBeenCalled();

  const both = [forLater('Tomorrow'), message('Plans'), forLater('Next week')];
  steps.finishSending.mockResolvedValue(both);
  begin();
  await pass(0);
  expect(steps.ask).toHaveBeenCalledWith(both);
  expect(describeWaiting(both, 'MacMail is opened again')).toEqual({
    message: '1 message is not sent yet',
    detail:
      'Kim Example: Plans\n\nIt is sent when MacMail is opened again.\n\nFor later: “Tomorrow”, “Next week”',
  });
  expect(describeWaiting([forLater('Tomorrow')], 'you show your own accounts again')).toEqual({
    message: '1 message is for later',
    detail: 'For later: “Tomorrow”\n\nNothing is sent before you show your own accounts again.',
  });
});
