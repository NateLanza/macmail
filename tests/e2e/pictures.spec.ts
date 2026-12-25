import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import {
  createServer,
  type IncomingHttpHeaders,
  type RequestListener,
  type Server,
} from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { writeMessage } from '../../src/fakes/mime.ts';
import { png } from '../../src/fakes/pictures.ts';
import { appendTo, deliver, launchApp, openFolder, openSettings, root, row, rows } from './app.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;
let server: Server;
let base: string;
let asked: { url: string; method: string; headers: IncomingHttpHeaders }[];
/** What the server does for a path. Every other path is a picture. */
let answers: Record<string, RequestListener>;

async function launch(...args: string[]): Promise<void> {
  app = await launchApp(userData, ...args);
  window = await app.firstWindow();
  await rows(window).first().waitFor();
}

test.beforeEach(async () => {
  asked = [];
  answers = {};
  server = createServer((request, response) => {
    const { url = '', method = '', headers } = request;
    asked.push({ url, method, headers });
    const answer = answers[url];
    if (answer) answer(request, response);
    else response.end(png(120, 60, [40, 90, 160]));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const open = server.address();
  base = `http://127.0.0.1:${typeof open === 'object' ? open?.port : ''}`;
  userData = mkdtempSync(join(tmpdir(), 'macmail-e2e-'));
});
test.afterEach(async () => {
  await app.close();
  server.close();
  server.closeAllConnections();
  rmSync(userData, { recursive: true, force: true });
});

const pat = { name: 'Pat Example', address: 'Pat@prints.example' };
let count = 0;
const mail = (subject: string, html: string, from = pat) => {
  count += 1;
  return writeMessage({
    ...{ id: `<${count}@prints.example>`, date: Date.now(), from, subject },
    to: [{ name: 'Alex Marlow', address: 'alex@gmail-like.test' }],
    ...{ text: 'Pictures.', html },
  });
};
const images = (...addresses: string[]) =>
  addresses.map((address) => `<img src="${address}" alt="A picture">`).join('');

/** Delivers a message with these pictures and opens it. */
async function show(subject: string, html: string, from = pat): Promise<void> {
  await deliver(app, 'demo-gmail', mail(subject, html, from));
  await row(window, subject).click();
  await expect(frame().locator('body')).toBeVisible();
}
const frame = () => window.frameLocator('.message-frame');
/** How many there are. None while the frame is changed for one with pictures. */
const loadedPictures = () =>
  frame()
    .locator('img[src^="data:image/png"]')
    .evaluateAll(
      (all) =>
        all.filter((one) => (one as unknown as { naturalWidth: number }).naturalWidth > 0).length,
    )
    .catch(() => 0);
const status = () => window.getByRole('main').getByRole('status');
const button = (name: string | RegExp) => window.getByRole('main').getByRole('button', { name });
const load = () => button('Load Pictures').click();

test('no picture is asked for until the user allows it, and then each of them once', async () => {
  const log = join(userData, 'network.json');
  await launch(`--log-net-log=${log}`);
  const html =
    `${images(`${base}/a.png?of=alex`, `${base}/b.png`, `${base}/a.png?of=alex`)}` +
    `<style>@import "${base}/style.css"; @font-face { font-family: x; src: url(${base}/font) }
      p { font-family: x; background: url(${base}/paper.png) }</style>
    <link rel="stylesheet" href="${base}/more.css"><p>Words</p>`;
  await show('Four pictures', html);
  await expect(status()).toContainText('not loaded');
  await expect(button(/^Always for/)).toHaveText('Always for pat@prints.example');
  expect(asked).toEqual([]);

  await load();
  await expect.poll(loadedPictures).toBe(3);
  await expect(frame().locator('p')).toHaveCSS('background-image', /^url\("data:image\/png/);
  // Style sheets and fonts are never loaded, and so nothing is left to ask about.
  await expect(status()).toHaveCount(0);
  expect(asked.map(({ url }) => url).sort()).toEqual(['/a.png?of=alex', '/b.png', '/paper.png']);
  for (const { method, headers } of asked) {
    expect(method).toBe('GET');
    expect(Object.keys(headers).sort()).toEqual(['accept', 'connection', 'host']);
  }

  // Not again for the same message, and no pictures of the next one.
  await show('Another', images(`${base}/c.png`));
  await expect(button('Load Pictures')).toBeVisible();
  await row(window, 'Four pictures').click();
  await expect(frame().locator('p')).toHaveText('Words');
  expect(asked).toHaveLength(3);

  await app.close();
  const { events } = JSON.parse(readFileSync(log, 'utf8')) as { events: unknown[] };
  expect(JSON.stringify(events).match(/\b(https?|wss?):\/\/[^"/\\]+/g) ?? []).toEqual([]);
  await launch();
});

test('"Always" is for the address of a sender, not for the name, and not in Junk', async () => {
  await launch();
  await show('First of Pat', images(`${base}/1.png`));
  await button(/^Always for/).click();
  await expect.poll(loadedPictures).toBe(1);

  await show('Second of Pat', images(`${base}/2.png`), {
    name: 'P.',
    address: 'PAT@Prints.example',
  });
  await expect.poll(loadedPictures).toBe(1);
  await show('Another Pat', images(`${base}/3.png`), { ...pat, address: 'pat@other.example' });
  await expect(button('Load Pictures')).toBeVisible();
  await show('The address as a name', images(`${base}/4.png`), {
    name: 'pat@prints.example',
    address: 'pat@other.example',
  });
  await expect(button('Load Pictures')).toBeVisible();
  await appendTo(app, 'demo-gmail', '[Gmail]/Spam', [mail('In Junk', images(`${base}/5.png`))]);
  await openFolder(window, 'demo-gmail', 'Junk');
  await window.evaluate(() => macmail.checkNow('demo-gmail'));
  await row(window, 'In Junk').click();
  await expect(button('Load Pictures')).toBeVisible();
  await expect(button(/^Always for/)).toHaveCount(0);
  expect(asked.map(({ url }) => url)).toEqual(['/1.png', '/2.png']);
  // Someone who wants to see them there can.
  await load();
  await expect.poll(loadedPictures).toBe(1);

  // The settings show who is allowed, also after a restart, and it can be taken back.
  await app.close();
  await launch();
  const settings = await openSettings(app);
  await settings.getByRole('tab', { name: 'Reading' }).click();
  const senders = settings.getByRole('list', { name: 'Pictures are always loaded from' });
  await expect(senders.getByRole('listitem').locator('bdi')).toHaveText(['pat@prints.example']);
  await senders.getByRole('button', { name: 'Remove pat@prints.example' }).click();
  await expect(settings.getByText(/^Nobody\./)).toBeVisible();
  await show('Third of Pat', images(`${base}/6.png`));
  await expect(button('Load Pictures')).toBeVisible();
  expect(asked.map(({ url }) => url)).not.toContain('/6.png');
});

test('what is refused is not asked for, and a sentence says why', async () => {
  const log = join(userData, 'network.json');
  await launch(`--log-net-log=${log}`);
  const redirect =
    (location: string): RequestListener =>
    (_, response) => {
      response.writeHead(302, { location }).end();
    };
  Object.assign(answers, {
    '/away': redirect('http://pictures.evil.test/a.png'),
    '/file': redirect('file:///etc/hosts'),
    '/data': redirect('data:image/png;base64,iVBORw0KGgo='),
    '/page.png': (_, response) => {
      response.writeHead(200, { 'content-type': 'image/png' }).end('<script>1</script>');
    },
    '/endless.png': (_, response) => {
      response.write(png(8, 8, [1, 2, 3]));
      const more = Buffer.alloc(1_000_000);
      const send = () => {
        while (!response.destroyed) if (!response.write(more)) return response.once('drain', send);
        return response;
      };
      send();
    },
  } satisfies Record<string, RequestListener>);
  const elsewhere = 'This version of MacMail does not contact the computer they are on.';
  const samples = [
    ['Another host', 'http://pictures.evil.test/a.png', elsewhere],
    ['Another host later', `${base}/away`, elsewhere],
    ['A file later', `${base}/file`, 'MacMail loads nothing from this Mac or from the network'],
    ['Data later', `${base}/data`, 'MacMail loads nothing from this Mac or from the network'],
    ['A page', `${base}/page.png`, 'What came was not a picture.'],
    ['Without an end', `${base}/endless.png`, 'MacMail loads no very large pictures.'],
  ] as const;
  for (const [subject, address, sentence] of samples) {
    await show(subject, images(address, `${base}/good-${samples.length}.png`));
    await load();
    await expect(status()).toContainText('1 picture was not loaded.');
    await expect(status()).toContainText(sentence);
    await expect(button('Try Again')).toBeVisible();
    // The other one is there all the same.
    await expect.poll(loadedPictures).toBe(1);
  }

  // `file:` in the message itself is no picture from the internet, so nobody is asked about it.
  await show('A file', images('file:///etc/hosts'));
  await expect(button('Load Pictures')).toHaveCount(0);

  await app.close();
  const { events } = JSON.parse(readFileSync(log, 'utf8')) as { events: unknown[] };
  expect(JSON.stringify(events)).not.toContain('evil.test');
  await launch();
});

test('of a thousand pictures only so many are loaded, and the window stays usable', async () => {
  await launch();
  const addresses = Array.from({ length: 1_000 }, (_, index) => `${base}/${index}.png`);
  await show('A thousand', images(...addresses));
  await load();
  await expect(status()).toContainText('800 pictures were not loaded.');
  await expect(status()).toContainText('The message has too many pictures.');
  await expect.poll(loadedPictures).toBe(200);
  expect(asked).toHaveLength(200);
});

test("the demo's message shows how it looks", async () => {
  await launch();
  await row(window, 'New prints this month').click();
  const picture = async (name: string) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await window.emulateMedia({ colorScheme });
      await window.screenshot({ path: join(root, 'out', 'stage3', `${name}-${colorScheme}.png`) });
    }
  };
  await expect(button('Load Pictures')).toBeVisible();
  await picture('pictures-blocked');
  await load();
  await expect.poll(loadedPictures).toBe(3);
  await picture('pictures-loaded');
});
