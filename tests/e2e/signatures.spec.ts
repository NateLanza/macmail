/** Signatures: written in the settings, and put into the windows for writing. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import type { Signatures } from '../../src/shared/signatures.ts';
import {
  askSettings,
  command,
  cursorTo,
  deliver,
  idOf,
  launchApp,
  openSettings,
  press,
  root,
} from './app.ts';
import {
  address,
  close,
  field,
  kill,
  launchDemo,
  newMessage,
  other,
  own,
  paste,
  ready,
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

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-signatures-'));
  ({ app, window } = await launchDemo(userData));
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

const dot =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const three: Signatures = {
  list: [
    {
      id: 'home',
      name: 'Home',
      html: '<div style="font-family: Helvetica, Arial, sans-serif; font-size: 14px;"><div><b>Alex</b> at home</div><div>See <a href="https://alex.example/">my page</a></div></div>',
    },
    {
      id: 'work',
      name: 'Work',
      html: `<div style="font-family: Helvetica, Arial, sans-serif; font-size: 14px;"><div>Alex Marlow, Studio</div><div><img src="${dot}" alt="logo" width="8" height="8"></div></div>`,
    },
    {
      id: 'short',
      name: 'Short',
      html: '<div style="font-family: Helvetica, Arial, sans-serif; font-size: 14px;"><div>A.</div></div>',
    },
  ],
  chosen: { [own]: { new: 'home', answer: 'short' }, [other]: { new: 'work' } },
};

async function save(signatures: Signatures): Promise<void> {
  const settings = await openSettings(app);
  await askSettings(settings, (macmail, all) => macmail.changeSignatures(all), signatures);
  await settings.close();
  await toMainWindow(app);
}

const signature = (page: Page) => text(page).locator('[data-signature]');
const menu = (page: Page) => page.getByRole('combobox', { name: 'Signature:' });
const from = (page: Page) => page.getByRole('combobox', { name: 'From:' });
const chooseFrom = async (page: Page, wanted: string) => {
  const label = await from(page).locator('option', { hasText: wanted }).textContent();
  await from(page).selectOption({ label: label ?? '' });
};
const lines = (page: Page) =>
  text(page).evaluate((root) => [...root.children].map((one) => one.textContent));

async function answer(kind: 'reply' | 'forward', subject: string, html: string): Promise<Page> {
  const raw = [
    `From: Sam <${other}>`,
    `Subject: ${subject}`,
    `Message-ID: <${subject.replaceAll(' ', '-')}@studio.example>`,
    'Content-Type: text/html',
    '',
    html,
  ];
  await deliver(app, 'demo-gmail', raw.join('\r\n'));
  const id = await idOf(window, 'demo-gmail', subject);
  return writer(app, () =>
    window.evaluate(([kind, id]) => macmail.answerMessage(kind, id), [kind, id] as const),
  );
}

const windowForWriting = async () => {
  const found = () => app.windows().find((one) => one.url().includes('/writing.html'));
  await expect.poll(found).toBeDefined();
  return ready(found() as Page);
};

test('a signature is written in the settings, and new messages have it', async () => {
  const settings = await openSettings(app);
  await settings.getByRole('tab', { name: 'Signatures' }).click();
  await settings.getByRole('button', { name: 'Add Signature…' }).click();
  await expect(settings.getByLabel('Name')).toBeFocused();
  await settings.keyboard.type('First');
  const box = text(settings);
  await box.click();
  await settings.keyboard.type('Alex Marlow');
  await settings.keyboard.press('Enter');
  await settings.keyboard.type('Studio');
  await select(settings, 'Studio');
  await settings.getByRole('button', { name: 'Bold' }).click();
  await expect(settings.getByRole('button', { name: 'Bold' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await settings.getByRole('button', { name: 'Link' }).click();
  await settings.getByRole('textbox', { name: 'Address' }).fill('alex.example');
  await settings.keyboard.press('Enter');
  await expect(box.locator('a')).toHaveAttribute('href', 'https://alex.example/');
  // The menu item reaches the text here too.
  await select(settings, 'Marlow', true);
  await settings.keyboard.type(' x');
  await expect(box).toContainText('Marlow x');
  await press(app, 'z', command);
  await expect(box).not.toContainText('Marlow x');
  const chooser = settings.waitForEvent('filechooser');
  await settings.getByRole('button', { name: 'Insert Picture' }).click();
  const buffer = Buffer.from(dot.split(',')[1] ?? '', 'base64');
  await (await chooser).setFiles({ name: 'dot.png', mimeType: 'image/png', buffer });
  await expect(box.getByAltText('dot.png')).toBeVisible();
  await settings.getByRole('button', { name: 'Save' }).click();
  await settings
    .getByRole('combobox', { name: `Signature for new messages from ${own}` })
    .selectOption('First');

  const saved = () => JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).signatures;
  await expect.poll(() => saved()?.chosen).toEqual({ [own]: { new: saved().list[0].id } });
  await toMainWindow(app);
  const page = await newMessage(app, window);
  await expect(signature(page)).toContainText('Alex Marlow');
  await expect(signature(page).locator('b')).toHaveText('Studio');
  expect(await lines(page)).toHaveLength(3);
  await address(page, 'Signed');
  await text(page).press(cursorTo.start);
  await page.keyboard.type('Hello');
  await send(page);
  const message = await received(app, 'Signed');
  expect(message.html).toContain('<div class="macmail-signature">');
  expect(message.html).not.toContain('data-signature');
  expect(message.html.match(/Alex Marlow/g)).toHaveLength(1);
  expect(message.html).toMatch(/<img src="cid:[^"]+" alt="dot.png"/);
  expect(message.attachments).toHaveLength(1);
  expect(message.text?.replaceAll('\r\n', '\n')).toMatch(/^Hello\n\n-- \nAlex Marlow/);
});

test('what is wrong with a signature is said, and removing one asks first', async () => {
  await save(three);
  const settings = await openSettings(app);
  await settings.getByRole('tab', { name: 'Signatures' }).click();
  await settings.getByRole('button', { name: 'Add Signature…' }).click();
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(settings.getByRole('alert').filter({ hasText: 'needs a name' })).toBeVisible();
  await settings.getByLabel('Name').fill('Empty');
  await settings.keyboard.press('Enter');
  await expect(settings.getByRole('alert').filter({ hasText: 'is empty' })).toBeVisible();
  const chooser = settings.waitForEvent('filechooser');
  await settings.getByRole('button', { name: 'Insert Picture' }).click();
  const large = { name: 'large.png', mimeType: 'image/png', buffer: Buffer.alloc(200_000) };
  await (await chooser).setFiles(large);
  await expect(settings.getByRole('alert').filter({ hasText: 'too large' })).toBeVisible();
  await settings.getByRole('button', { name: 'Cancel' }).click();

  const short = settings.getByRole('listitem', { name: 'Short' });
  await short.getByRole('button', { name: 'Remove…' }).click();
  await settings.getByRole('button', { name: 'Remove Signature' }).click();
  await expect(settings.getByRole('listitem')).toHaveCount(2);
  const saved = await askSettings(settings, (macmail) => macmail.signatures(), null);
  expect(saved.chosen).toEqual({ [own]: { new: 'home' }, [other]: { new: 'work' } });
});

test('it changes with From, but not when the user has changed it or taken it out', async () => {
  await save(three);
  const page = await newMessage(app, window);
  await expect(signature(page)).toHaveText('Alex at homeSee my page');
  await expect(menu(page).locator('option:checked')).toHaveText('Home');
  await chooseFrom(page, other);
  await expect(signature(page)).toHaveText('Alex Marlow, Studio');
  await expect(signature(page).getByAltText('logo')).toBeVisible();
  await expect(signature(page)).toHaveCount(1);
  await chooseFrom(page, own);
  await expect(signature(page)).toHaveText('Alex at homeSee my page');

  // One word of the user's own in it, and it stays.
  await select(page, 'at home', true);
  await page.keyboard.type(' today');
  await expect(menu(page).locator('option:checked')).toHaveText('Edited');
  await chooseFrom(page, other);
  await expect(signature(page)).toHaveText('Alex at home todaySee my page');
  await expect(text(page)).not.toContainText('Studio');
  // In the menu the user asks for another one, and what they wrote is kept as text.
  await menu(page).selectOption('Short');
  await expect(signature(page)).toHaveText('A.');
  await expect(text(page)).toContainText('Alex at home today');
  await press(app, 'z', command);
  await menu(page).selectOption('');
  await expect(text(page).getByText('A.', { exact: true })).toHaveCount(0);
  await chooseFrom(page, own);
  await expect(signature(page)).toHaveCount(0);
});

test('an answer has its own above the quote, and it is there once after everything', async () => {
  await save({ ...three, chosen: { ...three.chosen, [other]: { new: 'work', answer: 'work' } } });
  const page = await answer('reply', 'Lakes', '<p>What Sam wrote</p>');
  const inOrder = async (page: Page, wanted: string, words = 'Hi') => {
    await expect(signature(page)).toHaveText(wanted);
    const [first, second, third, fourth, intro, quote] = await lines(page);
    expect([first, second, third, fourth]).toEqual([words, '', wanted, '']);
    expect(intro).toMatch(/ wrote:$/);
    expect(quote).toContain('What Sam wrote');
  };
  await inOrder(page, 'A.', '');
  await text(page).press(cursorTo.start);
  await page.keyboard.type('Hi');
  await close(app, page);

  // From the draft, the app knows it again.
  const again = async (open: () => Promise<unknown>) => {
    await toMainWindow(app);
    return writer(app, open);
  };
  const id = (await window.evaluate(() => macmail.drafts()))[0]?.id ?? 0;
  const second = await again(() => window.evaluate((id) => macmail.editDraft(id), id));
  await inOrder(second, 'A.');
  await expect(menu(second).locator('option:checked')).toHaveText('Short');
  await chooseFrom(second, other);
  await inOrder(second, 'Alex Marlow, Studio');
  await expect
    .poll(() => window.evaluate(async () => (await macmail.drafts())[0]?.account))
    .toBe('demo-zoho');
  await second.waitForTimeout(1_500);
  await kill(app);

  app = await launchApp(userData);
  window = await app.firstWindow();
  const third = await windowForWriting();
  await inOrder(third, 'Alex Marlow, Studio');
  await expect(signature(third).getByAltText('logo')).toBeVisible();
  await expect(menu(third).locator('option:checked')).toHaveText('Work');
  await chooseFrom(third, own);
  await inOrder(third, 'A.');
});

test('a forwarded message has it above the headers', async () => {
  await save(three);
  const page = await answer('forward', 'Hills', '<p>What Sam wrote</p>');
  const all = await lines(page);
  expect(all.slice(0, 5)).toEqual(['', '', 'A.', '', 'Begin forwarded message:']);
  await menu(page).selectOption('Home');
  expect((await lines(page)).slice(0, 5)).toEqual([
    ...['', '', 'Alex at homeSee my page', '', 'Begin forwarded message:'],
  ]);
  await menu(page).selectOption('');
  await menu(page).selectOption('Short');
  expect((await lines(page)).slice(0, 5)).toEqual(all.slice(0, 5));
});

test('a reply quotes a signature of ours once, and asks nothing because of its words', async () => {
  const attached = {
    id: 'home',
    name: 'Home',
    html: '<div style="font-family: Helvetica, Arial, sans-serif; font-size: 14px;"><div>Attachments by request</div></div>',
  };
  await save({ list: [attached], chosen: { [own]: { new: 'home', answer: 'home' } } });
  const ours = '<div class="macmail-signature"><div>Attachments by request</div></div>';
  const page = await answer(
    'reply',
    'Rivers',
    `<p>Newest</p><blockquote><p>Mine</p>${ours}<blockquote><p>Older</p><div class="x_macmail-signature">Attachments  by request</div></blockquote></blockquote>`,
  );
  await expect(text(page).locator('[data-quote]')).toContainText('Older');
  await expect(text(page).getByText('Attachments by request')).toHaveCount(2);
  await address(page, 'Rivers again');
  await send(page);
  const { text: plain } = await received(app, 'Rivers again');
  expect(plain).toMatch(/^-- $/m);
});

test('a message with nothing but a signature is a draft that nobody has changed', async () => {
  await save(three);
  await chooseFrom(await newMessage(app, window), own);
  const page = await windowForWriting();
  await close(app, page);
  await expect.poll(() => window.evaluate(() => macmail.drafts())).toEqual([]);

  // A file is a change, and what the message began with is saved together with it.
  await toMainWindow(app);
  const withFile = await newMessage(app, window);
  const chooser = withFile.waitForEvent('filechooser');
  await withFile.getByRole('button', { name: 'Attach…' }).click();
  const notes = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes') };
  await (await chooser).setFiles(notes);
  await expect(withFile.getByRole('region', { name: 'Attachments' })).toBeVisible();
  await close(app, withFile);
  await expect
    .poll(async () => (await window.evaluate(() => macmail.drafts())).map(({ isOpen }) => isOpen))
    .toEqual([false]);
  const id = (await window.evaluate(() => macmail.drafts()))[0]?.id ?? 0;
  await toMainWindow(app);
  const again = await writer(app, () => window.evaluate((id) => macmail.editDraft(id), id));
  await expect(signature(again)).toHaveText('Alex at homeSee my page');
});

test('the rules for pasting do not touch it, and a new one counts in open windows', async () => {
  await save(three);
  const page = await newMessage(app, window);
  await expect(signature(page).locator('b')).toHaveText('Alex');
  await text(page).press(cursorTo.start);
  await paste(app, { html: '<b>pasted</b>' });
  await expect(text(page)).toContainText('pasted');
  await expect(text(page).locator('b')).toHaveText(['Alex']);
  await expect(menu(page).locator('option:checked')).toHaveText('Home');

  const settings = await openSettings(app);
  const more = {
    ...three,
    list: [...three.list, { id: 'new', name: 'Newest', html: '<div>Newest words</div>' }],
  };
  await askSettings(settings, (macmail, all) => macmail.changeSignatures(all), more);
  await askSettings(settings, (macmail) => macmail.changeSettings({ checksSpelling: false }), null);
  await expect(text(page)).toHaveAttribute('spellcheck', 'false');
  await expect(field(page, 'Subject')).toHaveAttribute('spellcheck', 'false');
  await menu(page).selectOption('Newest');
  await expect(signature(page)).toHaveText('Newest words');
});

test('pictures of signatures', async () => {
  const directory = join(root, 'out', 'stage3');
  mkdirSync(directory, { recursive: true });
  const picture = async (page: Page, name: string) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: join(directory, `${name}-${colorScheme}.png`) });
    }
  };
  const settings = await openSettings(app);
  await settings.getByRole('tab', { name: 'Signatures' }).click();
  await expect(settings.getByText('There is none.')).toBeVisible();
  await picture(settings, 'signatures-none');
  await settings.getByRole('tab', { name: 'Composing' }).click();
  await expect(settings.getByText(/opens the mail links/)).toBeVisible();
  await picture(settings, 'composing');
  await settings.close();
  await save(three);
  const again = await openSettings(app);
  await again.getByRole('tab', { name: 'Signatures' }).click();
  await expect(again.getByRole('listitem')).toHaveCount(3);
  await picture(again, 'signatures');
  await again
    .getByRole('listitem', { name: 'Home' })
    .getByRole('button', { name: 'Change…' })
    .click();
  await expect(text(again)).toContainText('at home');
  await picture(again, 'signature-form');
  await again.close();
  await toMainWindow(app);
  const page = await answer('reply', 'Forest', '<p>What Sam wrote</p>');
  await picture(page, 'signature-in-reply');
});
