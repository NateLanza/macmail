import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Frame, type Page, test } from 'playwright/test';
import { rawMail } from '../../src/engine/testing.ts';
import { writeMessage } from '../../src/fakes/mime.ts';
import type { MarksRead } from '../../src/shared/settings.ts';
import {
  askSettings,
  chooseFromMenu,
  chooseMenuItem,
  cursorTo,
  deliver,
  idOf,
  openSettings,
  root,
  row,
  rows,
} from './app.ts';
import { darkLogo, samples } from './darkSamples.ts';
import { bodyColors, colorAttributes, escapedStyle } from './hostile.ts';
import { pdfPages } from './pdf.ts';
import { ask, field, launchDemo, other, received, send, text, writer } from './writing.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

type Scheme = 'light' | 'dark';
const system = (colorScheme: Scheme) => window.emulateMedia({ colorScheme });

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-dark-'));
  ({ app, window } = await launchDemo(userData));
  await window.evaluate("import('app://macmail/testHooks.js')");
  await rows(window).first().waitFor();
  await system('dark');
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

/** The message, or one of a conversation, once it is shown on this ground. */
async function shown(scheme: Scheme = 'dark', at = 0): Promise<Frame> {
  let frame: Frame | null | undefined;
  await expect
    .poll(async () => {
      const element = await window
        .locator('.message')
        .nth(at)
        .locator('.message-frame')
        .elementHandle();
      frame = await element?.contentFrame();
      return frame
        ?.evaluate('getComputedStyle(document.documentElement).colorScheme')
        .catch(() => undefined);
    })
    .toBe(`${scheme} only`);
  if (!frame) throw new Error('No message is shown');
  await frame.waitForLoadState();
  return frame;
}

/** Delivers the messages of one conversation, oldest first, and opens it. */
async function open(subject: string, ...bodies: string[]): Promise<void> {
  const id = (at: number) => `<${subject.replaceAll(' ', '-')}-${at}@example.com>`;
  for (const [at, html] of bodies.entries()) {
    const message = writeMessage({
      ...{ id: id(at), date: Date.now() - (bodies.length - at) * 60_000, subject },
      from: { name: 'Pat Example', address: 'pat@prints.example' },
      to: [{ name: 'Alex Marlow', address: 'alex@gmail-like.test' }],
      references: bodies.slice(0, at).map((_, before) => id(before)),
      ...{ text: 'Words', html },
    });
    await deliver(app, 'demo-gmail', message);
  }
  if (bodies.length > 1) {
    const count = row(window, subject).locator('.thread-count');
    await expect(count).toHaveText(`${bodies.length} messages`);
  }
  await row(window, subject).click();
}

async function show(subject: string, html: string, scheme: Scheme = 'dark'): Promise<Frame> {
  await open(subject, html);
  return shown(scheme);
}

type Color = [red: number, green: number, blue: number];
interface Look {
  id: string;
  text: Color;
  /** What is behind the text. */
  ground: Color;
  line: Color;
}

/** What each element that has text of its own looks like, or each of those with an id. */
const looks = (frame: Frame, selector = '*'): Promise<Look[]> =>
  frame.evaluate(`(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    // The colors as the screen gets them, one over the other.
    const over = (...colors) => {
      context.clearRect(0, 0, 1, 1);
      for (const color of colors) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const hasText = (element) => [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.data.trim(),
    );
    return [...document.querySelectorAll(${JSON.stringify(selector)})]
      .filter((element) => element.id || (document.body.contains(element) && hasText(element)))
      .filter((element) => element.localName !== 'style')
      .map((element) => {
        const grounds = [];
        for (let one = element; one; one = one.parentElement) {
          grounds.unshift(getComputedStyle(one).backgroundColor);
        }
        const { color, borderTopColor } = getComputedStyle(element);
        const text = over(...grounds, color);
        const ground = over(...grounds);
        const line = over(...grounds, borderTopColor);
        const id = element.id || element.textContent.trim().slice(0, 40);
        return { id, text, ground, line };
      });
  })()`);

const look = async (frame: Frame, id: string): Promise<Look> => {
  const [found] = await looks(frame, `#${id}`);
  if (!found) throw new Error(`Nothing is called ${id}`);
  return found;
};

const page: Color = [30, 30, 32];
const distance = (one: Color, other: Color) =>
  Math.max(...one.map((part, at) => Math.abs(part - (other[at] ?? 0))));

