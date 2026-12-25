import { createServer, type Server } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import type { FakeServer } from '../fakes/server.ts';
import { startZohoFake } from '../fakes/zoho.ts';
import { realClock, TestClock } from './clock.ts';
import type { AccountSettings } from './mailEngine.ts';
import { findSignInProblems } from './signInCheck.ts';
import { startTime, until } from './testing.ts';

const fakes: FakeServer[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(fakes.splice(0).map((fake) => fake.stop()));
  for (const server of servers.splice(0)) server.close();
});

async function setUp(changes: Partial<AccountSettings> = {}) {
  const fake = await startZohoFake({ now: Date.now });
  fakes.push(fake);
  const { host, port, user, password, smtp } = fake;
  const outgoing = { host, port: smtp.port, encryption: 'none' } as const;
  const account: AccountSettings = {
    ...{ id: '', kind: 'zoho', host, port, encryption: 'none', user, password, outgoing },
    ...changes,
  };
  return { fake, account, outgoing };
}

const kinds = async (account: AccountSettings) =>
  (await findSignInProblems(account, realClock)).map(({ server, kind }) => `${server} ${kind}`);

test('a sign-in that works is no problem, and changes and sends nothing', async () => {
  const { fake, account } = await setUp();
  const before = fake.snapshot();
  const points: string[] = [];
  fake.smtp.onPoint = (point) => points.push(point);
  expect(await findSignInProblems(account, realClock)).toEqual([]);
  expect(points).toEqual(['greeting', 'sign-in']);
  expect(fake.snapshot()).toEqual(before);
});

test('it says which server failed and how', async () => {
  const { account, outgoing } = await setUp();
  expect(await kinds({ ...account, password: 'wrong' })).toEqual([
    'incoming wrong-password',
    'outgoing wrong-password',
  ]);
  expect(await kinds({ ...account, password: '' })).toEqual([
    'incoming wrong-password',
    'outgoing wrong-password',
  ]);
  expect(await kinds({ ...account, port: 1 })).toEqual(['incoming not-reached']);
  expect(await kinds({ ...account, outgoing: { ...outgoing, port: 1 } })).toEqual([
    'outgoing not-reached',
  ]);
  for (const encryption of ['immediate', 'starttls'] as const) {
    expect(await kinds({ ...account, encryption })).toEqual(['incoming no-encryption']);
    expect(await kinds({ ...account, outgoing: { ...outgoing, encryption } })).toEqual([
      'outgoing no-encryption',
    ]);
  }
});

test('a host that the safety gate refuses is said to be refused by this version', async () => {
  const { account, outgoing } = await setUp();
  const far = { host: 'imap.gmail.com', port: 993, encryption: 'immediate' } as const;
  expect(await kinds({ ...account, ...far })).toEqual(['incoming refused-by-version']);
  const problems = await findSignInProblems(
    { ...account, outgoing: { ...outgoing, host: 'smtp.gmail.com' } },
    realClock,
  );
  expect(problems).toMatchObject([{ server: 'outgoing', kind: 'refused-by-version' }]);
  expect(problems[0]?.message).toContain('can only connect to its own demo servers');
});

test('a server that says nothing is given up after half a minute', async () => {
  let connections = 0;
  const silent = createServer(() => {
    connections += 1;
  });
  servers.push(silent);
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  const { port } = silent.address() as { port: number };
  const { account, outgoing } = await setUp();
  const clock = new TestClock(startTime);
  const checking = findSignInProblems({ ...account, port, outgoing: { ...outgoing, port } }, clock);
  await until(() => connections === 2);
  clock.advance(30_000);
  const words = 'The server did not answer in time.';
  expect(await checking).toEqual([
    { server: 'incoming', kind: 'not-reached', message: words },
    { server: 'outgoing', kind: 'not-reached', message: words },
  ]);
});
