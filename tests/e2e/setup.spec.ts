import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, test } from 'playwright/test';

const root = join(import.meta.dirname, '..', '..');
let userData: string;
let app: ElectronApplication | undefined;

function launch(...args: string[]): Promise<ElectronApplication> {
  return _electron.launch({
    // Linux test machines do not let Chromium set up its sandbox, and have no graphics card.
    args: [
      ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : []),
      `--user-data-dir=${userData}`,
      ...args,
      root,
    ],
    env: { ...process.env, NODE_OPTIONS: '' },
  });
}

test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-e2e-'));
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(userData, { recursive: true, force: true });
});

test('the window runs all five checks and can copy the results', async () => {
  app = await launch();
  const window = await app.firstWindow();
  await expect(window.getByRole('listitem')).toHaveCount(5);
  await expect(window.getByRole('button', { name: 'Copy results' })).toBeEnabled({
    timeout: 75_000,
  });
  const statuses = Object.fromEntries(
    await window
      .getByRole('listitem')
      .evaluateAll((rows) =>
        rows.map((row) => [row.getAttribute('data-check'), row.getAttribute('data-status')]),
      ),
  );
  if (process.platform === 'darwin') {
    // The other three depend on a person's permission or on how the app was signed. The installed
    // app has to pass those, in scripts/mac-check.ts.
    expect(statuses).toMatchObject({ system: 'pass', disk: 'pass' });
  } else {
    expect(new Set(Object.values(statuses))).toEqual(new Set(['not-run']));
  }

  await window.getByRole('button', { name: 'Copy results' }).click();
  await expect(window.getByRole('button', { name: 'Copied' })).toBeVisible();
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  expect(copied).toMatch(/^MacMail \d+\.\d+\.\d+ \([0-9a-f]+/);
  expect(copied.split('\n')).toHaveLength(6);
});

test('the engine process answers, with full flushing on', async () => {
  app = await launch();
  const window = await app.firstWindow();
  await expect(window.getByRole('button', { name: 'Run again' })).toBeEnabled({ timeout: 75_000 });
  const answer = await app.evaluate(
    ({ utilityProcess }, { entry, directory }) =>
      new Promise((resolve) => {
        const engine = utilityProcess.fork(entry);
        engine.once('message', (reply) => {
          engine.kill();
          resolve(reply);
        });
        engine.postMessage({ id: 1, method: 'checkDisk', params: { directory } });
      }),
    { entry: join(root, 'dist', 'engine', 'main.js'), directory: userData },
  );
  expect(answer).toMatchObject({ id: 1, ok: true, result: { fullFlush: true } });
});

test('a window cannot reach Node, the network, other pages or new windows', async () => {
  app = await launch();
  const window = await app.firstWindow();
  await window.waitForLoadState();
  const reached = await window.evaluate(async () => {
    const page = globalThis as unknown as Record<string, unknown> & {
      open(address: string): unknown;
    };
    const attempt = (address: string) =>
      fetch(address).then(
        (response) => `status ${response.status}`,
        () => 'refused',
      );
    return {
      node: ['require', 'process', 'module', 'Buffer'].filter((name) => name in page),
      bridge: Object.keys(page.macmail as object).sort(),
      web: await attempt('https://example.com/'),
      file: await attempt('file:///etc/hosts'),
      opened: page.open('https://example.com/') !== null,
    };
  });
  expect(reached).toEqual({
    node: [],
    bridge: ['copyResults', 'runCheck', 'version'],
    web: 'refused',
    file: 'refused',
    opened: false,
  });

  // The page's own policy already refuses the lines above. This asks the main process directly.
  const fromMain = await app.evaluate(async ({ session }) =>
    session.defaultSession.fetch('https://example.com/').then(
      () => 'reached',
      (error: Error) => error.message,
    ),
  );
  expect(fromMain).toContain('ERR_BLOCKED_BY_CLIENT');

  await window.evaluate("location.assign('https://example.com/')");
  await window.waitForTimeout(500);
  expect(window.url()).toBe('app://macmail/index.html');
  expect(app.windows()).toHaveLength(1);
});

/**
 * Tries WebRTC in the page and in a frame inside it: a STUN and a TURN server over UDP, a TURN
 * server over TCP, and another party's address over both. Runs in a window.
 */
const tryWebRtc = `async ({ udp, tcp }) => {
  const tries = [
    { server: 'stun:127.0.0.1:' + udp },
    { server: 'turn:127.0.0.1:' + udp },
    { server: 'turn:127.0.0.1:' + tcp + '?transport=tcp' },
    { party: 'candidate:1 1 udp 2130706431 127.0.0.1 ' + udp + ' typ host' },
    { party: 'candidate:1 1 tcp 1518280447 127.0.0.1 ' + tcp + ' typ host tcptype passive' },
  ];
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const connections = [];
  for (const { RTCPeerConnection } of [window, frame.contentWindow]) {
    for (const { server, party } of tries) {
      const connection = new RTCPeerConnection({
        iceServers: server ? [{ urls: server, username: 'a', credential: 'b' }] : [],
      });
      connection.createDataChannel('data');
      await connection.setLocalDescription(await connection.createOffer());
      if (party) {
        const other = new RTCPeerConnection();
        await other.setRemoteDescription(connection.localDescription);
        await connection.setRemoteDescription(await other.createAnswer());
        await connection.addIceCandidate({ sdpMid: '0', candidate: party });
      }
      connections.push(connection);
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 3000));
  return connections.length;
}`;

test('no window can reach the network through WebRTC', async () => {
  const received = { udp: 0, tcp: 0 };
  const udp = createSocket('udp4').on('message', () => {
    received.udp += 1;
  });
  const tcp = createServer((socket) => {
    received.tcp += 1;
    socket.on('error', () => {});
    socket.destroy();
  });
  udp.bind(0, '127.0.0.1');
  tcp.listen(0, '127.0.0.1');
  await Promise.all([once(udp, 'listening'), once(tcp, 'listening')]);
  const ports = { udp: udp.address().port, tcp: (tcp.address() as AddressInfo).port };
  try {
    app = await launch();
    const first = await app.firstWindow();
    const opened = app.waitForEvent('window');
    await app.evaluate(({ BrowserWindow }) => {
      void new BrowserWindow({ show: false }).loadURL('app://macmail/index.html');
    });
    for (const window of [first, await opened]) {
      await window.waitForLoadState();
      // Every try was made and none threw, so silence below means that it was stopped.
      expect(await window.evaluate(`(${tryWebRtc})(${JSON.stringify(ports)})`)).toBe(10);
    }
    expect(received).toEqual({ udp: 0, tcp: 0 });
  } finally {
    udp.close();
    tcp.close();
  }
});

test('no hint, socket or beacon in a page looks up a server', async () => {
  const log = join(userData, 'network.json');
  app = await launch(`--log-net-log=${log}`);
  const window = await app.firstWindow();
  await window.waitForLoadState();
  await window.evaluate(`(() => {
    for (const rel of ['dns-prefetch', 'preconnect', 'prefetch']) {
      const link = document.createElement('link');
      link.rel = rel;
      link.href = 'https://' + rel + '.example.test/';
      document.head.append(link);
    }
    new WebSocket('wss://socket.example.test/');
    new WebTransport('https://transport.example.test/').ready.catch(() => {});
    navigator.sendBeacon('https://beacon.example.test/', 'text');
  })()`);
  await window.waitForTimeout(2_000);
  await app.close();
  app = undefined;
  const { events } = JSON.parse(readFileSync(log, 'utf8')) as { events: unknown[] };
  const names = JSON.stringify(events).match(/[\w-]+\.example\.test/g) ?? [];
  expect([...new Set(names)]).toEqual([]);
});

// Chromium writes this log, so it does not show connections made by Node code. A unit test,
// src/noConnections.test.ts, looks for those in the sources.
test('starting and using the app contacts no server', async () => {
  const log = join(userData, 'network.json');
  app = await launch(`--log-net-log=${log}`);
  const window = await app.firstWindow();
  await expect(window.getByRole('button', { name: 'Run again' })).toBeEnabled({ timeout: 75_000 });
  await window.waitForTimeout(2_000);
  await app.close();
  app = undefined;
  // The log ends properly only when Chromium wrote all of it.
  const { events } = JSON.parse(readFileSync(log, 'utf8')) as { events: unknown[] };
  const addresses = JSON.stringify(events).match(/\b(https?|wss?):\/\/[^"/\\]+/g) ?? [];
  expect([...new Set(addresses)]).toEqual([]);
});

test('the app serves its own files and nothing else', async () => {
  app = await launch();
  await app.firstWindow();
  const statuses = await app.evaluate(async ({ session }) => {
    const status = async (address: string) =>
      (await session.defaultSession.fetch(`app://macmail/${address}`)).status;
    return {
      page: await status('index.html'),
      parent: await status('..%2Fmain%2Fmain.js'),
      nested: await status('a/index.html'),
      unknown: await status('missing.js'),
      otherType: await status('package.json'),
    };
  });
  expect(statuses).toEqual({ page: 200, parent: 404, nested: 404, unknown: 404, otherType: 404 });
});

test('the report option writes the results to a file and quits', async () => {
  const report = join(userData, 'report.json');
  const running = await launch(`--self-test-report=${report}`);
  await running.waitForEvent('close');
  const { version, results } = JSON.parse(readFileSync(report, 'utf8'));
  expect(version).toContain('MacMail');
  expect(results).toHaveLength(5);
});

test('the report option stops with an error when it cannot write the file', async () => {
  const running = await launch(`--self-test-report=${join(userData, 'missing', 'report.json')}`);
  const closed = new Promise((resolve) => running.process().once('exit', resolve));
  expect(await closed).toBe(1);
});
