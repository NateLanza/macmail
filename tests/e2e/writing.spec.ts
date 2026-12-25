import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import type { WritingCommandName } from '../../src/shared/writing.ts';
import { chooseMenuItem, command, cursorTo, deliver, idOf, press } from './app.ts';
import { pastedSamples } from './pasted.ts';
import {
  address,
  around,
  launchDemo,
  newMessage,
  other,
  paste,
  received,
  select,
  send,
  text,
  toFront,
  toMainWindow,
  writer,
} from './writing.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-writing-'));
  ({ app, window } = await launchDemo(userData));
});
test.afterAll(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

/** Three lines, with the words in the middle selected. */
async function threeLines(subject: string): Promise<Page> {
  const page = await newMessage(app, window);
  await address(page, subject);
  await text(page).click();
  await page.keyboard.type('before\none two three\nafter');
  await select(page, 'two');
  return page;
}

async function sent(page: Page, subject: string): Promise<string> {
  await send(page);
  return (await received(app, subject)).html;
}

async function sentWhole(page: Page, subject: string) {
  await send(page);
  return received(app, subject);
}

/** A picture of one dot. */
const dot =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function openSettings(): Promise<Page> {
  const opened = app.waitForEvent('window');
  await chooseMenuItem(app, 'Settings…');
  const settings = await opened;
  await settings.getByRole('tab', { name: 'Pasting' }).click();
  return settings;
}

/** Puts a message with this HTML into the inbox, and says its id. */
async function arrive(subject: string, html: string): Promise<number> {
  const lines = [
    'From: Robin Example <robin@example.com>',
    `Reply-To: ${other}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html).toString('base64').replace(/.{76}/g, '$&\r\n'),
    '',
  ];
  await deliver(app, 'demo-gmail', lines.join('\r\n'));
  return idOf(window, 'demo-gmail', subject);
}

const inLine = (html: string) => around(`<div>before</div>${html}<div>after</div>`);
const word = (html: string) => inLine(`<div>one ${html} three</div>`);

interface Formatting {
  name: WritingCommandName;
  /** What the button is called. */
  button: string;
  shortcut?: string;
  html: string;
  /** Which one is chosen in the menu. */
  choice?: string;
  /** What has to be done before. */
  first?: string[];
}

const formattings: Formatting[] = [
  { name: 'bold', button: 'Bold', shortcut: 'b', html: word('<b>two</b>') },
  { name: 'italic', button: 'Italic', shortcut: 'i', html: word('<i>two</i>') },
  { name: 'underline', button: 'Underline', shortcut: 'u', html: word('<u>two</u>') },
  {
    name: 'strikethrough',
    button: 'Strikethrough',
    shortcut: 'Shift+X',
    html: word('<s>two</s>'),
  },
  {
    name: 'font',
    button: 'Font',
    choice: 'Georgia',
    html: word('<span style="font-family: Georgia, serif;">two</span>'),
  },
  {
    name: 'size',
    button: 'Size',
    choice: '18',
    html: word('<span style="font-size: 18px;">two</span>'),
  },
  {
    name: 'color',
    button: 'Text Color',
    choice: 'Red',
    html: word('<span style="color: rgb(196, 24, 12);">two</span>'),
  },
  {
    name: 'highlight',
    button: 'Highlight',
    choice: 'Yellow',
    html: word('<span style="background-color: rgb(255, 242, 122);">two</span>'),
  },
  {
    name: 'align-center',
    button: 'Center',
    shortcut: 'Shift+\\',
    html: inLine('<div style="text-align: center;">one two three</div>'),
  },
  {
    name: 'align-right',
    button: 'Align Right',
    shortcut: 'Shift+]',
    html: inLine('<div style="text-align: right;">one two three</div>'),
  },
  {
    name: 'align-left',
    button: 'Align Left',
    shortcut: 'Shift+[',
    first: ['Center'],
    html: inLine('<div style="text-align: left;">one two three</div>'),
  },
  {
    name: 'bulleted',
    button: 'Bulleted List',
    shortcut: 'Shift+8',
    html: inLine('<ul><li>one two three</li></ul>'),
  },
  {
    name: 'numbered',
    button: 'Numbered List',
    shortcut: 'Shift+7',
    html: inLine('<ol><li>one two three</li></ol>'),
  },
  {
    name: 'indent',
    button: 'Increase Indent',
    shortcut: ']',
    html: inLine('<div style="margin-left: 40px;">one two three</div>'),
  },
  {
    name: 'outdent',
    button: 'Decrease Indent',
    shortcut: '[',
    first: ['Increase Indent', 'Increase Indent'],
    html: inLine('<div style="margin-left: 40px;">one two three</div>'),
  },
  {
    name: 'quote',
    button: 'Quote',
    shortcut: "'",
    html: inLine(
      '<blockquote style="margin: 0px 0px 0px 8px; padding-left: 12px; border-left: 2px solid #c8c8cc;"><div>one two three</div></blockquote>',
    ),
  },
  {
    name: 'clear',
    button: 'Clear Formatting',
    shortcut: '\\',
    first: ['Bold', 'Italic', 'Center'],
    html: word('two'),
  },
  { name: 'undo', button: 'Undo', shortcut: 'z', first: ['Bold'], html: word('two') },
  {
    name: 'redo',
    button: 'Redo',
    shortcut: 'Shift+Z',
    first: ['Bold', 'Undo'],
    html: word('<b>two</b>'),
  },
];

test.describe('formatting', () => {
  for (const { name, button, shortcut, html, choice, first = [] } of formattings) {
    test(`${button} is on the selected words and nowhere else`, async () => {
      const ways = shortcut ? ['button', 'shortcut'] : ['button'];
      for (const way of ways) {
        const subject = `${button} by ${way}`;
        const page = await threeLines(subject);
        for (const before of first) await page.getByRole('button', { name: before }).click();
        if (way === 'shortcut') await page.keyboard.press(`${modifier}+${shortcut}`);
        else if (choice) await page.getByRole('combobox', { name: button }).selectOption(choice);
        else await page.getByRole('button', { name: button, exact: true }).click();
        const pressed = page.getByRole('button', { name: button, exact: true });
        if (choice) {
          await expect(
            page.getByRole('combobox', { name: button }).locator('option:checked'),
          ).toHaveText(choice);
        } else if (!/undo|redo|clear|dent/.test(name)) {
          await expect(pressed).toHaveAttribute('aria-pressed', 'true');
        }
        expect(await sent(page, subject), way).toBe(html);
      }
    });
  }
});

test.describe('pasting', () => {
  for (const { name, html, result } of pastedSamples) {
    test(`${name} is sent as text, lines, links and bulleted lists`, async () => {
      const subject = `Pasted: ${name}`;
      const page = await newMessage(app, window);
      await address(page, subject);
      await text(page).click();
      await paste(app, { html });
      await expect(text(page)).not.toHaveText('');
      expect(await sent(page, subject)).toBe(around(result));
    });
  }

  /** A message with this HTML as its text, and the cursor behind it. */
  async function withText(subject: string, html: string): Promise<Page> {
    const page = await newMessage(app, window);
    await address(page, subject);
    await text(page).click();
    await paste(app, { html }, 'Paste with Formatting');
    await expect(text(page)).not.toHaveText('');
    return page;
  }

  test('in the middle of bold text it is bold, and undo takes only it away', async () => {
    const page = await withText('In bold', '<p><b>one two</b></p>');
    await select(page, 'one', true);
    await paste(app, { html: '<i style="color: red">X<u>Y</u></i><div>Z</div>' });
    await expect(text(page)).toHaveText(/oneXYZ two/);
    await page.keyboard.press(`${modifier}+z`);
    await expect(text(page)).toHaveText('one two');
    await page.keyboard.press(`${modifier}+Shift+Z`);
    expect(await sent(page, 'In bold')).toBe(
      around('<div><b>oneXY</b></div><div><b>Z two</b></div>'),
    );
  });

  test('in a list its lines are items', async () => {
    const page = await withText('In a list', '<ul><li>one</li><li>two</li></ul>');
    await select(page, 'one', true);
    await paste(app, { html: '<p>, more</p><p><b>next</b></p>' });
    expect(await sent(page, 'In a list')).toBe(
      around('<ul><li>one, more</li><li>next</li><li>two</li></ul>'),
    );
  });

  test('it takes the place of what is selected', async () => {
    const page = await withText('Over', '<p>one two three</p>');
    await select(page, 'two');
    await paste(app, { html: '<a href="https://example.com/" style="font-size: 40px">2</a>' });
    await expect(text(page)).toHaveText('one 2 three');
    await page.keyboard.press(`${modifier}+z`);
    await expect(text(page)).toHaveText('one two three');
    await page.keyboard.press(`${modifier}+Shift+Z`);
    expect(await sent(page, 'Over')).toBe(
      // A space at the end of a text would not be seen while it is edited.
      around('<div>one&nbsp;<a href="https://example.com/">2</a> three</div>'),
    );
  });

  test('what comes from this window is cleaned like everything else', async () => {
    const page = await withText('From here', '<div><b>bold</b></div><div>end</div>');
    await select(page, 'bold');
    await page.keyboard.press(`${modifier}+c`);
    await select(page, 'end', true);
    await press(app, 'v', command);
    await expect(text(page)).toHaveText('boldendbold');
    expect(await sent(page, 'From here')).toBe(around('<div><b>bold</b></div><div>endbold</div>'));
  });

  test('the menu has two other ways, and the settings count at once', async () => {
    const html = '<p><b>bold</b> and <a href="https://example.com/">link</a></p>';
    const page = await newMessage(app, window);
    await address(page, 'Ways');
    await text(page).click();
    await paste(app, { html, text: 'bold and link' }, 'Paste with Formatting');
    await page.keyboard.press('Enter');
    await paste(app, { html, text: 'bold and link' }, 'Paste as Plain Text');
    await page.keyboard.press('Enter');
    // The next paste is a usual one again.
    await paste(app, { html, text: 'bold and link' });
    await page.keyboard.press('Enter');
    const settings = await openSettings();
    await settings.getByRole('switch', { name: 'Bold' }).click();
    await toFront(app, page);
    await select(page, 'link', true);
    await page.keyboard.press(cursorTo.end);
    await paste(app, { html });
    await settings.getByRole('switch', { name: 'Bold' }).click();
    await settings.close();
    const link = '<a href="https://example.com/">link</a>';
    expect(await sent(page, 'Ways')).toBe(
      around(
        `<div><b>bold</b> and ${link}</div><div>bold and link</div>` +
          `<div>bold and ${link}</div><div><b>bold</b> and ${link}</div>`,
      ),
    );
  });

  test('Shift-Option-Command-V pastes as plain text', async () => {
    const page = await newMessage(app, window);
    await address(page, 'By key');
    await text(page).click();
    await app.evaluate(({ clipboard, ClipboardItem }) =>
      clipboard.write([new ClipboardItem({ 'text/html': '<b>x</b>', 'text/plain': 'x  y\nz' })]),
    );
    await page.keyboard.press('ControlOrMeta+Alt+Shift+V');
    await expect(text(page)).toContainText('z');
    expect(await sent(page, 'By key')).toBe(around('<div>x&nbsp; y</div><div>z</div>'));
  });

  test('pictures go into the text, and other files are attached', async () => {
    const page = await newMessage(app, window);
    await address(page, 'Pictures');
    await text(page).click();
    await page.keyboard.type('Look: ');
    await app.evaluate(({ clipboard, ClipboardItem, nativeImage }) => {
      const image = nativeImage.createFromBitmap(Buffer.alloc(20 * 10 * 4, 200), {
        width: 20,
        height: 10,
      });
      const blob = new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' });
      return clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    });
    await press(app, 'v', command);
    await expect(text(page).locator('img')).toHaveCount(1);

    // A drop into the text, and one beside it.
    const drop = (selector: string, name: string, type: string) =>
      page.evaluate(
        `(async ([selector, name, type]) => {
          const frame = document.querySelector('iframe');
          const isInText = selector === '#text';
          const page = isInText ? frame.contentWindow : window;
          const canvas = new OffscreenCanvas(1000, 500);
          canvas.getContext('2d').fillRect(0, 0, 10, 10);
          const content = type === 'image/png' ? await canvas.convertToBlob() : 'Some text';
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(new File([content], name, { type }));
          const target = page.document.querySelector(selector);
          const { x, y } = target.getBoundingClientRect();
          target.dispatchEvent(new page.DragEvent('drop', {
            bubbles: true, cancelable: true, dataTransfer, clientX: x + 20, clientY: y + 20,
          }));
        })(${JSON.stringify([selector, name, type])})`,
      );
    await drop('#text', 'wide.png', 'image/png');
    await expect(text(page).locator('img')).toHaveCount(2);
    await drop('#text', 'notes.txt', 'text/plain');
    await drop('main', 'beside.png', 'image/png');
    const files = page.getByRole('region', { name: 'Attachments' }).getByRole('listitem');
    await expect(files).toHaveText([/^notes\.txt/, /^beside\.png/]);

    await send(page);
    const message = await received(app, 'Pictures');
    const pictures = [...message.html.matchAll(/<img src="cid:([^"]+)"[^>]*>/g)];
    expect(pictures.map(([tag]) => tag.replace(/.*alt/, 'alt')).sort()).toEqual([
      'alt="image.png" width="20" height="10">',
      'alt="wide.png" width="640" height="320">',
    ]);
    const inside = message.attachments.filter(({ disposition }) => disposition === 'inline');
    expect(inside.map(({ contentId }) => contentId).sort()).toEqual(
      pictures.map(([, id]) => `<${id}>`).sort(),
    );
    expect(message.html).not.toContain('blob:');
  });

  test('a picture that is deleted from the text is not sent', async () => {
    const page = await withText('No picture', `<p>a<img src="${dot}">b</p>`);
    await expect(text(page).locator('img')).toHaveCount(1);
    await select(page, 'b');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Backspace');
    await expect(text(page).locator('img')).toHaveCount(0);
    await send(page);
    expect((await received(app, 'No picture')).attachments).toEqual([]);
  });
});

test.describe('the text', () => {
  test('Tab moves in a list, and Enter in an empty item ends it', async () => {
    const page = await newMessage(app, window);
    await address(page, 'List');
    await text(page).click();
    await page.keyboard.press(`${modifier}+Shift+8`);
    await page.keyboard.type('one\n');
    await page.keyboard.press('Tab');
    await page.keyboard.type('inside\n');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.type('two\n\nafter');
    const { html, text: plain } = await sentWhole(page, 'List');
    expect(html).toBe(
      around('<ul><li>one<ul><li>inside</li></ul></li><li>two</li></ul><div>after</div>'),
    );
    expect(plain?.trim()).toBe('• one\n  • inside\n• two\nafter');
  });

  test('a link is added, changed and removed, and is never followed', async () => {
    const page = await threeLines('Link');
    await page.keyboard.press(`${modifier}+k`);
    const field = page.getByRole('textbox', { name: 'Address' });
    await field.fill('not an address');
    await field.press('Enter');
    await expect(page.getByRole('dialog')).toContainText('This is not the address');
    await field.fill('example.com/a');
    await field.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const link = text(page).locator('a');
    await expect(link).toHaveAttribute('href', 'https://example.com/a');
    await link.click();
    expect(page.frames()[1]?.url()).toBe('app://macmail/writing-text.html');
    await page.getByRole('button', { name: 'Link' }).click();
    await expect(field).toHaveValue('https://example.com/a');
    await field.fill('kim@example.com');
    await page.getByRole('button', { name: 'Change' }).click();
    await expect(link).toHaveAttribute('href', 'mailto:kim@example.com');
    const { html, text: plain } = await sentWhole(page, 'Link');
    expect(html).toBe(word('<a href="mailto:kim@example.com">two</a>'));
    expect(plain).toContain('one two <kim@example.com> three');

    const another = await threeLines('No link');
    await another.keyboard.press(`${modifier}+k`);
    await another.keyboard.type('example.com');
    await another.keyboard.press('Enter');
    await expect(text(another).locator('a')).toHaveCount(1);
    await another.getByRole('button', { name: 'Link' }).click();
    await another.getByRole('button', { name: 'Remove Link' }).click();
    expect(await sent(another, 'No link')).toBe(word('two'));
  });

  test('the Format menu is there while a writing window is in front, and works', async () => {
    const menu = (label: string) =>
      app.evaluate(
        ({ Menu }, label) =>
          Menu.getApplicationMenu()?.items.find((one) => one.label === label)?.visible,
        label,
      );
    await toMainWindow(app);
    await expect.poll(() => menu('Format')).toBe(false);
    const page = await threeLines('By menu');
    await expect.poll(() => menu('Format')).toBe(true);
    await chooseMenuItem(app, 'Bold');
    await app.evaluate(({ Menu }) => {
      const format = Menu.getApplicationMenu()?.items.find(({ label }) => label === 'Format');
      const color = format?.submenu?.items.find(({ label }) => label === 'Text Color');
      color?.submenu?.items.find(({ label }) => label === 'Red')?.click();
    });
    expect(await sent(page, 'By menu')).toBe(
      word('<b><span style="color: rgb(196, 24, 12);">two</span></b>'),
    );
  });

  test('typing stays fluent in a long message with a long quote', async () => {
    const cells = '<td style="padding: 4px; color: #333">A cell with some words in it</td>'.repeat(
      4,
    );
    const html = `<style>td { border: 1px solid #eee }</style><table>${`<tr>${cells}</tr>`.repeat(600)}</table>`;
    expect(html.length).toBeGreaterThan(170_000);
    const id = await arrive('Long', html);
    const page = await writer(app, () =>
      window.evaluate((id) => macmail.answerMessage('reply', id), id),
    );
    await paste(app, {
      html: '<p>A line of my own text, which goes on for a while.</p>'.repeat(600),
    });
    await expect(text(page)).toContainText('goes on for a while');
    await page.waitForTimeout(2_000);
    await page.evaluate(`(() => {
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
      await page.keyboard.press(count % 20 === 19 ? 'Enter' : 'x');
      // It is saved in between too.
      await page.waitForTimeout(40);
    }
    const times = ((await page.evaluate('times')) as number[]).sort((a, b) => a - b);
    const middle = times[Math.floor(times.length / 2)] ?? 0;
    const most = times.at(-1) ?? 0;
    console.log(
      `From key to paint with ${html.length} letters of quote: ${middle.toFixed(0)} ms, at most ${most.toFixed(0)} ms`,
    );
    expect(times).toHaveLength(60);
    expect(middle).toBeLessThan(50);
    await send(page);
  });
});
