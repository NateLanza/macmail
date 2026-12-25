import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Locator, type Page, test } from 'playwright/test';
import { rawMail } from '../../src/engine/testing.ts';
import { writeMessage } from '../../src/fakes/mime.ts';
import { type PictureServer, startPictureFake } from '../../src/fakes/pictures.ts';
import type { Settings } from '../../src/shared/settings.ts';
import {
  accountGroup,
  addOwnAccount,
  chooseMenuItem,
  deliver,
  engine,
  launchApp,
  openSettings,
  row,
  rows,
} from './app.ts';
import { OwnServer } from './mailServer.ts';
import {
  address,
  close,
  other,
  own,
  paste,
  send,
  stored,
  text,
  toMainWindow,
  writer,
} from './writing.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;
let pictures: PictureServer;
let server: OwnServer;

async function launch(): Promise<void> {
  app = await launchApp(userData);
  window = await app.firstWindow();
  await expect(window.getByRole('navigation', { name: 'Mailboxes' })).toBeVisible();
}
test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-e2e-'));
  pictures = await startPictureFake();
  server = new OwnServer();
  await launch();
});
test.afterEach(async () => {
  await app.close();
  await Promise.all([pictures.stop(), server.stop()]);
  rmSync(userData, { recursive: true, force: true });
});

interface Case {
  /** Where the settings window has it. */
  section: string;
  control(settings: Page): Locator;
  /** What is chosen there: one of a list, or nothing for a switch, which is then turned over. */
  choice?: string;
  /** Where one click on the control is not all. */
  set?(settings: Page): Promise<void>;
  /** What is then in the file. */
  saved: unknown;
  /** Without it the usual accounts of the demo are there. */
  prepare?(): Promise<unknown>;
  /** Shows that the app does what the setting says, as it usually is or as it was changed. */
  behaves(isChanged: boolean): Promise<void>;
}

const password = 'A password of its own 1';
let count = 0;
const next = (subject: string) => {
  count += 1;
  return `${subject} ${count}`;
};
const skip = (milliseconds: number) => engine(app, 'testSkip', { milliseconds });
/** Until the first check has ended, what comes in belongs to the time before. */
const settled = () =>
  expect
    .poll(() =>
      window.evaluate(async () => {
        const states = (await macmail.accounts()).map(({ status }) => status.state);
        return states.length > 0 && states.every((state) => state === 'up-to-date');
      }),
    )
    .toBe(true);
const isEnabled = (id: string) =>
  app.evaluate(({ Menu }, id) => Menu.getApplicationMenu()?.getMenuItemById(id)?.enabled, id);
const labelled = (name: string) => (settings: Page) => settings.getByLabel(name, { exact: true });

/** Opens a new message as the menu does, and closes it again without a question. */
async function inNewMessage(work: (page: Page) => Promise<void>): Promise<void> {
  await toMainWindow(app);
  const page = await writer(app, () => chooseMenuItem(app, 'New Message'));
  await work(page);
  await close(app, page);
}

/** Delivers a message of Pat with a picture on the test's server, and opens it. */
async function showPicture(): Promise<void> {
  const subject = next('Picture');
  const message = writeMessage({
    ...{ id: `<${subject.replace(' ', '')}@prints.example>`, date: Date.now(), subject },
    from: { name: 'Pat Example', address: 'pat@prints.example' },
    ...{ to: [], text: '', html: `<img src="${pictures.address}/poster.png">` },
  });
  await deliver(app, 'demo-gmail', message);
  await row(window, subject).click();
}
async function expectPicture(isLoaded: boolean): Promise<void> {
  await showPicture();
  const picture = window.frameLocator('.message-frame').locator('img');
  if (isLoaded) await expect(picture).toHaveAttribute('src', /^data:image/);
  else await expect(window.getByRole('button', { name: 'Load Pictures' })).toBeVisible();
}

