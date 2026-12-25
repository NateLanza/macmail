/** `mailto:` links, from outside the app and from a message. */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { defaultPasting } from '../../src/shared/pasting.ts';
import { askSettings, chooseMenuItem, deliver, openSettings, root, row, upToDate } from './app.ts';
import { close, field, launchDemo, other, ready, received, send, text } from './writing.ts';

const electron: string = createRequire(import.meta.url)('electron');

let userData: string;
let app: ElectronApplication;
let window: Page;

test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-links-'));
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

const link =
  'mailto:kim@example.com,robin@example.org?cc=sam@example.com&subject=The%20lake%20%26%20us&body=Hi%2C%0D%0A%0D%0Asee%20you%20%3Cb%3Ethere%3C%2Fb%3E%0D%0A1%2B1';

const writers = () => app.windows().filter((one) => one.url().includes('/writing.html'));
const chips = (page: Page, kind: 'To' | 'Cc' | 'Bcc') =>
  page.getByRole('group', { name: `${kind}:` }).locator('.recipient-name');

/** What the system does on a Mac with a link that somebody clicked. */
const openUrl = (link: string) =>
  app.evaluate(({ app }, link) => void app.emit('open-url', { preventDefault() {} }, link), link);

/** Waits for one more window for writing than there were. */
async function writerFor(open: () => Promise<unknown>): Promise<Page> {
  const before = writers();
  await open();
  await expect.poll(() => writers().length).toBe(before.length + 1);
  return ready(writers().find((one) => !before.includes(one)) as Page);
}

const linesOf = (page: Page) =>
  text(page).evaluate((root) => [...root.children].map((one) => one.textContent));

async function expectFilledIn(page: Page): Promise<void> {
  await expect(chips(page, 'To')).toHaveText(['kim@example.com', 'robin@example.org']);
  await expect(chips(page, 'Cc')).toHaveText(['sam@example.com']);
  await expect(field(page, 'Subject')).toHaveValue('The lake & us');
  expect((await linesOf(page)).slice(0, 4)).toEqual(['Hi,', '', 'see you <b>there</b>', '1+1']);
  await expect(text(page).locator('b')).toHaveCount(0);
}

/** The app with these arguments behind its own, as the system starts it for a link. */
const argumentsWith = (...more: string[]) => [
  ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : []),
  `--user-data-dir=${userData}`,
  root,
  ...more,
];