/** How well one color can be read on the other, from 1 to 21. */
function contrast({ text, ground }: Pick<Look, 'text' | 'ground'>): number {
  const [more = 0, less = 0] = [text, ground].map(brightness).sort((a, b) => b - a);
  return more / less;
}
function brightness(color: Color): number {
  const [red = 0, green = 0, blue = 0] = color.map((one) => {
    const part = one / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05;
}

/** In percent, as in HSL. */
const lightness = (color: Color) => (Math.max(...color) + Math.min(...color)) / 5.1;

/** In degrees, as in HSL. */
function hue([red, green, blue]: Color): number {
  const most = Math.max(red, green, blue);
  const range = most - Math.min(red, green, blue);
  if (most === red) return (60 * ((green - blue) / range) + 360) % 360;
  return most === green ? 60 * ((blue - red) / range + 2) : 60 * ((red - green) / range + 4);
}

test('a message is turned around: light grounds are dark, dark text is light', async () => {
  const frame = await show(
    'Colors',
    `<p id="none">Without colors</p>
    <p id="white" style="background: white; color: black">On white</p>
    <p id="gray" style="background-color: #f2f2f2; border: 1px solid #ccc">On gray</p>
    <div id="header" style="background: #14213d; color: #fff">On dark blue</div>
    <a id="button" style="background: #1a73e8; border: 9px solid #1a73e8; color: #fff">Press</a>
    <a id="other" style="--own: #1a73e8; background-color: var(--own); border: 9px solid; border-color: var(--own); color: #fff">Press</a>
    <a id="third" style="--own: #1a73e8; background: var(--own); border: 9px solid; border-top-color: var(--own); color: #fff">Press</a>
    <a id="link" href="https://example.com/">A link</a>
    <p id="plain" style="background: transparent; color: inherit; border-color: currentcolor">Clear</p>`,
  );
  const none = await look(frame, 'none');
  expect(none.ground).toEqual(page);
  expect(lightness(none.text)).toBeGreaterThan(85);

  const white = await look(frame, 'white');
  expect(distance(white.ground, page)).toBeLessThanOrEqual(2);
  expect(lightness(white.text)).toBeGreaterThan(85);

  const gray = await look(frame, 'gray');
  expect(lightness(gray.ground)).toBeLessThan(40);
  expect(lightness(gray.ground)).toBeGreaterThan(lightness(page) + 1);
  expect(lightness(gray.line)).toBeLessThan(40);
  expect(lightness(gray.line)).toBeGreaterThan(lightness(gray.ground));

  expect(await look(frame, 'header')).toMatchObject({
    text: [255, 255, 255],
    ground: [20, 33, 61],
  });

  const button = await look(frame, 'button');
  expect(button.text).toEqual([255, 255, 255]);
  expect(Math.abs(hue(button.ground) - hue([0x1a, 0x73, 0xe8]))).toBeLessThan(10);
  // Its border is a part of it.
  expect(button.line).toEqual(button.ground);
  const other = await look(frame, 'other');
  expect(other.line).toEqual(other.ground);
  const third = await look(frame, 'third');
  expect(third.line).toEqual(third.ground);

  expect(contrast(await look(frame, 'link'))).toBeGreaterThan(4.5);
  expect(await look(frame, 'plain')).toMatchObject({
    ground: page,
    text: none.text,
    line: none.text,
  });
});

test('old attributes give the same colors as styles, and lose to every style', async () => {
  const cell = (id: string, attributes: string) =>
    `<table><tr><td id="${id}" ${attributes}>Cell</td></tr></table>`;
  const frame = await show(
    'Attributes',
    `<style>@layer low { #layered { background: #ddeeff } } * { }
      td.styled { background: #ddeeff }</style>
    <body text="#112233" link="green" bgcolor="nonsense">
    ${cell('byStyle', 'style="background: #ffe0b0"')}
    ${cell('hash', 'bgcolor="#ffe0b0"')} ${cell('bare', 'bgcolor=" FFE0B0 "')}
    ${cell('byName', 'bgcolor="LightYellow"')} ${cell('nameStyle', 'style="background: lightyellow"')}
    ${cell('short', 'bgcolor="#fff"')} ${cell('nonsense', 'bgcolor="chucknorris"')}
    ${cell('inherit', 'bgcolor="inherit"')}
    ${cell('styled', 'class="styled" bgcolor="#ffe0b0"')}
    ${cell('layered', 'bgcolor="#ffe0b0"')} ${cell('blue', 'style="background: #ddeeff"')}
    <font id="font" color="#990000">Red</font> <font id="fontBare" color="990000">Red</font>
    <span id="fontStyle" style="color: #990000">Red</span>
    <font id="fontName" color="navy">Navy</font> <span id="navy" style="color: navy">Navy</span>
    <font id="fontNonsense" color="no color">None</font>
    <span id="text" style="color: #112233">Text</span>
    <a id="link" href="https://example.com/">Link</a> <span id="green" style="color: green">x</span>
    <div id="ignored" bgcolor="#1a73e8">Only parts of a table have it</div>
    <hr id="rule" color="#000066"></body>`,
  );
  const all = new Map((await looks(frame)).map((one) => [one.id, one]));
  const ground = (id: string) => all.get(id)?.ground;
  const text = (id: string) => all.get(id)?.text;
  expect(ground('byStyle')).not.toEqual(page);
  for (const id of ['hash', 'bare']) expect(ground(id), id).toEqual(ground('byStyle'));
  expect(ground('byName')).toEqual(ground('nameStyle'));
  expect(distance(ground('short') ?? [0, 0, 0], page)).toBeLessThanOrEqual(2);
  for (const id of ['nonsense', 'inherit', 'font', 'ignored']) {
    expect(ground(id), id).toEqual(page);
  }
  for (const id of ['styled', 'layered']) expect(ground(id), id).toEqual(ground('blue'));
  for (const id of ['font', 'fontBare']) expect(text(id), id).toEqual(text('fontStyle'));
  expect(text('fontStyle')).not.toEqual(text('text'));
  expect(text('fontName')).toEqual(text('navy'));
  for (const id of ['fontNonsense', 'nonsense']) expect(text(id), id).toEqual(text('text'));
  expect(text('link')).toEqual(text('green'));
  expect(lightness(all.get('rule')?.line ?? page)).toBeGreaterThan(60);
});

test('style sheets are turned around too, and what they say about the dark counts for nothing', async () => {
  const frame = await show(
    'Sheets',
    `<html><head><meta name="color-scheme" content="light dark"><style>
      :root { color-scheme: light dark }
      #sheet { background: #fff; color: #000 }
      @media (min-width: 1px) { @supports (color: red) { #media { background: #fff } } }
      #important { background: #fff !important; color: rgb(0 0 0 / 1) !important }
      .outer { & #nested { background: #fff } }
      @media (prefers-color-scheme: dark) { #own { background: #800000; color: #ff0 } }
      #gradient { background: linear-gradient(90deg, #fff, hsl(0 0% 96%) 50%, white 80%) }
      @keyframes glow { from { background-color: #fff } to { background-color: #fff } }
      #moving { animation: glow 1s infinite }
      #picture { background: #fff url("cid:none") no-repeat; list-style: "red" }
      #all { all: initial }
    </style></head><body>
    <p id="sheet">Sheet</p><p id="media">Media</p>
    <p id="important" style="background: red; color: blue">Important</p>
    <div class="outer"><p id="nested">Nested</p></div>
    <p id="own" style="color-scheme: light">Own</p><p id="gradient">Gradient</p>
    <p id="moving">Moving</p><p id="picture">Picture</p><p id="all">All</p></body></html>`,
  );
  for (const { id, ground, text } of await looks(frame, 'p')) {
    expect(distance(ground, page), id).toBeLessThanOrEqual(2);
    expect(lightness(text), id).toBeGreaterThan(85);
  }
  expect(await frame.evaluate("getComputedStyle(document.querySelector('#own')).colorScheme")).toBe(
    'dark only',
  );
  // A gradient is no color, so it is looked at on the screen.
  const box = await frame.locator('#gradient').boundingBox();
  const [first, last] = await pixels(box ?? { x: 0, y: 0, width: 0, height: 0 }, [
    [2, 2],
    [(box?.width ?? 0) - 3, 2],
  ]);
  for (const one of [first, last]) expect(distance(one ?? [0, 0, 0], page)).toBeLessThanOrEqual(2);
});

test('colors with variables in them are turned around too, or leave the page behind the text', async () => {
  const inks = [
    'var(--ink)',
    'var(--missing, #333)',
    'var(--missing, var(--ink, #111))',
    'var(--missing, var(--missing, var(--missing, var(--ink))))',
    'VAR(--ink)',
    'rgb(55 65 81 / var(--one))',
    'rgb(var(--parts))',
    'hsl(0 0% calc(var(--one) * 20%))',
    'color-mix(in srgb, var(--ink) 90%, black)',
    'var(--missing)',
    'env(--missing, #333)',
    'contrast-color(white)',
    'attr(title type(<color>), #333)',
    String.raw`v\61r(--ink)`,
    '#333',
  ];
  const papers = [
    'background-color: var(--paper)',
    'background-color: rgb(255 255 255 / var(--one))',
    'background: var(--paper)',
    'background: red; background: var(--missing, white) !important',
    'background: var(--paper) none',
    'background: no-repeat var(--paper)',
    'background: var(--paper); background-size: cover',
    'background: linear-gradient(var(--paper), rgb(255 255 255 / var(--one)))',
    'background-image: linear-gradient(var(--turn), var(--paper), #fff)',
    'background: var(--picture)',
    'background: env(--missing, white)',
    'background: if(media(print): red; else: white)',
    String.raw`background: v\61r(--paper)`,
    'background: contrast-color(black)',
    'background: --white()',
    'background: --weiß()',
    'background-color: --white()',
  ];
  const rules = inks.map((ink, at) => `#ink${at} { color: ${ink} }`).join('\n');
  const frame = await show(
    'Variables',
    `<style>:root { --ink: #222; --paper: rgb(255 255 255); --one: 1; --parts: 55 65 81;
      --picture: url("cid:none"); --turn: 90deg } @function --white() { result: white }
      @function --weiß() { result: white } ${rules}</style>
    ${inks.map((_, at) => `<p id="ink${at}">Ink ${at}</p>`).join('')}
    ${papers.map((paper, at) => `<p id="paper${at}" style='${paper}; padding: 9px'>Paper</p>`).join('')}`,
  );
  for (const { id, ground, text } of await looks(frame, 'p')) {
    expect(distance(ground, page), id).toBeLessThanOrEqual(2);
    expect(lightness(text), id).toBeGreaterThan(70);
  }
  // A gradient is seen on the screen only.
  for (const at of papers.keys()) {
    const place = frame.locator(`#paper${at}`);
    await place.scrollIntoViewIfNeeded();
    const box = (await place.boundingBox()) ?? { x: 0, y: 0, width: 9, height: 9 };
    const [seen = [0, 0, 0]] = await pixels(box, [[3, 3]]);
    expect(distance(seen as Color, page), papers[at]).toBeLessThanOrEqual(2);
  }
});

test('the colors of the page are there on light too, when they are those of its attributes', async () => {
  await system('light');
  const frame = await show(
    'Body',
    '<body bgcolor="#000080" text="#ffffff" link="#ffff00"><p id="words">Words <a id="link" href="https://example.com/">Link</a></p></body>',
    'light',
  );
  expect(await look(frame, 'words')).toMatchObject({ text: [255, 255, 255], ground: [0, 0, 128] });
  expect((await look(frame, 'link')).text).toEqual([255, 255, 0]);
});

/** The colors of points of a part of the window, as they are on the screen. */
async function pixels(
  clip: { x: number; y: number; width: number; height: number },
  points: [x: number, y: number][],
): Promise<Color[]> {
  const picture = (await window.screenshot({ clip })).toString('base64');
  const [frame] = window.frames().slice(1);
  if (!frame) throw new Error('No message is shown');
  return frame.evaluate(`(async () => {
    const picture = new Image();
    picture.src = 'data:image/png;base64,${picture}';
    await picture.decode();
    const canvas = document.createElement('canvas');
    canvas.width = picture.width;
    canvas.height = picture.height;
    const context = canvas.getContext('2d');
    context.drawImage(picture, 0, 0);
    return ${JSON.stringify(points)}
      .map(([x, y]) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3));
  })()`);
}

test('every text that can be read in light mode can be read in the dark', async () => {
  const steps = [0, 51, 102, 153, 204, 255];
  const all = steps.flatMap((red) =>
    steps.flatMap((green) => steps.map((blue): Color => [red, green, blue])),
  );
  const cells = all.map((color, at) => {
    const css = `rgb(${color.join(' ')})`;
    return `<b id="n${at}" style="background: ${css}; color: ${css}">x</b>`;
  });
  const frame = await show('All colors', cells.join(''));
  const dark = await looks(frame, 'b');
  expect(dark).toHaveLength(all.length);
  let least = 21;
  let count = 0;
  for (const [atText, text] of all.entries()) {
    for (const [atGround, ground] of all.entries()) {
      if (contrast({ text, ground }) < 4.5) continue;
      const now = { text: dark[atText]?.text ?? text, ground: dark[atGround]?.ground ?? ground };
      least = Math.min(least, contrast(now));
      count += 1;
    }
  }
  console.log(`Of ${count} pairs of colors, the least contrast in the dark is ${least.toFixed(2)}`);
  expect(count).toBeGreaterThan(5_000);
  expect(least).toBeGreaterThanOrEqual(4.45);
});

for (const [name, html] of Object.entries(samples)) {
  test(`what can be read in light mode can be read in the dark: ${name}`, async () => {
    const directory = join(root, 'out', 'dark-mail');
    mkdirSync(directory, { recursive: true });
    await open(name, html);
    const seen: Look[][] = [];
    for (const scheme of ['light', 'dark'] as const) {
      await system(scheme);
      seen.push(await looks(await shown(scheme)));
      const path = join(directory, `${name}-${scheme}.png`);
      await window.locator('.message').screenshot({ path });
    }
    const [light = [], dark = []] = seen;
    expect(light.length).toBeGreaterThan(4);
    expect(dark.map(({ id }) => id)).toEqual(light.map(({ id }) => id));
    for (const [at, one] of dark.entries()) {
      const before = contrast(light[at] ?? one);
      if (before >= 4.5) expect(contrast(one), one.id).toBeGreaterThanOrEqual(4.5);
      else expect(contrast(one), one.id).toBeGreaterThanOrEqual(before);
    }
  });
}

test('pictures stay as they are, and a dark drawing gets a light edge', async () => {
  // Four fields in strong colors, without a transparent point.
  const picture =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAH0lEQVR42mP4f4YBjk6I2MARAxUlGKJOwFEDEqCiBAB5RVhR+8Js/QAAAABJRU5ErkJggg==';
  const frame = await show(
    'Pictures',
    `<body style="margin: 0"><img id="picture" src="${picture}" style="display: block; margin: 20px; width: 80px; image-rendering: pixelated">
    <img id="logo" src="${darkLogo}" style="margin: 20px; width: 192px; image-rendering: pixelated">`,
  );
  const colors = async (selector: string, points: [x: number, y: number][]) => {
    const box = await frame.locator(selector).boundingBox();
    if (!box) throw new Error(`No ${selector}`);
    return pixels(box, points);
  };
  // The outermost points too, because a filter could smear them.
  const points: [number, number][] = [
    ...([
      [0, 0],
      [20, 20],
      [79, 0],
      [60, 20],
    ] as [number, number][]),
    ...([
      [0, 79],
      [20, 60],
      [79, 79],
      [60, 60],
    ] as [number, number][]),
  ];
  const fields: Color[] = [
    [255, 204, 0],
    [200, 20, 60],
    [0, 90, 200],
    [128, 128, 128],
  ];
  expect(await colors('#picture', points)).toEqual(fields.flatMap((one) => [one, one]));
  // In the middle of a line of the logo, and just above it.
  const [line = page, edge = page] = await colors('#logo', [
    [120, 30],
    [120, 23],
  ]);
  expect(line).toEqual([20, 24, 40]);
  expect(contrast({ text: edge, ground: line })).toBeGreaterThan(2);
});

test('nothing gets out of an attribute or a style while it is turned around', async () => {
  for (const { name, html } of [bodyColors, colorAttributes, escapedStyle]) {
    const frame = await show(name, html);
    const content = await frame.content();
    expect(content, name).not.toContain('wicked.test');
    expect(content, name).not.toMatch(/<img/i);
    const [body] = await looks(frame, 'body');
    expect(body?.ground ?? page, name).toEqual(page);
    // What is left of it is still turned around.
    const text = await frame.evaluate<string>(
      "getComputedStyle(document.querySelector('p')).color",
    );
    expect(text, name).toMatch(/^oklch\(0\.69/);
  }
});

test('a style with brackets without an end does not stop the window', async () => {
  const frame = await show('Deep', `<style>${'a{'.repeat(50_000)}</style><p>Still here</p>`);
  await expect(frame.locator('p')).toHaveText('Still here');
  expect((await looks(frame, 'p'))[0]?.ground).toEqual(page);
  await chooseMenuItem(app, onLight.label);
  await expect((await shown('light')).locator('p')).toHaveText('Still here');
  const id = await idOf(window, 'demo-gmail', 'Deep');
  const writing = await writer(app, () =>
    window.evaluate((id) => macmail.answerMessage('reply', id), id),
  );
  await expect(text(writing).getByText('Still here')).toBeVisible();
});

test('a picture of many megabytes behind the text is shown', async () => {
  const dot =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  // What comes after its end does not matter to a picture.
  const picture = Buffer.concat([Buffer.from(dot, 'base64'), Buffer.alloc(9_000_000, 'x')]);
  const lines = [
    'From: Pat Example <pat@prints.example>',
    'Subject: Large',
    'MIME-Version: 1.0',
    'Content-Type: multipart/related; boundary=part',
    '',
    '--part',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<style>.hero { background-image: url(cid:hero@example.com) }</style>',
    '<div class="hero"><p style="background: url(cid:hero@example.com)">Before it</p></div>',
    '--part',
    'Content-Type: image/png',
    'Content-ID: <hero@example.com>',
    'Content-Transfer-Encoding: base64',
    '',
    picture.toString('base64').replace(/.{76}/g, '$&\r\n'),
    '--part--',
    '',
  ];
  await deliver(app, 'demo-gmail', lines.join('\r\n'));
  await row(window, 'Large').click();
  for (const scheme of ['dark', 'light'] as const) {
    await system(scheme);
    const frame = await shown(scheme);
    await expect(frame.getByText('Before it')).toBeVisible();
    expect(
      await frame.evaluate(
        "getComputedStyle(document.querySelector('p')).backgroundImage.startsWith('url(\"data:image/png')",
      ),
    ).toBe(true);
  }
  await expect(rows(window).first()).toBeVisible();
});

test('a message that was made to stop the window is read and answered', async () => {
  // While the browser looks for the end of a name, it has to remember each of these escapes.
  const style = `<style>a { b: ${'\\g'.repeat(12_000_000)} } p { display: none }</style>`;
  const fields =
    '<form><input name=childNodes><input name=classList><input name=attributes></form>';
  for (const scheme of ['dark', 'light'] as const) {
    await system(scheme);
    const frame = await show(
      `Trap ${scheme}`,
      `${style}${fields}<p>Words of <b>it</b></p>`,
      scheme,
    );
    await expect(frame.getByText('Words of it')).toBeVisible();
  }
  const id = await idOf(window, 'demo-gmail', 'Trap dark');
  const page = await writer(app, () =>
    window.evaluate((id) => macmail.answerMessage('reply', id), id),
  );
  await expect(text(page).getByText('Words of it')).toBeVisible();
});

test('when the cleaning fails, the words are left', async () => {
  const cleaned = await window.evaluate<string>(
    `testHooks.failMail('<style>p { color: red }</style><form><input name=childNodes></form>' +
      '<img src="cid:any"><p>Only <b>in</b> &lt;i&gt; HTML</p><p style="display: none">Hidden</p>' +
      '<p hidden>Hidden</p><p hidden style="display: block">Seen</p>')`,
  );
  expect(cleaned).toContain('Only in &lt;i&gt; HTML');
  expect(cleaned).toContain('Seen');
  expect(cleaned).not.toMatch(/<b>|<img|<input|red|Hidden/);
});

test('the last of many conversations does not wait for those before it', async () => {
  const count = 8;
  for (let at = 0; at < count; at += 1) {
    const bodies = Array.from({ length: 10 }, (_, part) => `<p>Part ${part + 1} of ${at}</p>`);
    await open(`Quick ${at}`, ...bodies);
    // The next time it is new again.
    await chooseMenuItem(app, 'Mark as Unread').catch(() => {});
    await expect(row(window, `Quick ${at}`)).toHaveAccessibleName(/^Unread /);
  }
  await row(window, `Quick ${count - 1}`).click();
  for (let at = 1; at < count; at += 1) {
    await window.keyboard.press('ArrowDown');
    await window.waitForTimeout(170);
  }
  const started = Date.now();
  await expect(
    window.locator('.message-frame').last().contentFrame().getByText('Part 10 of 0'),
  ).toBeVisible();
  console.log(`The last of ${count} conversations was there after ${Date.now() - started} ms`);
  expect(Date.now() - started).toBeLessThan(1_500);
});

/** A message with colors in all the places that are turned around. */
const colorful = `<style>.box { background: #ffffff; color: #222222 } @media all { p { color: #333 } }</style>
  <div class="box" style="border: 1px solid #cccccc">Box <font color="#990000">red</font></div>
  <table bgcolor="#ffffee"><tr><td>Cell</td></tr></table><p style="color: navy">Navy</p>`;

test('in light mode a message is what the cleaning made of it before', async () => {
  await system('light');
  for (const [name, html] of [...Object.entries(samples), ['colorful', colorful] as const]) {
    const frame = await show(`Light ${name}`, html, 'light');
    const content = await frame.content();
    await window.evaluate(`(async () => {
      const element = document.createElement('iframe');
      element.className = 'message-frame';
      element.src = await macmail.showMessage('html', testHooks.cleanMail(${JSON.stringify(html)}));
      document.querySelector('.message').replaceChildren(element);
    })()`);
    expect(content, name).toBe(await (await shown('light')).content());
    expect(content, name).not.toContain('oklch');
  }
});

test('what is answered, forwarded and kept as a draft has its own colors in the dark too', async () => {
  app.on('window', (page) => void page.emulateMedia({ colorScheme: now }));
  let now: Scheme = 'light';
  await open('Colorful', colorful);
  const id = await idOf(window, 'demo-gmail', 'Colorful');
  const made: string[][] = [];
  for (now of ['light', 'dark'] as const) {
    await system(now);
    await shown(now);
    const parts: string[] = [];
    for (const kind of ['reply', 'forward'] as const) {
      const writing = await writer(app, () =>
        window.evaluate(([kind, id]) => macmail.answerMessage(kind, id), [kind, id] as const),
      );
      expect(await writing.evaluate("matchMedia('(prefers-color-scheme: dark)').matches")).toBe(
        now === 'dark',
      );
      const subject = `${kind} in ${now} mode`;
      await field(writing, 'Subject').fill(subject);
      await field(writing, 'To').fill(other);
      await text(writing).click();
      await writing.keyboard.press(cursorTo.start);
      await writing.keyboard.type('Mine');
      const draft = async () =>
        (await ask(writing, (macmail) => macmail.startWriting())).draft.fields.html;
      await expect.poll(async () => JSON.stringify(await draft())).toContain('Mine');
      parts.push(JSON.stringify(await draft()));
      await send(writing);
      parts.push((await received(app, subject)).html);
    }
    made.push(parts);
  }
  const [light = [], dark] = made;
  expect(light).toHaveLength(4);
  for (const one of light) expect(one).toMatch(/#ffffee|255, 255, 238/i);
  expect(dark).toEqual(light);
});

test('a message is printed in its own colors in the dark too', async () => {
  await open('Paper', colorful);
  const printed: ReturnType<typeof pdfPages>[] = [];
  for (const scheme of ['light', 'dark'] as const) {
    await system(scheme);
    await shown(scheme);
    await chooseMenuItem(app, 'Print…');
    const count = () => app.evaluate(() => globalThis.testPrints.length);
    await expect.poll(count, { timeout: 20_000 }).toBe(printed.length + 1);
    const content = await app.evaluate(() => globalThis.testPrints.at(-1) ?? '');
    printed.push(pdfPages(Buffer.from(content, 'base64')));
  }
  const [light, dark] = printed;
  expect(dark).toEqual(light);
  // Dark red and navy.
  expect(dark?.[0]?.colors).toEqual(expect.arrayContaining(['.6 0 0', '0 0 .502']));
});

const item = (id: string) =>
  app.evaluate(({ Menu }, id) => {
    const found = Menu.getApplicationMenu()?.getMenuItemById(id);
    return { label: found?.label, enabled: found?.enabled };
  }, id);
const onLight = { label: 'Show on Light Background', enabled: true };
const onDark = { label: 'Show on Dark Background', enabled: true };

test('an open message follows the system, and can be shown on light and back', async () => {
  await show('Follows', '<p id="words" style="background: #fff; color: #000">Words</p>');
  await expect.poll(() => item('light-background')).toEqual(onLight);
  await system('light');
  const light = await look(await shown('light'), 'words');
  expect(light).toMatchObject({ text: [0, 0, 0], ground: [255, 255, 255] });
  await expect.poll(() => item('light-background')).toEqual({ ...onLight, enabled: false });
  await system('dark');
  const dark = await look(await shown('dark'), 'words');
  expect(distance(dark.ground, page)).toBeLessThanOrEqual(2);

  await chooseMenuItem(app, onLight.label);
  expect(await look(await shown('light'), 'words')).toEqual(light);
  await expect.poll(() => item('light-background')).toEqual(onDark);
  await chooseMenuItem(app, onDark.label);
  expect(await look(await shown('dark'), 'words')).toEqual(dark);

  // It holds while the message is open, and is for this one alone.
  await chooseMenuItem(app, onLight.label);
  await shown('light');
  await show('Another', '<p>Another</p>', 'dark');
  await row(window, 'Follows').click();
  await shown('dark');
});

test('plain text is on the same ground, and has no other', async () => {
  await deliver(app, 'demo-gmail', rawMail('Plain'));
  await row(window, 'Plain').click();
  await expect(window.frameLocator('.message-frame').getByText('Hello.')).toBeVisible();
  const box = await window.locator('.message').boundingBox();
  expect(await pixels(box ?? { x: 0, y: 0, width: 9, height: 9 }, [[3, 3]])).toEqual([page]);
  await expect.poll(() => item('light-background')).toEqual({ ...onLight, enabled: false });
});

test('in a conversation one message is on light, and each is as high as in light mode', async () => {
  const bodies = [colorful, samples.notification ?? '', samples.receipt ?? ''];
  // All of them are open, because nobody has read them.
  await open('Together', ...bodies);
  const heights = () =>
    window
      .locator('.opened-message .message')
      .evaluateAll((all) => all.map((one) => one.clientHeight));
  for (const at of bodies.keys()) await shown('dark', at);
  await window.waitForTimeout(500);
  const dark = await heights();
  expect(new Set(dark).size).toBe(bodies.length);

  const more = window.getByRole('button', { name: 'Actions for this message' });
  await chooseFromMenu(app, onLight.label);
  await more.nth(1).click();
  await shown('light', 1);
  for (const at of [0, 2]) await shown('dark', at);
  await chooseFromMenu(app, onDark.label);
  await more.nth(1).click();
  await shown('dark', 1);

  await system('light');
  for (const at of bodies.keys()) await shown('light', at);
  await window.waitForTimeout(500);
  expect(await heights()).toEqual(dark);
});

test('other colors do not mark a message as read', async () => {
  const settings = await openSettings(app);
  const marks = (marksRead: MarksRead) =>
    askSettings(settings, (macmail, marksRead) => macmail.changeSettings({ marksRead }), marksRead);
  await marks('by-hand');
  await show('New', '<p>Words</p>');
  await marks('at-once');
  await settings.close();
  await system('light');
  await shown('light');
  await system('dark');
  await shown('dark');
  await chooseMenuItem(app, onLight.label);
  await shown('light');
  await window.waitForTimeout(1_500);
  await expect(row(window, 'New')).toHaveAccessibleName(/^Unread /);
});

test('a very long table is on the screen in the dark nearly as soon as in light mode', async () => {
  const cells = '<td style="padding: 4px; color: #333">A cell with some words in it</td>'.repeat(4);
  const html = `<style>td { border: 1px solid #eee }</style><table>${`<tr>${cells}</tr>`.repeat(600)}</table>`;
  await open('Small', '<p>Small</p>');
  await open('Long', html);
  await shown('dark');
  /** From the click to the picture after the frame has loaded, in milliseconds. */
  const time = async () => {
    await row(window, 'Small').click();
    await expect(window.frameLocator('.message-frame').getByText('Small')).toBeVisible();
    await window.evaluate(`(() => {
      globalThis.shownAfter = new Promise((resolve) => {
        let start = 0;
        addEventListener('mousedown', () => { start = performance.now() }, { once: true, capture: true });
        const loaded = ({ target }) => {
          if (target.className !== 'message-frame') return;
          document.removeEventListener('load', loaded, true);
          requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - start)));
        };
        document.addEventListener('load', loaded, true);
      });
    })()`);
    await row(window, 'Long').click();
    return (await window.evaluate('shownAfter')) as number;
  };
  const times: Record<Scheme, number[]> = { light: [], dark: [] };
  // By turns, so that both have the same share of what else the computer does.
  for (let round = 0; round < 5; round += 1) {
    for (const scheme of ['light', 'dark'] as const) {
      await system(scheme);
      await shown(scheme);
      times[scheme].push(await time());
    }
  }
  const middle = (all: number[]) => all.sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;
  const [light, dark] = [middle(times.light), middle(times.dark)];
  console.log(
    `A table of 2,400 cells: ${light.toFixed(0)} ms in light mode, ${dark.toFixed(0)} ms in the dark`,
  );
  expect(dark).toBeLessThan(1.5 * light + 100);
});

test('many open messages of a conversation all change when the system does', async () => {
  const bodies = Array.from({ length: 25 }, (_, at) => `<p>Part ${at + 1}</p>`);
  await open('Many', ...bodies);
  const folded = window.locator('.folded');
  while ((await folded.count()) > 0) await folded.last().click();
  for (const at of bodies.keys()) await shown('dark', at);
  await system('light');
  for (const at of bodies.keys()) {
    const frame = await shown('light', at);
    await expect(frame.locator('p')).toHaveText(`Part ${at + 1}`);
  }
});
