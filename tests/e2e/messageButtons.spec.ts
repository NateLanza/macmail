/** The buttons on the line between the head of a message and its text. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { type ElectronApplication, expect, type Locator, type Page, test } from 'playwright/test';
import { type MessageParts, writeMessage } from '../../src/fakes/mime.ts';
import {
  chooseFromMenu,
  chooseMenuItem,
  deliver,
  launchApp,
  list,
  onServer,
  openFolder,
  row,
  rows,
  upToDate,
} from './app.ts';
import { field, ready } from './writing.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-buttons-'));
  app = await launchApp(userData);
  window = await app.firstWindow();
  await upToDate(window);
  await openFolder(window, 'demo-gmail', 'Inbox');
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

const pat = { name: 'Pat Example', address: 'pat@prints.example' };
const kim = { name: 'Kim Example', address: 'kim@example.com' };
const alex = { name: 'Alex Marlow', address: 'alex@gmail-like.test' };

/** Delivers a message, or a conversation of several, and opens it. */
async function open(subject: string, changes: Partial<MessageParts> = {}, count = 1) {
  const id = (index: number) => `<${subject.replaceAll(' ', '-')}-${index}@prints.example>`;
  for (let index = 0; index < count; index += 1) {
    const message = writeMessage({
      ...{ id: id(index), date: Date.now() - (count - index) * 60_000, subject },
      ...{ from: pat, to: [alex, kim], text: `Text ${index + 1} of it`, ...changes },
      references: Array.from({ length: index }, (_, before) => id(before)),
    });
    await deliver(app, 'demo-gmail', message);
  }
  if (count > 1) await expect(row(window, subject).getByTitle(`${count} messages`)).toBeVisible();
  await row(window, subject).click();
  await expect(head()).toHaveCount(count);
}

const pane = () => window.getByRole('main', { name: 'Message' });
const head = () => pane().locator('.message-head');
const group = (at: Page | Locator = window) =>
  at.getByRole('group', { name: 'Buttons for this message' });
const button = (name: string, at: Page | Locator = window) =>
  group(at).getByRole('button', { name, exact: true });
/** What the buttons are called, once they show: they come a moment after the mouse. */
async function names(at: Page | Locator = window) {
  await expect(group(at)).toBeVisible();
  const all = group(at).getByRole('button');
  return all.evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')));
}
const toHead = (at: Page | Locator = window) =>
  at.locator('.message-head').hover({ position: { x: 12, y: 8 } });
const article = (at: number) => pane().getByRole('article').nth(at);
const notice = (text: string) => window.getByRole('status').filter({ hasText: text });
/** What has the keyboard, by its id. */
const focused = () => window.evaluate('document.activeElement?.id') as Promise<string>;

/** Presses a button that opens a window for writing, and says what is in it. */
async function writingBy(press: () => Promise<void>) {
  const opened = app.waitForEvent('window');
  await press();
  const page = await ready(await opened);
  const subject = await field(page, 'Subject').inputValue();
  const text = await page.frameLocator('iframe').locator('#text').innerText();
  const recipients = await page.locator('.recipient-name').allInnerTexts();
  await (await app.browserWindow(page)).evaluate((one: BrowserWindow) => one.close());
  await expect.poll(() => app.windows().length).toBe(1);
  return { subject, text, recipients };
}

test('they show while the mouse is on the head or on them, and the keyboard is not theirs', async () => {
  await open('Prints');
  await expect(group()).toHaveCount(0);
  await toHead();
  await expect(group()).toBeVisible();
  await button('Forward').hover();
  await window.waitForTimeout(200);
  await expect(group()).toBeVisible();
  // Its lower half is over the text, where the mouse does not lose it.
  const { x, y, width, height } = (await group().boundingBox()) ?? {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  };
  expect(height).toBe(28);
  await window.mouse.move(x + width / 2, y + height - 3);
  await window.waitForTimeout(200);
  await expect(group()).toBeVisible();
  // Playwright gives a move over a frame to that frame alone. The system tells the page too, as here.
  await app.evaluate(
    ({ BrowserWindow }, [x, y]) =>
      BrowserWindow.getAllWindows()[0]?.webContents.sendInputEvent({ type: 'mouseMove', x, y }),
    [Math.round(x + width / 2), Math.round(y + 120)] as const,
  );
  await expect(group()).toHaveCount(0);
  await toHead();
  await expect(group()).toBeVisible();
  await list(window).hover();
  await expect(group()).toHaveCount(0);

  // Tab goes from the list past them, whether they show or not.
  await toHead();
  await expect(group()).toBeVisible();
  await expect(button('Reply')).toHaveAttribute('title', /^Reply \(.*R\)$/);
  await list(window).focus();
  for (let count = 0; count < 12; count += 1) {
    await window.keyboard.press('Tab');
    const isInside = "Boolean(document.activeElement?.closest('.line-buttons'))";
    expect(await window.evaluate(isInside)).toBe(false);
  }
});

