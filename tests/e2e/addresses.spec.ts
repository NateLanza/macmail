/** Several addresses of one account: in the settings, in From, and on the way to the server. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { addOwnAccount, chooseMenuItem, openSettings, root } from './app.ts';
import { OwnServer } from './mailServer.ts';
import { address, field, launchDemo, send, text, writer } from './writing.ts';

const password = 'some words 1234';
const extra = 'info@studio.example';

let userData: string;
let app: ElectronApplication;
let window: Page;
let server: OwnServer;
let account: string;

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-addresses-'));
  server = new OwnServer();
  await server.start(password);
  ({ app, window } = await launchDemo(userData));
  account = await addOwnAccount(app, window, server.account, password);
});
test.afterEach(async () => {
  await app.close();
  await server.stop();
  rmSync(userData, { recursive: true, force: true });
});

const isUpToDate = () =>
  expect
    .poll(
      () => window.evaluate(async () => (await macmail.accounts()).map((one) => one.status.state)),
      { timeout: 20_000 },
    )
    .toEqual(['up-to-date']);

async function editAccount(): Promise<Page> {
  const settings = await openSettings(app);
  await settings.getByRole('tab', { name: 'Accounts' }).click();
  await settings
    .getByRole('listitem', { name: 'Work' })
    .getByRole('button', { name: /^Change/ })
    .click();
  return settings;
}

const saveForm = async (settings: Page) => {
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Add Address' })).toHaveCount(0);
  await settings.close();
  await isUpToDate();
};

async function addAddress(): Promise<void> {
  const settings = await editAccount();
  await settings.getByRole('button', { name: 'Add Address' }).click();
  await expect(settings.getByLabel('Other address 1')).toBeFocused();
  await settings.keyboard.type(extra);
  await settings.getByLabel('Your name with address 1').fill('Studio Desk');
  await saveForm(settings);
}

const newMessage = () =>
  writer(app, () => window.evaluate((id) => macmail.newMessage(id), account));
const from = (page: Page) => page.getByRole('combobox', { name: 'From:' });
const chosen = (page: Page) => from(page).locator('option:checked');
const taken = (subject: string) =>
  server.smtp.taken.filter(({ source }) => String(source).includes(`Subject: ${subject}\r\n`));
const answer = (kind: 'reply' | 'reply-all', id: number) =>
  writer(app, () =>
    window.evaluate(([kind, id]) => macmail.answerMessage(kind, id), [kind, id] as const),
  );

const picture = async (page: Page, name: string) => {
  const directory = join(root, 'out', 'stage3');
  mkdirSync(directory, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: join(directory, `${name}-${colorScheme}.png`) });
  }
};

test('another address is in From, in the message and in the envelope, and gets the answers', async () => {
  const settings = await editAccount();
  await settings.getByRole('button', { name: 'Add Address' }).click();
  const box = settings.getByLabel('Other address 1');
  for (const wrong of ['info', 'a@far.example, b@far.example', 'a@far.example>', server.address]) {
    await box.fill(wrong);
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(settings.getByRole('alert').filter({ hasText: /./ })).toContainText(
      wrong === server.address ? 'is there twice' : 'is not a single mail address',
    );
  }
  await box.fill(extra);
  await settings.getByLabel('Your name with address 1').fill('Studio Desk');
  await picture(settings, 'other-addresses');
  await saveForm(settings);

  const page = await newMessage();
  await expect(chosen(page)).toContainText(server.address);
  const label = await from(page).locator('option', { hasText: extra }).textContent();
  await from(page).selectOption({ label: label ?? '' });
  await address(page, 'From the desk');
  await text(page).click();
  await page.keyboard.type('Hello');
  await send(page);
  await expect.poll(() => taken('From the desk').length).toBe(1);
  const [mail] = taken('From the desk');
  expect(mail?.from).toBe(extra);
  expect(String(mail?.source)).toMatch(/^From: "?Studio Desk"? <info@studio\.example>\r$/m);
  expect(String(mail?.source)).not.toContain(server.address);

  // An answer comes from the address that was written to, and does not go to it.
  const lines = [
    ...[`From: Sam <sam@far.example>`, `To: ${extra}, ${server.address}, Kim <kim@far.example>`],
    ...['Subject: For the desk', 'Message-ID: <desk@far.example>', '', 'Hello.'],
  ];
  server.deliver(lines.join('\r\n'));
  let id = 0;
  await expect
    .poll(async () => {
      const { messages } = await window.evaluate(
        (account) => macmail.page(account, 'INBOX', 0, 1_000),
        account,
      );
      id = messages.find((one) => one.subject === 'For the desk')?.id ?? 0;
      return id;
    })
    .toBeGreaterThan(0);
  const reply = await answer('reply-all', id);
  await expect(chosen(reply)).toContainText(extra);
  await expect(reply.locator('.recipient-name')).toHaveText(['Sam', 'Kim']);
});

test('a server that refuses the address is quoted in the Outbox', async () => {
  await addAddress();
  server.smtp.failNext({ at: 'sender', does: '553 5.7.1 Sender address rejected' });
  const page = await newMessage();
  const label = await from(page).locator('option', { hasText: extra }).textContent();
  await from(page).selectOption({ label: label ?? '' });
  await address(page, 'Not from there');
  await send(page);
  await expect(
    window.getByRole('treeitem', { name: 'Outbox, 1, needs your attention' }),
  ).toBeVisible();
  await chooseMenuItem(app, 'Go to Outbox');
  await window.getByRole('option').filter({ hasText: 'Not from there' }).click();
  await expect(window.getByRole('main', { name: 'Message' })).toContainText(
    'Sender address rejected',
  );
  expect(taken('Not from there')).toEqual([]);
});

test('a draft whose address was removed goes on with that of the account, and says so', async () => {
  await addAddress();
  const page = await newMessage();
  const label = await from(page).locator('option', { hasText: extra }).textContent();
  await from(page).selectOption({ label: label ?? '' });
  await field(page, 'Subject').fill('Left behind');
  const settings = await editAccount();
  await settings.getByRole('button', { name: `Remove ${extra}` }).click();
  await saveForm(settings);
  await expect(page.getByRole('alert').filter({ hasText: /./ })).toHaveText(
    // The addresses stand between signs that nobody sees.
    /^The address .?info@studio\.example.? was removed\. This message is from .?jo\.example@example\.com.? now\.$/,
  );
  // The account has one address again, so there is nothing to choose.
  await expect(from(page)).toHaveCount(0);
  await field(page, 'To').fill('sam@far.example');
  await send(page);
  await expect.poll(() => taken('Left behind').length).toBe(1);
  expect(taken('Left behind')[0]?.from).toBe(server.address);
});
