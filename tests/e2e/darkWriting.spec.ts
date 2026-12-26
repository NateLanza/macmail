/** The text that is written, in dark mode: dark for the eye, and the same in every other way. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { textChoices } from '../../src/shared/writing.ts';
import { askSettings, command, deliver, idOf, openSettings, press } from './app.ts';
import {
  type Color,
  colorOf,
  contrast,
  difference,
  hueDifference,
  inkAndPaper,
  look,
  pixelsOf,
} from './pixels.ts';
import {
  launchDemo,
  newMessage,
  paste,
  received,
  select,
  send,
  text,
  toMainWindow,
  writer,
} from './writing.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-dark-'));
  // Letters of two pixels a point have some that are nothing but ink.
  ({ app, window } = await launchDemo(userData, {}, '--force-device-scale-factor=2'));
});
test.afterAll(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

const page: Color = [0x1e, 0x1e, 0x20];
const inDark = (one: Page) => one.emulateMedia({ colorScheme: 'dark' });

/** A picture with a stripe of each color, 40 points wide. */
const stripes = (...colors: string[]) =>
  window.evaluate(`(() => {
    const colors = ${JSON.stringify(colors)};
    const canvas = document.createElement('canvas');
    Object.assign(canvas, { width: colors.length * 40, height: 40 });
    const context = canvas.getContext('2d');
    for (const [at, color] of colors.entries()) {
      context.fillStyle = color;
      context.fillRect(at * 40, 0, 40, 40);
    }
    return canvas.toDataURL();
  })()`) as Promise<string>;

/** The colors in the middle of the stripes, as they are on the screen. */
async function stripesOf(one: Page, alt: string, count: number): Promise<Color[]> {
  const picture = text(one).getByAltText(alt);
  const { width, pixels } = await pixelsOf(window, await picture.screenshot());
  // Two pixels a point.
  const middle = 40 * width;
  return Array.from({ length: count }, (_, at) => pixels[middle + at * 80 + 40] ?? [0, 0, 0]);
}

/** Puts a message with this HTML into the inbox, and opens an answer to it. */
async function answerTo(subject: string, html: string): Promise<Page> {
  const lines = [
    'From: Robin Example <robin@example.com>',
    'Reply-To: alex@studio.example',
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html).toString('base64').replace(/.{76}/g, '$&\r\n'),
    '',
  ];
  await deliver(app, 'demo-gmail', lines.join('\r\n'));
  const id = await idOf(window, 'demo-gmail', subject);
  return writer(app, () => window.evaluate((id) => macmail.answerMessage('reply', id), id));
}

const words = (one: Page, some: string) => text(one).getByText(some, { exact: true });

/** The text has this, with its look, as `Paste with Formatting` puts it there. */
async function withText(html: string): Promise<Page> {
  const one = await newMessage(app, window);
  await inDark(one);
  await text(one).click();
  await paste(app, { html }, 'Paste with Formatting');
  return one;
}

test('the page is dark and its text light, with every color and highlight of the menus', async () => {
  const colors = textChoices.colors.filter(({ value }) => value);
  const highlights = textChoices.highlights.filter(({ value }) => value);
  const one = await withText(`
    <p>Words without a color, which are most of the text here, and a <a href="https://example.com">link</a></p>
    ${colors.map(({ label, value }) => `<p><span style="color: ${value}">Text ${label}</span></p>`).join('')}
    <p><span style="color: #000001">Black by hand</span></p>
    ${highlights.map(({ label, value }) => `<p><span style="background-color: ${value}">On ${label}</span></p>`).join('')}
    <p><span style="background-color: #fff27a; color: #c4180c">Red on yellow</span></p>`);

  const plain = await inkAndPaper(window, text(one).locator('div').first());
  expect(difference(plain.paper, page)).toBeLessThanOrEqual(4);
  expect(look(plain.ink).lightness).toBeGreaterThan(0.85);
  const link = await inkAndPaper(window, words(one, 'link'));
  expect(contrast(link.ink, link.paper)).toBeGreaterThan(4.5);

  for (const { label, value } of colors) {
    const { ink, paper } = await inkAndPaper(window, words(one, `Text ${label}`));
    expect(contrast(ink, paper), label).toBeGreaterThan(4.5);
    // A gray has no hue.
    if (label !== 'Gray') expect(hueDifference(ink, colorOf(value)), label).toBeLessThan(25);
  }
  const black = await inkAndPaper(window, words(one, 'Black by hand'));
  expect(look(black.ink).lightness).toBeGreaterThan(0.85);
  for (const { label, value } of highlights) {
    const { ink, paper } = await inkAndPaper(window, words(one, `On ${label}`));
    expect(contrast(ink, paper), label).toBeGreaterThan(4.5);
    expect(look(paper).lightness, label).toBeLessThan(0.4);
    expect(difference(paper, page), label).toBeGreaterThan(8);
    if (label !== 'Gray') expect(hueDifference(paper, colorOf(value)), label).toBeLessThan(25);
  }
  // The two are one inside the other, and turned around once.
  const both = await inkAndPaper(window, words(one, 'Red on yellow'));
  expect(contrast(both.ink, both.paper)).toBeGreaterThan(4.5);
  expect(look(both.paper).lightness).toBeLessThan(0.4);
  expect(hueDifference(both.ink, colorOf('#c4180c'))).toBeLessThan(25);
  // The filter does not reach the cursor.
  await expect(words(one, 'Black by hand')).toHaveCSS('caret-color', 'rgb(230, 230, 234)');
});

