import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { writeMessage } from '../../src/fakes/mime.ts';
import { type PictureServer, startPictureFake } from '../../src/fakes/pictures.ts';
import { chooseMenuItem, command, deliver, launchApp, press, row, rows } from './app.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;
let pictures: PictureServer;

const launch = async () => {
  app = await launchApp(userData);
  window = await app.firstWindow();
  await window.setViewportSize({ width: 1200, height: 800 });
  await rows(window).first().waitFor();
};
test.beforeEach(async () => {
  pictures = await startPictureFake();
  userData = mkdtempSync(join(tmpdir(), 'macmail-e2e-'));
  await launch();
});
test.afterEach(async () => {
  await app.close();
  await pictures.stop();
  rmSync(userData, { recursive: true, force: true });
});

const paragraphs = (count: number) =>
  Array.from({ length: count }, (_, index) => `<p>Paragraph ${index + 1} of it.</p>`).join('');

/** Delivers the messages of one conversation, oldest first, and opens it. */
async function show(subject: string, bodies: readonly string[]): Promise<void> {
  const name = subject.replaceAll(' ', '-');
  const id = (index: number) => `<${name}-${index}@example.com>`;
  for (const [index, html] of bodies.entries()) {
    const message = writeMessage({
      ...{ id: id(index), date: Date.now() - (bodies.length - index) * 60_000, subject },
      from: { name: 'Pat Example', address: 'pat@prints.example' },
      to: [{ name: 'Alex Marlow', address: 'alex@gmail-like.test' }],
      references: bodies.slice(0, index).map((_, before) => id(before)),
      ...{ text: 'Words', html },
    });
    await deliver(app, 'demo-gmail', message);
  }
  const { length } = bodies;
  if (length > 1)
    await expect(row(window, subject).locator('.thread-count')).toHaveText(`${length} messages`);
  await row(window, subject).click();
}

const opened = () => window.locator('.opened-message');
const place = (at: number) => opened().nth(at).locator('.message');
const inside = (at: number) => place(at).frameLocator('.message-frame');
const heightOf = async (at: number) => (await place(at).boundingBox())?.height ?? 0;
/** The message fills its frame, so there is nothing to scroll in it and no large blank below. */
const expectFitting = (at: number) =>
  expect
    .poll(() =>
      inside(at)
        .locator('body')
        .evaluate((body) => {
          const { scrollHeight, clientHeight } = body.ownerDocument.documentElement;
          return {
            isScrolled: scrollHeight > clientHeight,
            isBlank: clientHeight > body.getBoundingClientRect().bottom + 40,
          };
        })
        .catch(() => undefined),
    )
    .toEqual({ isScrolled: false, isBlank: false });

test('in a conversation each message is as high as it is', async () => {
  await show('Heights', [
    '<p>Short.</p>',
    paragraphs(400),
    `<p>One with a picture.</p><img src="${pictures.address}/poster.png">`,
  ]);
  await expect(opened()).toHaveCount(3);
  for (const at of [0, 1, 2]) await expectFitting(at);
  // Its head is whole too.
  const isCut = window
    .locator('.message-head')
    .evaluateAll((all) => all.some((one) => one.scrollHeight > one.clientHeight));
  expect(await isCut).toBe(false);
  expect(await heightOf(0)).toBeLessThan(100);
  expect(await heightOf(1)).toBeGreaterThan(10_000);

  // A picture that comes late makes the message higher.
  const before = await heightOf(2);
  await opened().nth(2).getByRole('button', { name: 'Load Pictures' }).click();
  await expect.poll(() => heightOf(2)).toBeGreaterThan(before + 250);
  await expectFitting(2);

  // So do another size of the text and another width of the window.
  const usual = await heightOf(1);
  await chooseMenuItem(app, 'Make Text Bigger');
  await expect.poll(() => heightOf(1)).toBeGreaterThan(usual * 1.2);
  for (const at of [0, 1, 2]) await expectFitting(at);
  await chooseMenuItem(app, 'Make Text Normal Size');
  await expect.poll(() => heightOf(1)).toBe(usual);
});

test('a line that needs more room in a narrow window makes the message higher', async () => {
  await show('Lines', ['<p>First.</p>', `<p>${'Many words in one paragraph. '.repeat(100)}</p>`]);
  await expectFitting(1);
  const wide = await heightOf(1);
  await window.setViewportSize({ width: 800, height: 800 });
  await expect.poll(() => heightOf(1)).toBeGreaterThan(wide * 1.3);
  await expectFitting(1);
});

test('no bar stays at the side of a message while the window gets narrower', async () => {
  await show('Bars', ['<p>First.</p>', `<p>${'Many words in one paragraph. '.repeat(100)}</p>`]);
  // At some of these widths a bar would need the lines that it makes itself.
  for (let width = 1190; width > 960; width -= 11) {
    await window.setViewportSize({ width, height: 800 });
    await expectFitting(1);
  }
});