test('a link opens a window with its fields, with the app closed, open, and without its main window', async () => {
  const settings = { showsDemo: true, undoSending: 0, pasting: defaultPasting };
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({ version: 1, settings, accounts: [] }),
  );
  app = await _electron.launch({
    args: argumentsWith(link),
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  const isMain = (one: Page) => one.url().endsWith('/index.html');
  await expect.poll(() => app.windows().some(isMain)).toBe(true);
  const main = app.windows().find(isMain) as Page;
  await expect.poll(() => writers().length).toBe(1);
  const first = await ready(writers()[0] as Page);
  await expectFilledIn(first);
  await upToDate(main);
  // Nobody has changed it, so closing it leaves nothing behind.
  await close(app, first);
  await expect.poll(() => main.evaluate(() => macmail.drafts())).toEqual([]);

  await expectFilledIn(await writerFor(() => openUrl(link)));

  // The second copy hands its link over and ends.
  const second = await writerFor(async () => {
    const copy = spawn(electron, argumentsWith(link), {
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    await new Promise((resolve) => copy.once('exit', resolve));
  });
  await expectFilledIn(second);

  await main.close();
  const third = await writerFor(() => openUrl(link));
  await expectFilledIn(third);
  expect(app.windows().some(isMain)).toBe(false);
});

test('nothing of a hostile link gets further than the fields', async () => {
  ({ app, window } = await launchDemo(userData));
  const open = (link: string) => writerFor(() => openUrl(link));
  const attack = await open(
    'mailto:kim@example.com?attach=/etc/passwd&attachment=file:///etc/passwd&from=eve@example.com' +
      '&subject=One%0D%0ABcc%3A%20eve@example.com&body=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E%3Cscript%3E1%3C/script%3E',
  );
  await expect(field(attack, 'Subject')).toHaveValue('One Bcc: eve@example.com');
  await expect(attack.getByRole('group', { name: 'Bcc:' })).toHaveCount(0);
  await expect(attack.getByRole('region', { name: 'Attachments' })).toHaveCount(0);
  await expect(text(attack).locator('img, script')).toHaveCount(0);
  await expect(text(attack)).toHaveText('<img src=x onerror=alert(1)><script>1</script>');

  const many = Array.from({ length: 1_000 }, (_, at) => `p${at}@example.com`).join(',');
  const crowd = await open(`mailto:${many}`);
  await expect(chips(crowd, 'To')).toHaveCount(100);
  await expect(crowd.getByRole('alert')).toContainText('more than 100 recipients');

  const broken = await open('mailto:no%20address?subject=100%&body=%E0%A4%A%zz%00');
  await expect(field(broken, 'Subject')).toHaveValue('100%');
  await expect(text(broken)).toHaveText('%E0%A4%A%zz');
  await expect(chips(broken, 'To')).toHaveText(['no address']);
  await broken.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(broken.getByRole('alert')).toContainText('“no address” is not a mail address.');

  await openUrl('https://example.com/');
  await openUrl('file:///etc/passwd');
  await window.waitForTimeout(300);
  expect(writers()).toHaveLength(3);
  const { messages } = await window.evaluate(() => macmail.outbox());
  expect(messages).toEqual([]);
});

test('a message begun by a link is sent when the user sends it, with a signature', async () => {
  ({ app, window } = await launchDemo(userData, { newMessagesFrom: 'demo-gmail' }));
  const settings = await openSettings(app);
  const html = '<div>Alex</div>';
  const chosen = { 'alex@gmail-like.test': { new: 'a' } };
  const signatures = { list: [{ id: 'a', name: 'A', html }], chosen };
  await askSettings(settings, (macmail, all) => macmail.changeSignatures(all), signatures);
  await settings.close();
  const page = await writerFor(() => openUrl(`mailto:${other}?subject=By%20link&body=Words`));
  expect(await linesOf(page)).toEqual(['Words', '', 'Alex']);
  await send(page);
  const message = await received(app, 'By link');
  expect(message.text?.replaceAll('\r\n', '\n').trimEnd()).toBe('Words\n\n-- \nAlex');
});

test('a mail link in a message opens a window of the app', async () => {
  ({ app, window } = await launchDemo(userData));
  await app.evaluate(({ shell }) => {
    Object.assign(globalThis, { opened: [] });
    shell.openExternal = async (address) => {
      (globalThis as unknown as { opened: string[] }).opened.push(address);
    };
  });
  const html = `<a id="mail" href="${link.replaceAll('&', '&amp;')}">Write</a>`;
  const lines = [`From: Sam <${other}>`, 'Subject: Link', 'Content-Type: text/html', '', html];
  await deliver(app, 'demo-gmail', lines.join('\r\n'));
  await row(window, 'Link').click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.focus());
  const page = await writerFor(() => window.frameLocator('iframe').locator('#mail').click());
  await expectFilledIn(page);
  expect(await app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual(
    [],
  );
});

test('the settings say whether the app opens mail links, and ask the system for it', async () => {
  ({ app, window } = await launchDemo(userData));
  await app.evaluate(({ app }) => {
    let schemes: string[] = [];
    app.isDefaultProtocolClient = (scheme) => schemes.includes(scheme);
    app.setAsDefaultProtocolClient = (scheme) => {
      schemes = [scheme];
      return true;
    };
  });
  const settings = await openSettings(app);
  await settings.getByRole('tab', { name: 'Composing' }).click();
  await expect(settings.getByText('Another app opens the mail links')).toBeVisible();
  await settings.getByRole('button', { name: 'Use MacMail for Mail Links' }).click();
  await expect(settings.getByText('MacMail opens the mail links')).toBeVisible();
});

test('new messages come from the chosen account where none is shown', async () => {
  ({ app, window } = await launchDemo(userData));
  const settings = await openSettings(app);
  await settings.getByRole('tab', { name: 'Composing' }).click();
  await settings.getByLabel('New messages come from').selectOption('Zoho demo');
  await settings.getByLabel('Check spelling while typing').click();
  await expect
    .poll(async () => (await askSettings(settings, (one) => one.settings(), null)).settings)
    .toMatchObject({ newMessagesFrom: 'demo-zoho', checksSpelling: false });
  await app.close();
  // The settings are still there at the next start.
  app = await _electron.launch({
    args: argumentsWith(),
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  window = await app.firstWindow();
  await upToDate(window);
  // On Linux the app ends with its last window.
  await openSettings(app);
  await window.close();
  const page = await writerFor(() => chooseMenuItem(app, 'New Message'));
  await expect(
    page.getByRole('combobox', { name: 'From:' }).locator('option:checked'),
  ).toContainText(other);
  await expect(text(page)).toHaveAttribute('spellcheck', 'false');
});

test('pictures of a message begun by a link', async () => {
  ({ app, window } = await launchDemo(userData));
  const page = await writerFor(() => openUrl(`${link}&bcc=someone`));
  const directory = join(root, 'out', 'stage3');
  mkdirSync(directory, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: join(directory, `mail-link-${colorScheme}.png`) });
  }
});
