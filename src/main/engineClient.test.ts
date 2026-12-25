import { EventEmitter } from 'node:events';
import { afterEach, expect, test, vi } from 'vitest';
import type { EngineReply, EngineRequest } from '../shared/engineCalls.ts';
import type { MailEvent } from '../shared/mail.ts';
import { EngineClient } from './engineClient.ts';

afterEach(() => {
  vi.useRealTimers();
});

class FakeEngine extends EventEmitter {
  readonly received: EngineRequest[] = [];
  postMessage(message: EngineRequest): void {
    this.received.push(message);
  }
  reply(reply: EngineReply): void {
    this.emit('message', reply);
  }
}

function setUp() {
  const started: FakeEngine[] = [];
  const client = new EngineClient(() => {
    const engine = new FakeEngine();
    started.push(engine);
    return engine;
  });
  return { client, started };
}

const result = { fullFlush: true, millisecondsPerWrite: 1 };

test('answers go to the request they belong to, in any order', async () => {
  const { client, started } = setUp();
  const first = client.request('checkDisk', { directory: 'a' });
  const second = client.request('checkDisk', { directory: 'b' });
  expect(started).toHaveLength(1);
  const [a, b] = started[0]?.received ?? [];
  started[0]?.reply({ id: b?.id ?? 0, ok: true, result: { ...result, millisecondsPerWrite: 2 } });
  started[0]?.reply({ id: a?.id ?? 0, ok: false, error: 'disk full' });
  await expect(first).rejects.toThrow('disk full');
  await expect(second).resolves.toEqual({ ...result, millisecondsPerWrite: 2 });
});

test('when the engine stops, waiting requests fail and the next one starts it again', async () => {
  const { client, started } = setUp();
  const waiting = client.request('checkDisk', { directory: 'a' });
  started[0]?.emit('exit', 9);
  await expect(waiting).rejects.toThrow('stopped (code 9)');

  const next = client.request('checkDisk', { directory: 'a' });
  expect(started).toHaveLength(2);
  started[1]?.reply({ id: started[1].received[0]?.id ?? 0, ok: true, result });
  await expect(next).resolves.toEqual(result);
});

test('it can be started before the first request', async () => {
  const { client, started } = setUp();
  client.start();
  client.request('accounts', null).catch(() => {});
  client.start();
  expect(started).toHaveLength(1);
});

test('an error keeps its code and its folder', async () => {
  const { client, started } = setUp();
  const waiting = client.request('undo', { id: 'a' });
  const error = 'No folder.';
  started[0]?.reply({ id: 1, ok: false, error, code: 'missing-folder', role: 'archive' });
  await expect(waiting).rejects.toMatchObject({
    message: error,
    code: 'missing-folder',
    role: 'archive',
  });
});

test('events are passed on, and an engine that worked and stopped is one of them', () => {
  const started: FakeEngine[] = [];
  const events: MailEvent[] = [];
  const client = new EngineClient(
    () => {
      const engine = new FakeEngine();
      started.push(engine);
      return engine;
    },
    (event) => events.push(event),
  );
  client.request('accounts', null).catch(() => {});
  const changed = { type: 'changed', account: 'a', folders: ['INBOX'] } as const;
  started[0]?.emit('message', { event: changed });
  started[0]?.emit('exit', 9);
  const restarted = { type: 'everything-changed', sameIds: true };
  expect(events).toEqual([changed, restarted]);

  // One that never worked would only stop again if the windows started it.
  client.request('accounts', null).catch(() => {});
  started[1]?.emit('exit', 1);
  expect(started).toHaveLength(2);
  expect(events).toHaveLength(2);
});

test('stopping waits for the engine, but not for ever, and nothing starts it again', async () => {
  const quick = setUp();
  quick.client.request('accounts', null).catch(() => {});
  const stopping = quick.client.stop(60_000);
  const [, stop] = quick.started[0]?.received ?? [];
  expect(stop?.method).toBe('stop');
  quick.started[0]?.reply({ id: stop?.id ?? 0, ok: true, result: null });
  await stopping;
  quick.started[0]?.emit('exit', 0);
  await expect(quick.client.request('accounts', null)).rejects.toMatchObject({
    code: 'engine-stopped',
  });
  expect(quick.started).toHaveLength(1);

  const silent = setUp();
  silent.client.request('accounts', null).catch(() => {});
  await silent.client.stop(20);

  const unused = setUp();
  await unused.client.stop(60_000);
  expect(unused.started).toHaveLength(0);
});

/** A client whose engines stop when a test says so, and what it told the windows. */
function setUpToFail() {
  vi.useFakeTimers();
  const started: FakeEngine[] = [];
  const events: MailEvent[] = [];
  const client = new EngineClient(
    () => {
      const engine = new FakeEngine();
      started.push(engine);
      return engine;
    },
    (event) => events.push(event),
  );
  const ask = () => client.request('accounts', null);
  const stopLast = () => started.at(-1)?.emit('exit', 1);
  /** As windows do it: they ask again at once when the engine stops. */
  const stopOften = (times: number) => {
    for (let stop = 0; stop < times; stop += 1) {
      ask().catch(() => {});
      stopLast();
    }
  };
  return { client, started, events, ask, stopLast, stopOften };
}

test('an engine that stops again and again is started after pauses that grow to a minute', async () => {
  const { started, ask, stopLast, stopOften } = setUpToFail();
  stopOften(4);
  expect(started).toHaveLength(4);
  for (const pause of [1, 2, 4, 8, 16, 32, 60, 60]) {
    const count = started.length;
    await expect(ask()).rejects.toMatchObject({ code: 'engine-stopped' });
    vi.advanceTimersByTime(pause * 1_000 - 1);
    expect(started).toHaveLength(count);
    vi.advanceTimersByTime(1);
    expect(started).toHaveLength(count + 1);
    stopLast();
  }
});

test('after a pause the engine starts by itself, and the windows are told when it works', async () => {
  const { started, events, ask, stopOften } = setUpToFail();
  stopOften(4);
  vi.advanceTimersByTime(1_000);
  expect(events).toEqual([]);
  const engine = started.at(-1);
  const status = { type: 'status', account: 'a', status: { state: 'connecting' } } as const;
  engine?.emit('message', { event: status });
  expect(events).toEqual([{ type: 'everything-changed', sameIds: true }, status]);
  const waiting = ask();
  engine?.reply({ id: engine.received[0]?.id ?? 0, ok: true, result: [] });
  await expect(waiting).resolves.toEqual([]);
});

test('an engine that ran well for a while is started again without a pause', () => {
  const { started, ask, stopOften } = setUpToFail();
  stopOften(4);
  vi.advanceTimersByTime(1_000);
  vi.advanceTimersByTime(30_000);
  stopOften(1);
  const count = started.length;
  ask().catch(() => {});
  expect(started).toHaveLength(count + 1);
});

test('quitting in a pause starts nothing', async () => {
  const { client, started, stopOften } = setUpToFail();
  stopOften(4);
  await client.stop(1_000);
  vi.advanceTimersByTime(120_000);
  expect(started).toHaveLength(4);
});