test('a line through or under a text with a color can be seen', async () => {
  const one = await withText(`<p>Some words that have no color at all</p>
    <p><u>a <span style="color: #c4180c">under</span></u></p>
    <p><s>a <span style="color: #0b57c4">through</span></s></p>`);
  for (const some of ['under', 'through']) {
    const { pixels } = await pixelsOf(window, await words(one, some).screenshot());
    const light = pixels.filter((pixel) => difference(pixel, [0xe0, 0xe0, 0xe0]) <= 4);
    // As long as the word, and not only a few pixels of its letters.
    expect(light.length, some).toBeGreaterThan(40);
  }
});

test('a picture in the own text has its colors, and one in a quote its grays', async () => {
  const bright = ['#ffd21f', '#d02020', '#0b3d91', '#ffffff', '#000000'];
  const own = await withText(
    `<p>Look <img src="${await stripes(...bright)}" alt="Own" width="200" height="40"></p>`,
  );
  expect(await stripesOf(own, 'Own', bright.length)).toEqual(bright.map(colorOf));

  const grays = ['#303030', '#808080', '#d0d0d0'];
  const one = await answerTo(
    'Quote',
    `<style>.red { color: #c4180c }</style><body><p id="black">Black on white</p>
    <table bgcolor="#ffffff"><tr><td>In a white box</td></tr></table>
    <p class="red">Red words</p><p style="background: #0b3d91; color: white">White on blue</p>
    <img src="${await stripes(...grays)}" alt="Grays" width="120" height="40">
    <img src="https://pictures.example/a.png" alt="Not loaded"></body>`,
  );
  await inDark(one);
  await one.keyboard.type('Mine');
  for (const some of ['Black on white', 'In a white box']) {
    const { ink, paper } = await inkAndPaper(window, words(one, some));
    expect(difference(paper, page), some).toBeLessThanOrEqual(4);
    expect(look(ink).lightness, some).toBeGreaterThan(0.85);
  }
  const red = await inkAndPaper(window, words(one, 'Red words'));
  expect(contrast(red.ink, red.paper)).toBeGreaterThan(4.5);
  expect(hueDifference(red.ink, colorOf('#c4180c'))).toBeLessThan(25);
  const blue = await inkAndPaper(window, words(one, 'White on blue'));
  expect(contrast(blue.ink, blue.paper)).toBeGreaterThan(4.5);
  for (const [at, color] of (await stripesOf(one, 'Grays', grays.length)).entries()) {
    expect(difference(color, colorOf(grays[at] ?? '')), grays[at]).toBeLessThanOrEqual(5);
  }
  // Its text and its frame can be seen.
  const missing = await inkAndPaper(window, text(one).getByAltText('Not loaded'));
  expect(look(missing.ink).lightness).toBeGreaterThan(0.85);
});

