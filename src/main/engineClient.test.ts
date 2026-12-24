import { EventEmitter } from 'node:events';
import { expect, test } from 'vitest';
import type { EngineReply, EngineRequest } from '../shared/engineCalls.ts';
import { EngineClient } from './engineClient.ts';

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
