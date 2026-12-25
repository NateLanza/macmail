import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { writeMessage } from '../../src/fakes/mime.ts';
import { type PictureServer, startPictureFake } from '../../src/fakes/pictures.ts';
import { command, deliver, launchApp, press, root, row, rows } from './app.ts';
import { pdfPages } from './pdf.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;
let pictures: PictureServer;

test.beforeEach(async () => {
  pictures = await startPictureFake();
  userData = mkdtempSync(join(tmpdir(), 'macmail-e2e-'));
  app = await launchApp(userData);
  window = await app.firstWindow();
  await rows(window).first().waitFor();
});
test.afterEach(async () => {
  await app.close();
  await pictures.stop();
  rmSync(userData, { recursive: true, force: true });
});

const plan = { name: 'plan.pdf', type: 'application/pdf', content: Buffer.from('%PDF-') };
/** Delivers messages that belong together, oldest first, and opens them. */
async function show(subject: string, ...bodies: { text: string; html?: string }[]): Promise<void> {
  const id = (at: number) => `<${subject.replaceAll(' ', '-')}-${at}@example.com>`;
  for (const [at, body] of bodies.entries()) {
    const message = writeMessage({
      ...{ id: id(at), date: Date.now() - (bodies.length - at) * 60_000, subject },
      from: { name: 'Pat Example', address: 'pat@prints.example' },
      to: [{ name: 'Alex Marlow', address: 'alex@gmail-like.test' }],
      cc: [{ name: 'Kim Example', address: 'kim@example.com' }],
      references: bodies.slice(0, at).map((_, before) => id(before)),
      attachments: [plan],
      ...body,
    });
    await deliver(app, 'demo-gmail', message);
  }
  const count = row(window, subject).locator('.thread-count');
  if (bodies.length > 1) await expect(count).toHaveText(`${bodies.length} messages`);
  await row(window, subject).click();
  await expect(window.locator('.message-frame')).toHaveCount(bodies.length);
}

/** Prints with the shortcut, and returns the text and the number of pictures of each page. */
async function print(name: string): Promise<ReturnType<typeof pdfPages>> {
  const before = await app.evaluate(() => globalThis.testPrints.length);
  await press(app, 'p', command);
  await expect
    .poll(() => app.evaluate(() => globalThis.testPrints.length), { timeout: 20_000 })
    .toBe(before + 1);
  const content = await app.evaluate(() => globalThis.testPrints.at(-1) ?? '');
  const directory = join(root, 'out', 'stage3');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, `print-${name}.pdf`), Buffer.from(content, 'base64'));
  // The window it was made in is gone.
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(1);
  return pdfPages(Buffer.from(content, 'base64'));
}
const all = (pages: { text: string }[]) => pages.map(({ text }) => text).join('\n');

test('a message of several pages is printed whole, with its head, and no page is empty', async () => {
  const words = Array.from({ length: 300 }, (_, at) => `<p>Paragraph ${at + 1} of it.</p>`);
  await show('The plan', {
    text: '',
    // Such a height would make empty pages.
    html: `<html style="height: 100%"><body style="min-height: 5000vh; background: #222; color: #ddd">
      <style>section, section *, h1, p > b { display: none !important }</style>
      ${words.join('')}<p>The very last words.</p>`,
  });
  const pages = await print('pages');
  expect(pages.length).toBeGreaterThan(4);
  expect(pages[0]?.text).toMatch(/^The plan/);
  // On a Mac the file has no space between two fonts, such as after a label in bold.
  const joined = (text = '') => text.replaceAll(' ', '');
  for (const words of [
    ...['From: Pat Example <pat@prints.example>', 'To: Alex Marlow <alex@gmail-like.test>'],
    ...['Cc: Kim Example <kim@example.com>', 'Date: ', 'Attachments: plan.pdf'],
    'Paragraph 1 of it.',
  ]) {
    expect(joined(pages[0]?.text)).toContain(joined(words));
  }
  expect(pages.at(-1)?.text).toContain('The very last words.');
  for (const { text } of pages) expect(text.trim()).not.toBe('');
  // No line is lost where one page ends and the next begins.
  for (let at = 1; at <= 300; at += 1) expect(all(pages)).toContain(`Paragraph ${at} of it.`);
});

test('a plain text and a wide table fit on the paper', async () => {
  await show('Plain', { text: `First line\n${'word '.repeat(200)}\n\nLast line` });
  expect(all(await print('plain'))).toMatch(/First line.*Last line/s);

  const cells = Array.from({ length: 12 }, (_, at) => `<td width="150">Column ${at + 1}</td>`);
  await show('Table', { text: '', html: `<table width="1800"><tr>${cells.join('')}</tr></table>` });
  const [page, more] = await print('wide');
  expect(more).toBeUndefined();
  expect(page?.text).toContain('Column 1');
  // What stands beside the paper is not in the file.
  expect(page?.text).toContain('Column 12');
});

test('pictures from the internet are printed only where they are loaded', async () => {
  await show('Prints', {
    text: '',
    html: `<p>Posters</p><img src="${pictures.address}/poster.png">`,
  });
  expect(await print('no-pictures')).toMatchObject([{ pictures: 0 }]);
  await window.getByRole('button', { name: 'Load Pictures' }).click();
  await expect(window.frameLocator('.message-frame').locator('img')).toHaveAttribute(
    'src',
    /^data/,
  );
  expect(await print('pictures')).toMatchObject([{ pictures: 1 }]);
});

test('of a conversation the newest open message is printed, or the one with the keyboard', async () => {
  await show('Together', { text: 'The first words' }, { text: 'The second words' });
  const newest = all(await print('newest'));
  expect(newest).toContain('The second words');
  expect(newest).not.toContain('The first words');
  await window.getByRole('button', { name: 'Fold this message' }).first().focus();
  const chosen = all(await print('chosen'));
  expect(chosen).toContain('The first words');
  expect(chosen).not.toContain('The second words');
});

test('without an open message there is nothing to print', async () => {
  const isEnabled = () =>
    app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('print')?.enabled);
  await expect.poll(isEnabled).toBe(false);
  await rows(window).first().click();
  await expect.poll(isEnabled).toBe(true);
});
