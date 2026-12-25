/** The people who are offered while a recipient is typed. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import {
  addOwnAccount,
  askSettings,
  deliver,
  idOf,
  launchApp,
  openSettings,
  root,
  upToDate,
} from './app.ts';
import { OwnServer } from './mailServer.ts';
import { address, field, launchDemo, newMessage, send, writer } from './writing.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-people-'));
  ({ app, window } = await launchDemo(userData));
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

const people = (page: Page) => page.getByRole('listbox', { name: 'People' });
const offered = (page: Page) => people(page).getByRole('option');
const recipients = (page: Page) => page.locator('.recipient-name');

/** Empties the field and types this. */
async function type(page: Page, words: string, kind: 'To' | 'Cc' = 'To'): Promise<void> {
  await field(page, kind).fill('');
  await field(page, kind).pressSequentially(words);
}

/** Lets mail from somebody arrive in the demo. */
async function mailFrom(from: string, subject: string, ...headers: string[]): Promise<void> {
  const lines = [`From: ${from}`, `Subject: ${subject}`, `Message-ID: <${subject}@some.example>`];
  await deliver(app, 'demo-gmail', [...lines, ...headers, '', 'Hello.'].join('\r\n'));
  await idOf(window, 'demo-gmail', subject);
}

async function writeTo(...addresses: string[]): Promise<void> {
  for (const to of addresses) {
    const page = await newMessage(app, window);
    await address(page, `For ${to}`, to);
    await send(page);
  }
}

const picture = async (page: Page, name: string) => {
  const directory = join(root, 'out', 'stage3');
  mkdirSync(directory, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: join(directory, `${name}-${colorScheme}.png`) });
  }
};

test('three letters offer somebody written to, and keys and the mouse choose', async () => {
  await writeTo('Wendeline Quist <wq@far.example>', 'Uta Brandt <uta@far.example>');
  await mailFrom('Wendel Oram <oram@near.example>', 'wendel-1');
  const page = await newMessage(app, window);
  await type(page, 'Wen');
  // The one who was written to stands first, although the other wrote later.
  await expect(offered(page)).toHaveText([/^Wendeline Quist.*wq@far\.example/, /^Wendel Oram/]);
  await expect(field(page, 'To')).toHaveAttribute('aria-expanded', 'true');
  await picture(page, 'people');

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(offered(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(recipients(page)).toHaveText(['Wendeline Quist']);
  await expect(recipients(page)).toHaveAttribute('title', 'wq@far.example');
  await expect(people(page)).toHaveCount(0);

  // By the beginning of the address, with Tab, and the keyboard stays in the field.
  await type(page, 'oram@');
  await expect(offered(page)).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await expect(recipients(page)).toHaveText(['Wendeline Quist', 'Wendel Oram']);
  await expect(field(page, 'To')).toBeFocused();

  // Who is a recipient already is not offered.
  await type(page, 'Quis');
  await page.waitForTimeout(300);
  await expect(people(page)).toHaveCount(0);

  // Escape closes the list and nothing else.
  await type(page, 'Bra');
  await expect(offered(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(people(page)).toHaveCount(0);
  await expect(field(page, 'To')).toHaveValue('Bra');

  await page.getByRole('button', { name: 'Cc', exact: true }).click();
  await type(page, 'Bra', 'Cc');
  await offered(page).first().click();
  await expect(recipients(page).last()).toHaveAttribute('title', 'uta@far.example');
});

test('Return with nobody marked takes what was typed', async () => {
  await writeTo('wendeline@far.example.test');
  const page = await newMessage(app, window);
  await type(page, 'wendeline@far.example');
  await expect(offered(page)).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(recipients(page)).toHaveText(['wendeline@far.example']);
  await expect(people(page)).toHaveCount(0);
});

test('bulk senders are left out, and a name with markup is text', async () => {
  await mailFrom('Zorra List <zorra@lists.example>', 'zorra-1', 'List-Id: <zorra.lists.example>');
  await mailFrom('Zorra Shop <no-reply@shop.example>', 'zorra-2');
  await mailFrom('"Zorra <img src=x onerror=alert(1)><b>B</b>" <z@far.example>', 'zorra-3');
  const page = await newMessage(app, window);
  await type(page, 'zor');
  await expect(offered(page)).toHaveCount(1);
  await expect(offered(page)).toContainText('Zorra <img src=x onerror=alert(1)><b>B</b>');
  expect(await offered(page).locator('img, b').count()).toBe(0);
});

test('somebody who was removed is not offered again, also after a restart', async () => {
  await writeTo('Wendeline Quist <wq@far.example>', 'wendel@near.example', 'wenzel@near.example');
  let page = await newMessage(app, window);
  await type(page, 'wen');
  await expect(offered(page)).toHaveCount(3);
  await page.getByRole('button', { name: 'Do not suggest wq@far.example' }).click();
  await expect(offered(page)).toHaveCount(2);
  await page.keyboard.press('ArrowDown');
  const marked = people(page).getByRole('option', { selected: true });
  const gone = (await marked.textContent())?.replace('×', '') ?? '';
  await page.keyboard.press('Delete');
  await expect(offered(page)).toHaveCount(1);
  await expect(offered(page)).not.toContainText(gone);
  await expect(field(page, 'To')).toHaveValue('wen');
  await expect(recipients(page)).toHaveCount(0);

  await app.close();
  app = await launchApp(userData);
  window = await app.firstWindow();
  await upToDate(window);
  page = await newMessage(app, window);
  await type(page, 'wen');
  await expect(offered(page)).toHaveCount(1);
  await expect(offered(page)).not.toContainText(gone);
});

test('the demo and own accounts do not share people', async () => {
  await writeTo('wendeline@far.example');
  const server = new OwnServer();
  await server.start('some words 1234');
  try {
    const account = await addOwnAccount(app, window, server.account, 'some words 1234');
    const write = () => writer(app, () => window.evaluate((id) => macmail.newMessage(id), account));
    let page = await write();
    await address(page, 'Hello', 'wendel@near.example');
    await send(page);
    page = await write();
    await type(page, 'wen');
    await expect(offered(page)).toHaveText([/^wendel@near\.example/]);

    const settings = await openSettings(app);
    await askSettings(
      settings,
      (macmail, showsDemo) => macmail.changeSettings({ showsDemo }),
      true,
    );
    await upToDate(window);
    page = await newMessage(app, window);
    await type(page, 'wen');
    await expect(offered(page)).toHaveText([/^wendeline@far\.example/]);
  } finally {
    await server.stop();
  }
});
