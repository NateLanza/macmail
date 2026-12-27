import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Frame, type Page, test } from 'playwright/test';
import { rawMail } from '../../src/engine/testing.ts';
import {
  chooseMenuItem,
  command,
  deliver,
  idOf,
  launchApp,
  openSelfTest,
  press,
  row,
  rows,
} from './app.ts';
import { bodyColors, hostile, type Sample } from './hostile.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

/** What the app handed to the system, and what its dialogs were asked. */
interface Noted {
  opened: string[];
  suggested: string[];
}
const noted = () => app.evaluate(() => (globalThis as unknown as { noted: Noted }).noted);
/** Where the replaced dialogs save. */
let saved: string;

async function launch(...args: string[]): Promise<void> {
  app = await launchApp(userData, ...args);
  window = await app.firstWindow();
  await rows(window).first().waitFor();
  await app.evaluate(({ dialog, shell }, saved) => {
    const noted: Noted = { opened: [], suggested: [] };
    Object.assign(globalThis, { noted });
    shell.openExternal = async (address) => {
      noted.opened.push(address);
    };
    Object.assign(dialog, {
      showSaveDialog: async (_: unknown, { defaultPath }: { defaultPath: string }) => {
        noted.suggested.push(defaultPath);
        return { canceled: false, filePath: `${saved}/${defaultPath}` };
      },
      showOpenDialog: async () => ({ canceled: false, filePaths: [saved] }),
    });
  }, saved);
}

interface Part {
  headers: string[];
  content: Buffer;
}

function mail(subject: string, html: string, parts: Part[] = []): string {
  const all = [
    { headers: ['Content-Type: text/html; charset=utf-8'], content: Buffer.from(html) },
    ...parts,
  ];
  const lines = all.flatMap(({ headers, content }) => [
    '--limit',
    ...headers,
    'Content-Transfer-Encoding: base64',
    '',
    content.toString('base64').replace(/.{76}/g, '$&\r\n'),
  ]);
  return [
    'From: Robin Example <robin@example.com>',
    'To: Kim Example <kim@example.com>',
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary=limit',
    '',
    ...lines,
    '--limit--',
    '',
  ].join('\r\n');
}