test('what is sent, and what is copied, is the same as in light mode', async () => {
  const quoted = `<style>p { color: #333333 }</style><body bgcolor="#ffffff"><p>A quote</p>
    <img src="${await stripes('#808080')}" alt="Gray"></body>`;
  const results: { html: string; plain: string | undefined; copied: string }[] = [];
  for (const colorScheme of ['light', 'dark'] as const) {
    const one = await answerTo(`Colors ${colorScheme}`, quoted);
    await one.emulateMedia({ colorScheme });
    await one.keyboard.type('Mine one two');
    await select(one, 'one');
    await one.getByRole('combobox', { name: 'Text Color' }).selectOption('Red');
    await select(one, 'two');
    await one.getByRole('combobox', { name: 'Highlight' }).selectOption('Yellow');
    await text(one).focus();
    await press(app, 'a', command);
    const copied = (await one.evaluate(`(() => {
      const { contentDocument, contentWindow } = document.querySelector('iframe');
      const clipboardData = new DataTransfer();
      const event = { clipboardData, bubbles: true, cancelable: true };
      const root = contentDocument.getElementById('text');
      root.dispatchEvent(new contentWindow.ClipboardEvent('copy', event));
      return clipboardData.getData('text/html');
    })()`)) as string;
    await send(one);
    const message = await received(app, `Re: Colors ${colorScheme}`);
    const withoutIds = (html: string) =>
      html.replace(/(?:cid|blob):[^"]+/g, 'picture').replace(/On [^<]* wrote:/, 'wrote:');
    results.push({
      html: withoutIds(message.html),
      plain: message.text?.replace(/On [^\n]* wrote:/, 'wrote:'),
      copied: withoutIds(copied),
    });
  }
  const [light, dark] = results;
  expect(light?.html).toContain('color: rgb(196, 24, 12)');
  expect(light?.html).toContain('background-color: rgb(255, 242, 122)');
  expect(light?.copied).toContain('A quote');
  expect(dark).toEqual(light);
});

test('typing stays fluent in the dark too, with a long quote and much text in colors', async () => {
  const cell = '<td style="padding: 4px; color: #333">A cell with some words in it</td>';
  const table = `<table>${`<tr>${cell.repeat(4)}</tr>`.repeat(600)}</table>`;
  const one = await answerTo('Long', `<style>td { border: 1px solid #eee }</style>${table}`);
  await inDark(one);
  const line =
    'A line of my own text, <span style="color: #c4180c">in red</span>, which goes on for a while.';
  await paste(app, { html: `<p>${line}</p>`.repeat(600) }, 'Paste with Formatting');
  await expect(text(one)).toContainText('goes on for a while');
  await expect(text(one).locator('.color')).toHaveCount(600);
  await one.waitForTimeout(2_000);
  await one.evaluate(`(() => {
    const { contentWindow } = document.querySelector('iframe');
    const times = [];
    globalThis.times = times;
    contentWindow.addEventListener('keydown', () => {
      const start = performance.now();
      // The next picture is painted right after this.
      requestAnimationFrame(() => setTimeout(() => times.push(performance.now() - start)));
    }, true);
  })()`);
  for (let count = 0; count < 60; count += 1) {
    await one.keyboard.press(count % 20 === 19 ? 'Enter' : 'x');
    await one.waitForTimeout(40);
  }
  const times = ((await one.evaluate('times')) as number[]).sort((a, b) => a - b);
  const middle = times[Math.floor(times.length / 2)] ?? 0;
  console.log(
    `From key to paint in the dark: ${middle.toFixed(0)} ms, at most ${times.at(-1)?.toFixed(0)} ms`,
  );
  expect(times).toHaveLength(60);
  expect(middle).toBeLessThan(50);
  await send(one);
});

test('the editor for signatures and the sample for pasting are dark', async () => {
  const signature = {
    id: 'home',
    name: 'Home',
    html: '<div>Alex at home</div><div><span style="color: #7a35b8">in purple</span></div>',
  };
  const settings = await openSettings(app);
  await askSettings(
    settings,
    (macmail, one) => macmail.changeSignatures({ list: [one], chosen: {} }),
    signature,
  );
  await settings.close();
  await toMainWindow(app);
  const again = await openSettings(app);
  await inDark(again);
  await again.getByRole('tab', { name: 'Signatures' }).click();
  await again.getByRole('button', { name: 'Change…' }).click();
  const plain = await inkAndPaper(window, words(again, 'Alex at home'));
  expect(difference(plain.paper, page)).toBeLessThanOrEqual(4);
  expect(look(plain.ink).lightness).toBeGreaterThan(0.85);
  const purple = await inkAndPaper(window, words(again, 'in purple'));
  expect(contrast(purple.ink, purple.paper)).toBeGreaterThan(4.5);
  expect(hueDifference(purple.ink, colorOf('#7a35b8'))).toBeLessThan(25);
  await again.keyboard.press('Escape');

  await again.getByRole('tab', { name: 'Pasting' }).click();
  for (const name of ['Text color', 'Highlight']) await again.getByRole('switch', { name }).check();
  const sample = again.getByRole('textbox', { name: 'How pasted text looks' });
  for (const [some, isLit] of [
    ['A thermos of tea', false],
    ['the map', false],
    ['Bring a coat.', false],
    ['It gets cold.', true],
  ] as const) {
    const { ink, paper } = await inkAndPaper(window, sample.getByText(some, { exact: true }));
    expect(contrast(ink, paper), some).toBeGreaterThan(4.5);
    expect(look(paper).lightness, some).toBeLessThan(0.4);
    expect(difference(paper, page) > 4, some).toBe(isLit);
  }
});