test('a message that scrolls inside its frame stays where it is when the window changes', async () => {
  const words = paragraphs(100);
  const bodies = [`<div style="height: 50vh">High</div>${words}`, `<div style="height: 120000px">`];
  await show('Own bars', ['<p>First.</p>', ...bodies]);
  const root = (at: number) => inside(at).locator('html');
  const scrolled = (at: number) => root(at).evaluate((html) => html.scrollTop);
  const before: number[] = [];
  for (const at of [1, 2]) {
    await expect.poll(() => heightOf(at)).toBeGreaterThan(1000);
    // The height is known now, and what follows from it has been done a moment later.
    await window.waitForTimeout(700);
    await root(at).evaluate((html) => html.scrollTo(0, html.scrollHeight));
    before.push(await scrolled(at));
  }
  expect(Math.min(...before)).toBeGreaterThan(300);
  for (const width of [1199, 1190]) {
    await window.setViewportSize({ width, height: 800 });
    for (let count = 0; count < 7; count += 1) {
      await window.waitForTimeout(100);
      expect(Math.abs((await scrolled(1)) - (before[0] ?? 0))).toBeLessThan(50);
      expect(Math.abs((await scrolled(2)) - (before[1] ?? 0))).toBeLessThan(50);
    }
  }
});

test('a message cannot make itself as high as it likes', async () => {
  await show('Very high', [
    '<p>First.</p>',
    '<div style="height: 10000000px">High</div>',
    '<html style="height: 100%"><body style="min-height: 100vh"><p>Third.</p></body></html>',
  ]);
  await expect.poll(() => heightOf(1)).toBe(100_000);
  // One whose height depends on that of the frame does not grow without an end.
  await expect.poll(() => heightOf(2)).toBeLessThan(200);
  await expect(inside(2).locator('p')).toHaveText('Third.');
});

test('the text of messages has its own size, which is kept', async () => {
  await show('Sizes', [paragraphs(200)]);
  const frame = () => window.frameLocator('.message-frame');
  // The page in the frame sees less room the larger its text is.
  const size = async () => {
    const room = await frame()
      .locator('html')
      .evaluate(
        (html) => (html.ownerDocument.defaultView as unknown as { innerWidth: number }).innerWidth,
      );
    return (((await window.locator('.message').boundingBox())?.width ?? 0) / room).toFixed(1);
  };
  await expect(frame().getByText('Paragraph 100 of it.')).toBeAttached();
  const list = await rows(window).first().boundingBox();
  await rows(window).first().focus();
  await press(app, '=', command);
  await expect.poll(size).toBe('1.3');
  await press(app, '=', command);
  await expect.poll(size).toBe('1.5');
  // Only the message has another size.
  expect(await rows(window).first().boundingBox()).toEqual(list);

  await app.close();
  await launch();
  await row(window, 'Sizes').click();
  await expect.poll(size).toBe('1.5');
  await rows(window).first().focus();
  await press(app, '-', command);
  await expect.poll(size).toBe('1.3');
  await press(app, '0', command);
  await expect.poll(size).toBe('1.0');
  const enabled = await app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu();
    return ['bigger', 'smaller', 'normal-size'].map((id) => menu?.getMenuItemById(id)?.enabled);
  });
  expect(enabled).toEqual([true, true, false]);
});

test('what the user reads stays in sight when the text gets another size', async () => {
  await show('Place', [paragraphs(100), paragraphs(100)]);
  await expectFitting(1);
  const target = inside(1).getByText('Paragraph 60 of it.', { exact: true });
  /** How far it is below the top of the pane, in pixels of the window. */
  const below = async () => {
    const zoom = await window
      .locator('.message-frame')
      .nth(1)
      .evaluate((frame) => (frame as unknown as { currentCSSZoom: number }).currentCSSZoom);
    const y = await target.evaluate((element) => element.getBoundingClientRect().y);
    const message = (await place(1).boundingBox())?.y ?? 0;
    const pane = (await window.locator('.thread').boundingBox())?.y ?? 0;
    return Math.round(message + y * zoom - pane);
  };
  const { x = 0, y = 0 } = (await window.locator('.thread').boundingBox()) ?? {};
  await window.mouse.move(x + 50, y + 200);
  await window.mouse.wheel(0, (await below()) - 60);
  await expect.poll(async () => Math.abs((await below()) - 60)).toBeLessThan(5);
  for (const label of ['Make Text Bigger', 'Make Text Bigger', 'Make Text Normal Size']) {
    await chooseMenuItem(app, label);
    await expectFitting(1);
    await expect.poll(below).toBeGreaterThan(-20);
    expect(await below()).toBeLessThan(300);
  }
});

test('in one message alone too', async () => {
  await show('Place alone', [paragraphs(200)]);
  const frame = window.frameLocator('.message-frame');
  const target = frame.getByText('Paragraph 100 of it.', { exact: true });
  const top = () => target.evaluate((element) => element.getBoundingClientRect().y);
  await target.evaluate((element) => element.scrollIntoView());
  await expect.poll(top).toBeLessThan(20);
  for (const label of ['Make Text Bigger', 'Make Text Bigger', 'Make Text Normal Size']) {
    await chooseMenuItem(app, label);
    await window.waitForTimeout(200);
    expect(await top()).toBeGreaterThan(-60);
    expect(await top()).toBeLessThan(300);
  }
});