test('each does its command for the message that is alone in the pane', async () => {
  await open('Prints');
  await toHead();
  expect(await names()).toEqual([
    'Reply',
    'Reply All',
    'Forward',
    expect.stringMatching(/^Mark as/),
    'Delete',
    'More Actions',
  ]);
  const reply = await writingBy(() => button('Reply').click());
  expect(reply).toMatchObject({ subject: 'Re: Prints', recipients: ['Pat Example'] });
  await toHead();
  const all = await writingBy(() => button('Reply All').click());
  expect(all.recipients).toEqual(['Pat Example', 'Kim Example']);
  await toHead();
  expect((await writingBy(() => button('Forward').click())).subject).toBe('Fwd: Prints');

  // It is read by now, and stays as the user says.
  await list(window).focus();
  await toHead();
  await button('Mark as Unread').click();
  await expect(row(window, 'Prints').getByLabel('Unread')).toBeVisible();
  await button('Mark as Read').click();
  await expect(row(window, 'Prints').getByLabel('Unread')).toHaveCount(0);
  expect(await focused()).toBe('messages');

  await chooseFromMenu(app, 'All Headers');
  await button('More Actions').click();
  await expect(window.getByRole('region', { name: 'All headers' })).toContainText('Message-ID');
  await chooseFromMenu(app, 'Raw Source');
  await toHead();
  await button('More Actions').click();
  await expect(window.getByRole('region', { name: 'Source' })).toContainText('Subject: Prints');

  await toHead();
  await button('Delete').click();
  await expect(notice('Moved 1 message to Trash')).toBeVisible();
  await expect(row(window, 'Prints')).toHaveCount(0);
  expect(await focused()).toBe('messages');
});

test('in a conversation each open message has its own, and only that one is meant', async () => {
  await open('Prints', {}, 3);
  await toHead(article(1));
  await expect(group()).toHaveCount(1);
  await expect(group(article(1))).toBeVisible();
  const reply = await writingBy(() => button('Reply', article(1)).click());
  expect(reply.text).toContain('Text 2 of it');

  await toHead(article(1));
  await expect(button('Mark as Unread', article(1))).toBeVisible({ timeout: 5_000 });
  await list(window).focus();
  await button('Mark as Unread', article(1)).click();
  await expect(button('Mark as Read', article(1))).toBeVisible();
  expect(await focused()).toBe('messages');
  const flags = async () =>
    (await onServer(app, 'demo-gmail', 'INBOX'))
      .filter(({ subject }) => subject === 'Prints')
      .map((one) => one.flags.includes('\\Seen'));
  await expect.poll(flags).toEqual([true, false, true]);

  await chooseFromMenu(app, 'All Headers');
  await button('More Actions', article(1)).click();
  await expect(article(1).getByRole('region', { name: 'All headers' })).toContainText('-1@prints');
  await expect(window.getByRole('region', { name: 'All headers' })).toHaveCount(1);

  await toHead(article(1));
  await button('Delete', article(1)).click();
  await expect(notice('Moved 1 message to Trash')).toBeVisible();
  await expect(head()).toHaveCount(2);
  await expect(article(1).frameLocator('.message-frame').locator('body')).toHaveText(/Text 3/);
});

test('what cannot be done has no button, and in Trash the button says what it does', async () => {
  await openFolder(window, 'demo-gmail', 'Drafts');
  await rows(window).first().click();
  await toHead();
  await expect(group()).toBeVisible();
  expect(await names()).toEqual([expect.stringMatching(/^Mark as/), 'Delete', 'More Actions']);
  await openFolder(window, 'demo-gmail', 'Trash');
  await rows(window).first().click();
  await toHead();
  await expect(button('Delete Forever')).toBeVisible();
  await openFolder(window, 'demo-gmail', 'Junk');
  await rows(window).first().click();
  await toHead();
  await expect(button('Delete')).toBeVisible();
});