/** One for each setting. The type of the list refuses to leave one out. */
const cases: Record<keyof Settings, Case> = {
  showsDemo: {
    ...{ section: 'Accounts', control: labelled('Show the demo accounts'), saved: false },
    behaves: async (isChanged) => {
      await expect(accountGroup(window, 'demo-gmail')).toHaveCount(isChanged ? 0 : 1);
    },
  },
  checkEvery: {
    ...{ section: 'Checking Mail', control: labelled('Check for mail every') },
    ...{ choice: '15', saved: 15 },
    prepare: async () => {
      await server.start(password, { idle: false });
      await addOwnAccount(app, window, server.account, password);
    },
    behaves: async (isChanged) => {
      const subject = next('Checked');
      await settled();
      server.deliver(rawMail(subject));
      await skip(16_000);
      if (!isChanged) {
        // Long enough for a check to have ended.
        await window.waitForTimeout(700);
        await expect(row(window, subject)).toHaveCount(0);
        await skip(15_000);
      }
      await expect(row(window, subject)).toBeVisible();
    },
  },
  undoSending: {
    ...{ section: 'Composing', control: labelled('Time to undo sending'), choice: '0', saved: 0 },
    behaves: async (isChanged) => {
      const subject = next('Sent');
      const isThere = async () => (await stored(app, subject)).length;
      await toMainWindow(app);
      const page = await writer(app, () => chooseMenuItem(app, 'New Message'));
      await address(page, subject);
      await send(page);
      if (!isChanged) {
        await expect.poll(() => isEnabled('undo-send')).toBe(true);
        expect(await isThere()).toBe(0);
        await skip(10_000);
      }
      // Without the change it would take twice as long.
      await expect.poll(isThere, { timeout: 5_000 }).toBe(1);
    },
  },
  allowsDeletingForever: {
    ...{ section: 'Reading', control: labelled('Allow deleting forever'), saved: true },
    prepare: async () => {
      await server.start(password);
      await addOwnAccount(app, window, server.account, password);
    },
    behaves: async (isChanged) => {
      await window.getByRole('treeitem', { name: /^Trash/ }).click();
      await expect.poll(() => isEnabled('empty-trash')).toBe(isChanged);
    },
  },
  // tests/e2e/settings.spec.ts goes through all of its switches with the sample in the window.
  pasting: {
    ...{ section: 'Pasting', control: labelled('Bold') },
    saved: expect.objectContaining({ bold: true }),
    behaves: (isChanged) =>
      inNewMessage(async (page) => {
        await text(page).focus();
        await paste(app, { html: '<b>Pasted</b> words' });
        await expect(text(page)).toContainText('Pasted words');
        await expect(text(page).locator('b')).toHaveCount(isChanged ? 1 : 0);
      }),
  },
  newMessagesFrom: {
    ...{ section: 'Composing', control: labelled('New messages come from') },
    ...{ choice: 'demo-zoho', saved: 'demo-zoho' },
    behaves: (isChanged) =>
      inNewMessage(async (page) => {
        const from = page.getByRole('combobox', { name: 'From:' });
        await expect(from.locator('option:checked')).toContainText(isChanged ? other : own);
      }),
  },
  checksSpelling: {
    ...{ section: 'Composing', control: labelled('Check spelling while typing'), saved: false },
    behaves: (isChanged) =>
      inNewMessage(async (page) => {
        await expect(text(page)).toHaveAttribute('spellcheck', String(!isChanged));
      }),
  },
  loadsPictures: {
    ...{ section: 'Reading', control: labelled('Load pictures from the internet') },
    ...{ choice: 'always', saved: true },
    behaves: expectPicture,
  },
  picturesFrom: {
    section: 'Reading',
    control: (settings) => settings.getByText('pat@prints.example', { exact: true }),
    // It is chosen at a message, and only taken back here.
    set: async () => {
      await showPicture();
      await window.getByRole('button', { name: 'Always for pat@prints.example' }).click();
    },
    saved: ['pat@prints.example'],
    behaves: expectPicture,
  },
  marksRead: {
    ...{ section: 'Reading', control: labelled('Mark a message as read') },
    ...{ choice: 'by-hand', saved: 'by-hand' },
    behaves: async (isChanged) => {
      const subject = next('Unread');
      await deliver(app, 'demo-gmail', rawMail(subject));
      await row(window, subject).click();
      await expect(window.frameLocator('.message-frame').getByText('Hello.')).toBeVisible();
      // It takes a second otherwise.
      if (isChanged) await window.waitForTimeout(2_000);
      await expect(row(window, subject)).toHaveAccessibleName(
        isChanged ? /^Unread/ : /^(?!Unread)/,
      );
    },
  },
  isByConversation: {
    ...{ section: 'Reading', control: labelled('Organize by Conversation'), saved: false },
    behaves: async (isChanged) => {
      await expect(row(window, 'Re: Walk on Saturday?')).toHaveCount(isChanged ? 3 : 1);
    },
  },
  notifiesAbout: {
    ...{ section: 'Notifications', control: labelled('Notify me of new mail'), choice: 'some' },
    set: async (settings) => {
      await settings.getByRole('switch', { name: 'Gmail demo' }).click();
    },
    saved: ['demo-zoho'],
    behaves: async (isChanged) => {
      const [quiet, told] = [next('For Gmail'), next('For Zoho')];
      await settled();
      const notices = () => app.evaluate(() => globalThis.testMailNotices.map(({ body }) => body));
      await deliver(app, 'demo-gmail', rawMail(quiet));
      await expect(row(window, quiet)).toBeVisible();
      await deliver(app, 'demo-zoho', rawMail(told));
      await expect.poll(notices).toContain(told);
      expect((await notices()).includes(quiet)).toBe(!isChanged);
    },
  },
  showsUnreadCount: {
    section: 'Notifications',
    ...{ control: labelled('Show the number of unread messages in the Dock'), saved: false },
    behaves: async (isChanged) => {
      await expect(rows(window).first()).toBeVisible();
      await expect.poll(() => app.evaluate(() => globalThis.testBadge)).toBe(isChanged ? 0 : 14);
    },
  },
};

const savedSettings = () =>
  JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).settings as Settings;

for (const [name, one] of Object.entries(cases) as [keyof Settings, Case][]) {
  test(`${name} changes what it says, and is still set after a restart`, async () => {
    const { section, control, choice, set, saved, prepare, behaves } = one;
    const open = async () => {
      const settings = await openSettings(app);
      await settings.getByRole('tab', { name: section }).click();
      return settings;
    };
    await prepare?.();
    await behaves(false);

    const settings = await open();
    if (choice !== undefined) await control(settings).selectOption(choice);
    else if (!set) await control(settings).click();
    await set?.(settings);
    const isSet = async (page: Page) => {
      if (choice !== undefined) await expect(control(page)).toHaveValue(choice);
      else if (set) await expect(control(page)).toBeVisible();
      else await expect(control(page)).toBeChecked({ checked: saved !== false });
    };
    await isSet(settings);
    await expect.poll(() => savedSettings()[name]).toEqual(saved);
    await settings.close();
    await behaves(true);

    await app.close();
    await launch();
    const again = await open();
    await isSet(again);
    await again.close();
    await behaves(true);
  });
}