const attachment = (name: string, content: Buffer, type = 'application/octet-stream'): Part => ({
  headers: [
    `Content-Type: ${type}`,
    `Content-Disposition: attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
  ],
  content,
});

/** Delivers a message and chooses it in the list. */
async function show(subject: string, raw: string): Promise<Frame> {
  await deliver(app, 'demo-gmail', raw);
  await row(window, subject).click();
  return messageFrame();
}

/**
 * Shows HTML in the frame as it is, without cleaning it and without `sandbox` on the element. It
 * takes the place of a message that is open.
 */
async function showUncleaned(html: string): Promise<Frame> {
  await window.evaluate(`(async () => {
    const element = document.createElement('iframe');
    element.style.cssText = 'width: 100%; height: 100%; border: none';
    element.src = await macmail.showMessage('html', ${JSON.stringify(html)});
    document.querySelector('.message').replaceChildren(element);
  })()`);
  return messageFrame();
}

async function messageFrame(): Promise<Frame> {
  const element = await window.locator('.message iframe').elementHandle();
  const frame = await element?.contentFrame();
  if (!frame) throw new Error('No message is shown');
  await frame.waitForURL(/^app:\/\/message\//);
  await frame.waitForLoadState();
  return frame;
}

/** The line is only there when there are any. */
async function remotePictures(): Promise<number> {
  const line = window.getByText(/remote pictures? (was|were) not loaded/);
  return (await line.count()) > 0 ? Number((await line.textContent())?.replace(/\D/g, '')) : 0;
}

/** Something of the app's own that a click reaches, and that does nothing by itself. */
const searchField = () => window.getByRole('searchbox', { name: 'Search' });

const isInFront = () =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((one) => one.webContents.getURL().endsWith('/index.html'))
      ?.isFocused(),
  );

/** On a Mac, starting an app does not always bring it to the front. */
async function bringForward(): Promise<void> {
  await expect
    .poll(async () => {
      await app.evaluate(({ app, BrowserWindow }) => {
        app.focus({ steal: true });
        BrowserWindow.getAllWindows()[0]?.focus();
      });
      return isInFront();
    })
    .toBe(true);
}

/**
 * For the mouse in a message that was just shown. On GitHub's computers nothing came of a click once,
 * and of a move once, for a reason that is not known, and it never happened anywhere else. So when
 * it fails, the log says what was seen of it.
 */
async function withMouse(act: () => Promise<void>, hasWorked: () => Promise<boolean>) {
  const seen = await app.evaluateHandle(({ BrowserWindow }) => {
    const seen: string[] = [];
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    contents?.on('before-mouse-event', (_, { type, x, y }) => {
      seen.push(`${type} at ${x}, ${y}`);
    });
    contents?.on('will-frame-navigate', ({ url }) => seen.push(`to ${url}`));
    contents?.on('update-target-url', (_, url) => seen.push(`over ${url || 'no link'}`));
    return seen;
  });
  await act();
  try {
    await expect.poll(hasWorked).toBe(true);
  } catch (failure) {
    const under = "[...document.querySelectorAll(':hover')].map((one) => one.tagName).join(' ')";
    // What cannot be asked any more must not hide the failure.
    const orWhy = (asked: Promise<unknown>) => asked.catch((why: unknown) => String(why));
    const frames = window
      .frames()
      .map(async (one) => [one.url(), await orWhy(one.evaluate(under))]);
    const place = await orWhy(window.locator('.message iframe').boundingBox({ timeout: 1_000 }));
    const events = await orWhy(seen.jsonValue());
    // GitHub shows such a line as a warning beside the run.
    const what = JSON.stringify({ events, frames: await Promise.all(frames), place });
    console.log(`\n::warning title=Nothing came of the mouse::${what}`);
    throw failure;
  }
}

async function expectHarmless(sample: Sample, frame: Frame): Promise<void> {
  const address = frame.url();
  const before = await noted();
  // Long enough for a script, a refresh or a request.
  await window.waitForTimeout(250);
  const check = async () => {
    const isMarked = "'hacked' in window || document.documentElement.hasAttribute('hacked')";
    for (const one of [window, frame]) {
      expect(await one.evaluate(isMarked), sample.name).toBe(false);
    }
    // A frame inside the message never gets a page, so there is nothing to ask in it.
    for (const { url } of frame.childFrames().map((one) => ({ url: one.url() }))) {
      expect(url, sample.name).toMatch(/^$|^about:|^chrome-error:/);
    }
    expect(app.windows(), sample.name).toHaveLength(1);
    expect(window.url()).toBe('app://macmail/index.html');
    expect(await window.title()).toBe('MacMail');
  };
  await check();
  expect(await noted(), sample.name).toEqual(before);
  expect(frame.url(), sample.name).toBe(address);

  // The app's own button is on top, and a click reaches it.
  await searchField().click();
  await expect(searchField()).toBeFocused();

  await bringForward();
  // A real click on everything in the message that can be clicked, where it can be seen.
  const pane = await window.locator('.message').boundingBox();
  for (const target of await frame.locator('a, area, button, input, summary, form').all()) {
    const box = await target.boundingBox();
    if (!box || !pane) continue;
    const x = Math.max(box.x, pane.x) + Math.min(8, box.width / 2);
    const y = Math.max(box.y, pane.y) + Math.min(8, box.height / 2);
    if (x < pane.x + pane.width && y < pane.y + pane.height) await window.mouse.click(x, y);
  }
  await window.waitForTimeout(50);
  await check();
  const { opened } = await noted();
  for (const one of opened.slice(before.opened.length)) {
    expect(sample.opens ?? [], sample.name).toContain(one);
  }
}

/** Every address of another computer in Chromium's own log of what it asked the network for. */
async function contacted(log: string): Promise<string[]> {
  await app.close();
  const { events } = JSON.parse(readFileSync(log, 'utf8')) as { events: unknown[] };
  await launch();
  return (
    JSON.stringify(events).match(/\b(?:https?|wss?|ftp):\/\/[^"/\\]+|[\w-]+\.evil\.test/g) ?? []
  );
}

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-e2e-'));
  saved = join(userData, 'saved');
  mkdirSync(saved);
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`hostile messages do nothing, in ${colorScheme} mode`, () => expectNothing(colorScheme));
}

async function expectNothing(colorScheme: 'light' | 'dark'): Promise<void> {
  const log = join(userData, 'network.json');
  await launch(`--log-net-log=${log}`);
  await window.emulateMedia({ colorScheme });
  for (const [index, sample] of [...hostile, bodyColors].entries()) {
    const frame = await show(`Sample ${index}`, mail(`Sample ${index}`, sample.html));
    await expectHarmless(sample, frame);
    if (sample.remote !== undefined) {
      expect([sample.name, await remotePictures()]).toEqual([sample.name, sample.remote]);
      expect(await frame.content(), sample.name).not.toContain('evil.test');
    }
  }
  expect(await contacted(log)).toEqual([]);
}

test('the frame alone holds hostile messages that nothing has cleaned', async () => {
  const log = join(userData, 'network.json');
  await launch(`--log-net-log=${log}`);
  await show('Open', rawMail('Open'));
  for (const sample of hostile) {
    await expectHarmless(sample, await showUncleaned(sample.html));
  }
  // The clicks did land: these links went to the browser, as they should.
  expect((await noted()).opened).toEqual(hostile.flatMap(({ opens = [] }) => opens));

  // Cleaning takes the target away. Without it, the click leaves an empty frame and no more.
  const frame = await showUncleaned('<a target="_self" href="https://evil.test/instead">Here</a>');
  const isEmpty = async () => window.frames()[1]?.url() === 'chrome-error://chromewebdata/';
  await withMouse(() => frame.locator('a').click(), isEmpty);
  expect((await noted()).opened).not.toContain('https://evil.test/instead');
  expect(await contacted(log)).toEqual([]);
});

test('so does the frame in which a message is measured, which the window can reach into', async () => {
  const log = join(userData, 'network.json');
  await launch(`--log-net-log=${log}`);
  await show('Open', rawMail('Open'));
  const before = await noted();
  for (const { name, html } of hostile) {
    const state = await window.evaluate(`(async () => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-same-origin');
      frame.src = 'measuring.html';
      const isLoaded = new Promise((resolve) => frame.addEventListener('load', resolve));
      document.querySelector('.message').append(frame);
      await isLoaded;
      const inside = frame.contentDocument;
      inside.documentElement.innerHTML = ${JSON.stringify(html)};
      await new Promise((resolve) => setTimeout(resolve, 250));
      const isMarked = [window, frame.contentWindow, inside.documentElement, document.documentElement]
        .some((one) => 'hacked' in one || one.hasAttribute?.('hacked'));
      const address = frame.contentWindow.location.href;
      frame.remove();
      return { isMarked, address };
    })()`);
    expect(state, name).toEqual({ isMarked: false, address: 'app://macmail/measuring.html' });
    expect(app.windows(), name).toHaveLength(1);
    expect(window.url(), name).toBe('app://macmail/index.html');
  }
  // Nobody clicks in it, so nothing has gone to the browser.
  expect(await noted()).toEqual(before);
  expect(await contacted(log)).toEqual([]);
});

test('nothing but the frame can load a message, and only while it is shown', async () => {
  await launch();
  await show('Open', rawMail('Open'));
  const first = await showUncleaned('<p>First</p>');
  const address = first.url();
  await expect(first.locator('p')).toHaveText('First');
  const fetched = `fetch(${JSON.stringify(address)}).then((r) => r.status, () => 'refused')`;
  expect(await window.evaluate(fetched)).toBe('refused');
  const fromMain = (address: string) =>
    app.evaluate(
      ({ session }, address) =>
        session.defaultSession.fetch(address).then(
          ({ status }) => status,
          () => 'refused',
        ),
      address,
    );
  expect(await fromMain(address)).toBe('refused');
  const second = await showUncleaned('<p>Second</p>');
  await window.evaluate(`(() => {
    const old = document.createElement('iframe');
    old.src = ${JSON.stringify(address)};
    document.body.append(old);
  })()`);
  await window.waitForTimeout(300);
  const texts = await Promise.all(
    window.frames().map((frame) => frame.evaluate('document.body.innerText')),
  );
  expect(texts.join()).toContain('Second');
  expect(texts.join()).not.toContain('First');

  await window.evaluate(`location.assign(${JSON.stringify(second.url())})`);
  await window.waitForTimeout(300);
  expect(window.url()).toBe('app://macmail/index.html');
});

test('the address of a link shows as long as the mouse is on it, and no longer', async () => {
  await launch();
  const address = 'https://real.example/path';
  const frame = await show('Links', mail('Links', `<p><a href="${address}">Here</a></p>`));
  const link = window.locator('.link');
  // What the page around knows of the mouse is that it was on the search field all the time.
  await searchField().hover();
  await frame.locator('a').hover();
  await expect(link).toHaveText(address);
  await searchField().hover();
  await expect(link).toHaveText('');

  await frame.locator('a').hover();
  await expect(link).toHaveText(address);
  // Something else comes to the place where the page around has last seen the mouse.
  await window.evaluate(`document.querySelector('[type=search]').style.visibility = 'hidden'`);
  await window.waitForTimeout(500);
  await expect(link).toHaveText(address);

  // Another message comes under the mouse, which does not move.
  await deliver(app, 'demo-gmail', mail('Without', '<p>No link</p>'));
  await window.evaluate("document.querySelector('[role=listbox]').focus()");
  await expect(row(window, 'Without')).toBeVisible();
  await window.keyboard.press('ArrowUp');
  await expect(row(window, 'Without')).toHaveAttribute('aria-selected', 'true');
  await expect(link).toHaveText('');

  // No message is there any more.
  await (await show('More', mail('More', `<p><a href="${address}">Here</a></p>`)))
    .locator('a')
    .hover();
  await expect(link).toHaveText(address);
  await press(app, 'a', command);
  await expect(window.locator('.message-frame')).toHaveCount(0);
  await expect(link).toHaveText('');
});

test('in a conversation the address of a link stays while another message is opened', async () => {
  await launch();
  const address = 'https://real.example/path';
  const part = (at: number) =>
    mail('Together', `<p><a href="${address}/${at}">Here</a></p>`).replace(
      'Subject:',
      `Message-ID: <${at}@example.com>\r\nReferences: <1@example.com>\r\nSubject:`,
    );
  for (const at of [1, 2]) await deliver(app, 'demo-gmail', part(at));
  await expect(row(window, 'Together').locator('.thread-count')).toHaveText('2 messages');
  await row(window, 'Together').click();
  const frames = window.locator('.message-frame');
  await expect(frames).toHaveCount(2);
  await window.getByRole('button', { name: 'Fold this message' }).last().focus();
  await window.keyboard.press('Enter');
  await expect(frames).toHaveCount(1);

  await frames.first().contentFrame().locator('a').hover();
  const link = window.locator('.link');
  await expect(link).toHaveText(`${address}/1`);
  await window.keyboard.press('Enter');
  await expect(frames).toHaveCount(2);
  await expect(frames.last().contentFrame().locator('a')).toBeVisible();
  await expect(link).toHaveText(`${address}/1`);
  await searchField().hover();
  await expect(link).toHaveText('');
  await frames.last().contentFrame().locator('a').hover();
  await expect(link).toHaveText(`${address}/2`);
});

test('a link opens outside once for each real click, and its true address shows', async () => {
  await launch();
  const html = `<p><a id="web" href="https://real.example/path?a=1">https://bank.example/</a></p>
    <p><a id="more" href="https://more.example/?subject=Hi">More</a></p>
    <p><a id="far" target="_self" href="https://real.example/self">Self</a></p>
    <p><a id="section" href="#web">Part</a></p>`;
  const frame = await show('Links', mail('Links', html));
  const link = window.locator('.link');
  await withMouse(
    () => frame.locator('#web').hover(),
    async () => (await link.textContent()) === 'https://real.example/path?a=1',
  );
  await searchField().hover();
  await expect(link).toHaveText('');
  expect((await noted()).opened).toEqual([]);

  await bringForward();
  await frame.locator('#web').click();
  await frame.locator('#more').click();
  await frame.locator('#far').click();
  await frame.locator('#section').click();
  const all = [
    'https://real.example/path?a=1',
    'https://more.example/?subject=Hi',
    'https://real.example/self',
  ];
  await expect.poll(async () => (await noted()).opened).toEqual(all);
  await frame.locator('#web').dblclick();
  await expect.poll(async () => (await noted()).opened).toEqual([...all, all[0]]);
  expect(app.windows()).toHaveLength(1);

  // The Return key does the same. Playwright's key presses go past the event that Electron sends
  // for a real one, and Electron's own do not reach the frame, so it takes both.
  await window.waitForTimeout(1_100);
  await frame.locator('#more').press('Enter');
  await window.waitForTimeout(100);
  expect((await noted()).opened).toHaveLength(4);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.webContents.sendInputEvent({
      type: 'keyDown',
      keyCode: 'Return',
    }),
  );
  await frame.locator('#more').press('Enter');
  await expect.poll(async () => (await noted()).opened).toEqual([...all, all[0], all[1]]);

  // A script of the page is no click, and neither is one in a window that is not in front.
  await window.waitForTimeout(1_100);
  await window.evaluate("open('https://script.example/')");
  await openSelfTest(app);
  await expect.poll(isInFront).toBe(false);
  await frame.locator('#web').click();
  await window.waitForTimeout(300);
  expect((await noted()).opened).toHaveLength(5);
});

const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==',
  'base64',
);
const inline = (id: string, content: Buffer, type: string): Part => ({
  headers: [`Content-Type: ${type}`, `Content-ID: <${id}>`, 'Content-Disposition: inline'],
  content,
});

test('pictures of the message show, remote ones leave a mark, and styles stay', async () => {
  await launch();
  const html = `<html><head><title>Hidden</title><style><!--
      .a { color: rgb(1, 2, 3); background-image: url(cid:logo@example.com) }
      @media (prefers-color-scheme: dark) { .a { color: rgb(9, 9, 9) } }
    --></style></head><body bgcolor="#eeeeee"><p class="a">Styled</p>
    <img id="own" src="cid:logo%40example.com"><img id="svg" src="cid:drawing">
    <img id="far" width="80" height="20" src="https://pictures.example/a.png" srcset="https://pictures.example/b.png 2x">
    <table id="back" background="https://pictures.example/c.png"><tr><td>Cell</td></tr></table>
    </body></html>`;
  await window.emulateMedia({ colorScheme: 'dark' });
  const dark = await show(
    'Pictures',
    mail('Pictures', html, [
      inline('logo@example.com', pixel, 'image/png'),
      inline('drawing', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml'),
    ]),
  );
  // The colors of the message itself are there only on light.
  await chooseMenuItem(app, 'Show on Light Background');
  await expect.poll(() => dark.isDetached()).toBe(true);
  const frame = await messageFrame();
  expect(await remotePictures()).toBe(2);
  const look = await frame.evaluate(`(() => {
    const of = (selector) => document.querySelector(selector);
    return {
      color: getComputedStyle(of('.a')).color,
      picture: getComputedStyle(of('.a')).backgroundImage.slice(0, 27),
      page: getComputedStyle(document.documentElement).backgroundColor,
      body: getComputedStyle(document.body).backgroundColor,
      own: of('#own').naturalWidth,
      svg: of('#svg').hasAttribute('src'),
      far: of('#far').offsetWidth,
      marked: [...document.querySelectorAll('[data-remote-picture]')].map(({ id }) => id),
      text: document.body.innerText.includes('Hidden'),
    };
  })()`);
  expect(look).toEqual({
    color: 'rgb(1, 2, 3)',
    picture: 'url("data:image/png;base64,',
    page: 'rgb(255, 255, 255)',
    body: 'rgb(238, 238, 238)',
    own: 1,
    svg: false,
    far: 80,
    marked: ['far', 'back'],
    text: false,
  });
  // The picture that the text shows is not listed again. The drawing would be lost without it.
  await expect(window.getByRole('listitem')).toHaveCount(1);
});

test('plain text keeps its lines, has links, and follows the light or dark setting', async () => {
  await launch();
  const text = 'Hello <b>Kim</b>,\n\n  two spaces: https://example.com/a?b=1&c=2.\nkim@example.com';
  const frame = await show('Plain', rawMail('Plain', text));
  expect(await frame.evaluate('document.body.innerText.trim()')).toBe(text);
  expect(await frame.evaluate('[...document.links].map(({ href }) => href)')).toEqual([
    'https://example.com/a?b=1&c=2',
    'mailto:kim@example.com',
  ]);
  const color = () => frame.evaluate('getComputedStyle(document.body).color');
  await window.emulateMedia({ colorScheme: 'light' });
  expect(await color()).toBe('rgb(0, 0, 0)');
  await window.emulateMedia({ colorScheme: 'dark' });
  expect(await color()).toBe('rgb(255, 255, 255)');
});

test('a window gets the headers and the source, and a code when a message is gone', async () => {
  await launch();
  const raw = rawMail('Whole');
  await deliver(app, 'demo-gmail', raw);
  const id = await idOf(window, 'demo-gmail', 'Whole');
  const { headers } = await window.evaluate((id) => macmail.readMessage(id), id);
  expect(headers).toBe(raw.slice(0, raw.indexOf('\r\n\r\n')));
  expect(await window.evaluate((id) => macmail.source(id), id)).toBe(raw);
  const failed = await window.evaluate(() =>
    macmail.readMessage(999_999).then(
      () => undefined,
      (failure) => ({ ...failure }),
    ),
  );
  expect(failed).toEqual({ code: 'message-gone', message: 'The message is not there any more.' });
});

const names: [sent: string, saved: string][] = [
  ['report.pdf', 'report.pdf'],
  ['../../evil', 'evil'],
  ['.hidden', 'hidden'],
  ['a/b:c', 'a-b-c'],
  [`${'long'.repeat(75)}.txt`, `${'long'.repeat(75).slice(0, 251)}.txt`],
  ['invoice\u202efdp.command', 'invoicefdp.command'],
];
const contents = names.map((_, index) => randomBytes(1_000 * index + index));

/** The mark that makes macOS check a file before it is opened. */
function expectMarked(path: string): void {
  if (process.platform !== 'darwin') return;
  const mark = execFileSync('xattr', ['-p', 'com.apple.quarantine', path], { encoding: 'utf8' });
  expect(mark).toContain('MacMail');
}

test('attachments are saved byte for byte under a harmless name', async () => {
  await launch();
  const parts = names.map(([name], index) => attachment(name, contents[index] ?? Buffer.alloc(0)));
  await show('Files', mail('Files', '<p>See the files.</p>', parts));
  const rows = window.getByRole('listitem');
  await expect(rows).toHaveCount(names.length);
  // Quarantine and an older file with the same name do not get in the way.
  writeFileSync(join(saved, 'report.pdf'), 'older');
  for (const [index, [, name]] of names.entries()) {
    await expect(rows.nth(index)).toContainText(name);
    await rows.nth(index).getByRole('button', { name: 'Save' }).click();
    const path = join(saved, name);
    await expect
      .poll(() => existsSync(path) && readFileSync(path).equals(contents[index] ?? Buffer.alloc(0)))
      .toBe(true);
    expectMarked(path);
  }
  expect((await noted()).suggested).toEqual(names.map(([, name]) => name));
  expect(readdirSync(saved).sort()).toEqual(names.map(([, name]) => name).sort());
  expect(existsSync(join(userData, 'evil'))).toBe(false);

  // All of them again, next to the ones that are there now.
  await window.getByRole('button', { name: 'Save All' }).click();
  await expect.poll(() => readdirSync(saved)).toHaveLength(2 * names.length);
  await expect
    .poll(() => readFileSync(join(saved, 'invoicefdp 2.command')).equals(contents.at(-1) ?? pixel))
    .toBe(true);
  expect(readFileSync(join(saved, 'report 2.pdf'))).toEqual(contents[0]);
  expectMarked(join(saved, 'report 2.pdf'));
  expect((await noted()).opened).toEqual([]);
});

test('Quick Look gets a copy that is gone after quitting, and after a crash too', async () => {
  const previews = join(userData, 'previews');
  mkdirSync(join(previews, 'left over'), { recursive: true });
  await launch();
  expect(existsSync(previews)).toBe(false);
  await app.evaluate(({ BrowserWindow }) => {
    // It exists on a Mac only, and would open a panel there.
    BrowserWindow.prototype.previewFile = () => {};
  });
  const script = Buffer.from('#!/bin/sh\necho hello\n');
  await show('Script', mail('Script', '<p>Run me.</p>', [attachment('run.command', script)]));
  await window.getByRole('button', { name: 'Quick Look' }).click();
  const copy = () => readdirSync(previews, { recursive: true, encoding: 'utf8' });
  await expect.poll(() => (existsSync(previews) ? copy() : [])).toHaveLength(2);
  const path = join(previews, copy().find((name) => name.endsWith('run.command')) ?? '');
  await expect.poll(() => readFileSync(path).equals(script)).toBe(true);
  expectMarked(path);
  await app.close();
  expect(existsSync(previews)).toBe(false);
  await launch();
});

test('a failure to save says why, in words without a path', async () => {
  await launch();
  await show('File', mail('File', '<p>One</p>', [attachment('a.txt', pixel)]));
  rmSync(saved, { recursive: true });
  await window.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(window.getByRole('alert')).toContainText('The attachment could not be saved.');
});