/** What the buttons lie over: the words and the buttons of the window, by what they say. */
const covered = () =>
  window.evaluate(`(() => {
    const group = [...document.querySelectorAll('.line-buttons')].find(
      (one) => getComputedStyle(one).visibility === 'visible',
    );
    const over = group.getBoundingClientRect();
    const meets = (one, clip) =>
      one.width > 0 &&
      Math.min(one.right, clip.right) > over.left &&
      Math.max(one.left, clip.left) < over.right &&
      Math.min(one.bottom, clip.bottom) > over.top &&
      Math.max(one.top, clip.top) < over.bottom;
    const found = [];
    for (const part of [group.parentElement.previousElementSibling, group.parentElement.nextElementSibling]) {
      if (part.classList.contains('message')) continue;
      // What is scrolled out of sight is cut off inside the border.
      const { left, right, top } = part.getBoundingClientRect();
      const start = top + part.clientTop;
      const clip = { left, right, top: start, bottom: start + part.clientHeight };
      const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(walker.currentNode);
        if ([...range.getClientRects()].some((one) => meets(one, clip))) found.push(range.toString());
      }
      for (const one of part.querySelectorAll('button, svg')) {
        if (meets(one.getBoundingClientRect(), clip)) found.push(one.outerHTML);
      }
    }
    return found;
  })()`);

/** Half of the group is above the line, which is where the head ends. */
async function expectAtLine(): Promise<void> {
  const [buttons, above] = [await group().boundingBox(), await head().first().boundingBox()];
  const line = (above?.y ?? 0) + (above?.height ?? 0) + 0.5;
  expect(Math.abs((buttons?.y ?? 0) + 14 - line)).toBeLessThanOrEqual(1);
}

test('they cover no word and no button beside the text, at the smallest window too', async () => {
  const setSize = async (width: number, height: number) =>
    (await app.browserWindow(window)).evaluate(
      (one: BrowserWindow, [width, height]) => one.setSize(width, height),
      [width, height] as const,
    );
  const content = Buffer.from('Some words');
  const files = ['plan.txt', 'a much longer name for the notes.txt'].map((name) => ({
    ...{ name, type: 'text/plain', content },
  }));
  const html = '<p>Words</p><img src="https://pictures.example/a.png" alt="">';
  const many = Array.from({ length: 60 }, (_, index) => ({
    ...{ name: `Person Number ${index}`, address: `person${index}@example.com` },
  }));
  const messages: [string, Partial<MessageParts>][] = [
    ['Plain', {}],
    ['Files', { attachments: files }],
    ['Remote', { html }],
    ['Both', { html, attachments: files }],
    ['Many', { to: many, html }],
  ];
  for (const [subject, changes] of messages) {
    await setSize(1100, 700);
    await open(subject, changes);
    if (changes.html) await expect(pane().getByText(/not loaded/)).toBeVisible();
    if (subject === 'Many') await pane().getByRole('button', { name: /more$/ }).click();
    for (const [width, height] of [
      [1100, 700],
      [700, 420],
    ] as const) {
      await setSize(width, height);
      await expect.poll(() => window.evaluate('innerWidth')).toBe(width);
      // A long head scrolls, and the line stays where it is.
      for (const top of [0, 40, 100_000]) {
        await head().evaluate((one, top) => one.scrollTo(0, top), top);
        await toHead();
        await expect(group()).toBeVisible();
        expect(await covered(), `${subject}, ${width}, ${top}`).toEqual([]);
        await expectAtLine();
        await list(window).hover();
      }
    }
  }
  await toHead();
  for (const item of ['All Headers', 'Raw Source']) {
    await chooseFromMenu(app, item);
    await toHead();
    await button('More Actions').click();
    await expect(window.locator(item === 'All Headers' ? '.headers' : '.source')).toBeVisible();
    await toHead();
    await expect(group()).toBeVisible();
    expect(await covered(), item).toEqual([]);
  }
});

test('with a small text too, they lie over the margin of the message only', async () => {
  await open('Prints');
  for (const times of [0, 1, 4]) {
    for (let count = 0; count < times; count += 1) await chooseMenuItem(app, 'Make Text Smaller');
    await toHead();
    await expect(group()).toBeVisible();
    const buttons = await group().boundingBox();
    const frame = pane().locator('.message-frame');
    const zoom = Number(
      await frame.evaluate((one) => one.computedStyleMap().get('zoom')?.toString()),
    );
    // As messageStyle.ts has it for a page that says nothing else.
    const margin = 16 * zoom;
    const first = ((await frame.boundingBox())?.y ?? 0) + margin;
    expect((buttons?.y ?? 0) + (buttons?.height ?? 0), `${zoom}`).toBeLessThanOrEqual(first + 0.5);
    await list(window).hover();
  }
});
