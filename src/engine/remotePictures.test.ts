import {
  createServer,
  type IncomingHttpHeaders,
  type RequestListener,
  type Server,
} from 'node:http';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { png } from '../fakes/pictures.ts';
import type { LoadedPicture } from '../shared/pictures.ts';
import { TestClock } from './clock.ts';
import { isOnInternet, pictureLimits, RemotePictures } from './remotePictures.ts';
import { startTime, until } from './testing.ts';

const picture = png(4, 4, [10, 20, 30]);
const data = `data:image/png;base64,${picture.toString('base64')}`;

let server: Server;
let base: string;
let asked: { url: string; method: string; headers: IncomingHttpHeaders }[];
/** What the server does for a path. Every other path is a picture. */
let answers: Record<string, RequestListener>;
let clock: TestClock;
const resolve = vi.fn(async (_host: string) => [{ address: '127.0.0.1', family: 4 }]);

beforeEach(async () => {
  asked = [];
  answers = {};
  clock = new TestClock(startTime);
  resolve.mockClear();
  server = createServer((request, response) => {
    const { url = '', method = '', headers } = request;
    asked.push({ url, method, headers });
    const answer = answers[url];
    if (answer) answer(request, response);
    else response.end(picture);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const open = server.address();
  base = `http://127.0.0.1:${typeof open === 'object' ? open?.port : ''}`;
});
afterEach(() => {
  server.close();
  server.closeAllConnections();
});

const pictures = (options: Partial<ConstructorParameters<typeof RemotePictures>[0]> = {}) =>
  new RemotePictures({ clock, resolve, allowsThisComputer: true, ...options });
const resultOf = async (loading: Promise<LoadedPicture[]>) => (await loading)[0]?.result;
const redirect =
  (to: string): RequestListener =>
  (_, response) => {
    response.writeHead(302, { location: to }).end();
  };
/** Resolves to the problem of a picture at this path. */
const load = (path: string) => resultOf(pictures().load(1, [base + path]));

test('each picture of a message is asked for once, and the request names nobody', async () => {
  const loading = pictures();
  const addresses = [`${base}/a.png?to=somebody`, `${base}/b.png`, `${base}/a.png?to=somebody`];
  const loaded = await loading.load(1, addresses);
  expect(loaded).toEqual([
    { address: addresses[0], result: { data } },
    { address: addresses[1], result: { data } },
  ]);
  expect(await loading.load(1, addresses)).toEqual(loaded);
  expect(asked.map(({ url }) => url).sort()).toEqual(['/a.png?to=somebody', '/b.png']);
  for (const { method, headers } of asked) {
    expect(method).toBe('GET');
    expect(headers).toEqual({
      host: base.slice('http://'.length),
      accept: 'image/*',
      connection: 'close',
    });
  }
  // Another message asks for itself.
  await loading.load(2, [`${base}/b.png`]);
  expect(asked).toHaveLength(3);
});

test('two loads of a message at the same time ask for a picture once', async () => {
  const loading = pictures();
  const both = [loading.load(1, [`${base}/a.png`]), loading.load(1, [`${base}/a.png`])];
  expect(await Promise.all(both.map(resultOf))).toEqual([{ data }, { data }]);
  expect(asked).toHaveLength(1);
});

test('what failed is asked for again when the user tries again', async () => {
  answers['/a.png'] = (_, response) => {
    response.writeHead(500).end();
  };
  const loading = pictures();
  expect(await resultOf(loading.load(1, [`${base}/a.png`]))).toEqual({ problem: 'failed' });
  delete answers['/a.png'];
  expect(await resultOf(loading.load(1, [`${base}/a.png`]))).toEqual({ data });
});

test('another host is refused without looking it up', async () => {
  for (const address of [
    'http://pictures.example/a.png',
    'https://pictures.example/a.png',
    'http://192.0.2.7/a.png',
    // Other spellings of this computer.
    'http://[::ffff:127.0.0.1]/a.png',
  ]) {
    expect(await resultOf(pictures().load(1, [address])), address).toEqual({
      problem: 'refused-by-version',
    });
  }
  expect(resolve).not.toHaveBeenCalled();
});

test('a redirect is followed, and each address on the way is checked like the first', async () => {
  answers['/moved'] = redirect('/again');
  answers['/again'] = redirect(`${base}/a.png`);
  expect(await load('/moved')).toEqual({ data });

  answers['/away'] = redirect('http://pictures.example/a.png');
  expect(await load('/away')).toEqual({ problem: 'refused-by-version' });
  expect(resolve).not.toHaveBeenCalled();

  for (const to of [data, 'file:///etc/hosts', 'ftp://127.0.0.1/a.png', 'http://']) {
    answers['/wrong'] = redirect(to);
    expect(await load('/wrong'), to).toEqual({ problem: 'refused-address' });
  }
  answers['/circle'] = redirect('/circle');
  asked = [];
  expect(await load('/circle')).toEqual({ problem: 'failed' });
  expect(asked).toHaveLength(pictureLimits.redirects + 1);
});

test('nothing is loaded from this computer or a private network, also behind a name', async () => {
  const { port } = new URL(base);
  // Without the exception that the demo has.
  const strict = pictures({ allowsThisComputer: false });
  expect(await resultOf(strict.load(1, [`${base}/a.png`]))).toEqual({ problem: 'refused-address' });
  // `localhost` stands for the names that the safety gate will let through one day.
  for (const wrong of [
    '127.0.0.1',
    '192.168.1.1',
    '10.0.0.1',
    '169.254.169.254',
    '::1',
    'fd00::1',
  ]) {
    resolve.mockResolvedValueOnce([
      { address: '8.8.8.8', family: 4 },
      { address: wrong, family: wrong.includes(':') ? 6 : 4 },
    ]);
    const loading = strict.load(1, [`http://localhost:${port}/a.png`]);
    expect(await resultOf(loading), wrong).toEqual({ problem: 'refused-address' });
  }
  expect(asked).toEqual([]);
});

test('it connects to exactly the address that was looked at', async () => {
  const { port } = new URL(base);
  // The system would find another address for this name than the first one here.
  resolve.mockResolvedValueOnce([{ address: '127.0.0.2', family: 4 }]);
  const other = createServer((_, response) => response.end(png(1, 1, [1, 2, 3])));
  await new Promise<void>((done) => other.listen(Number(port), '127.0.0.2', done));
  try {
    const result = await resultOf(pictures().load(1, [`http://localhost:${port}/a.png`]));
    expect(result).toEqual({
      data: `data:image/png;base64,${png(1, 1, [1, 2, 3]).toString('base64')}`,
    });
    expect(asked).toEqual([]);
    expect(resolve).toHaveBeenCalledOnce();
  } finally {
    other.close();
    other.closeAllConnections();
  }
});

test.each([
  ['8.8.8.8', true],
  ['2606:4700::1', true],
  ['0.0.0.0', false],
  ['100.64.0.1', false],
  ['172.31.255.255', false],
  ['172.32.0.1', true],
  ['198.51.100.1', false],
  ['224.0.0.1', false],
  ['255.255.255.255', false],
  ['::', false],
  ['::ffff:192.168.1.1', false],
  ['64:ff9b::a00:1', false],
  ['2002:a00:1::', false],
  ['fe80::1', false],
  ['ff02::1', false],
])('%s is on the internet: %s', (address, isThere) => {
  expect(isOnInternet(address)).toBe(isThere);
});

test('only what is a picture by its content counts, whatever the server calls it', async () => {
  const say = (type: string, content: string | Buffer): RequestListener => {
    return (_, response) => {
      response.writeHead(200, { 'content-type': type }).end(content);
    };
  };
  const wrong = {
    '/page.png': say('image/png', '<!doctype html><script>alert(1)</script>'.padEnd(200)),
    '/drawing.png': say('image/png', '<svg xmlns="http://www.w3.org/2000/svg"/>'.padEnd(200)),
    '/short.png': say('image/png', 'x'),
    '/empty.png': say('image/png', ''),
  };
  Object.assign(answers, wrong, { '/text': say('text/plain', picture) });
  for (const path of Object.keys(wrong)) {
    expect(await load(path), path).toEqual({ problem: 'not-a-picture' });
  }
  expect(await load('/text')).toEqual({ data });
});

test('a picture that is too large is given up, whether the server says so or not', async () => {
  answers['/said'] = (_, response) => {
    response.writeHead(200, { 'content-length': String(pictureLimits.size + 1) });
    response.write(picture);
  };
  let sent = 0;
  answers['/endless'] = (_, response) => {
    response.write(picture);
    const more = Buffer.alloc(100_000);
    const send = () => {
      while (!response.destroyed) {
        sent += more.length;
        if (!response.write(more)) return void response.once('drain', send);
      }
    };
    send();
  };
  expect(await load('/said')).toEqual({ problem: 'too-large' });
  expect(await load('/endless')).toEqual({ problem: 'too-large' });
  // What was on its way is on top of it.
  expect(sent).toBeLessThan(3 * pictureLimits.size);
});

test('all pictures of a message together have a limit too', async () => {
  const limits = { sizeOfAll: data.length * 1.6, atOnce: 1 };
  const addresses = ['/a', '/b', '/c'].map((path) => base + path);
  const loaded = await pictures({ limits }).load(1, addresses);
  expect(loaded.map(({ result }) => result)).toEqual([
    { data },
    { data },
    { problem: 'too-large' },
  ]);
});

test('a server that never answers, or never ends, is given up after a time', async () => {
  answers['/silent'] = () => {};
  answers['/slow'] = (_, response) => {
    response.write(picture);
  };
  const loading = pictures().load(1, [`${base}/silent`, `${base}/slow`, `${base}/a.png`]);
  await until(() => asked.length === 3);
  clock.advance(pictureLimits.time);
  expect((await loading).map(({ result }) => result)).toEqual([
    { problem: 'too-slow' },
    { problem: 'too-slow' },
    { data },
  ]);
});

test('of a thousand pictures the first are loaded, a few at a time', async () => {
  let open = 0;
  let most = 0;
  const addresses = Array.from({ length: 1_000 }, (_, index) => `${base}/${index}.png`);
  for (const address of addresses) {
    answers[new URL(address).pathname] = (_, response) => {
      open += 1;
      most = Math.max(most, open);
      setTimeout(() => {
        open -= 1;
        response.end(picture);
      }, 1);
    };
  }
  const loaded = await pictures().load(1, addresses);
  expect(loaded).toHaveLength(1_000);
  expect(loaded.filter(({ result }) => 'data' in result)).toHaveLength(200);
  expect(loaded.at(-1)?.result).toEqual({ problem: 'too-many' });
  expect(asked).toHaveLength(200);
  expect(most).toBeLessThanOrEqual(pictureLimits.atOnce);
});
