import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { writingCallNames } from '../../src/shared/bridge.ts';
import type { DraftSummary } from '../../src/shared/drafts.ts';
import type { Settings } from '../../src/shared/settings.ts';
import {
  askSettings,
  asOtherProgram,
  chooseMenuItem,
  cursorTo,
  deliver,
  idOf,
  killEngine,
  openFolder,
  openSettings,
  row,
  setServer,
} from './app.ts';
import {
  address,
  answerWith,
  around,
  ask,
  close,
  field,
  inOutbox,
  kill,
  launchDemo,
  newMessage,
  other,
  paste,
  ready,
  received,
  send,
  stored,
  text,
  toFront,
  toMainWindow,
  writer,
} from './writing.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

const launch = async (settings: Partial<Settings> = {}) => {
  ({ app, window } = await launchDemo(userData, settings));
};

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-drafts-'));
  await launch();
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

/** A picture of one dot. */
const dot =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const drafts = (): Promise<DraftSummary[]> => window.evaluate(() => macmail.drafts());

/** The text of the only draft, as it is on the disk. */
const savedText = async (page: Page) =>
  (await ask(page, (macmail) => macmail.startWriting())).draft.fields.text;

const reply = () =>
  writer(app, () => window.getByRole('button', { name: 'Reply', exact: true }).click());

const windowOf = (part: string) => app.windows().find((one) => one.url().includes(part));

test('after a crash the window is back with all but the last two seconds', async () => {
  let page = await newMessage(app, window);
  await field(page, 'Subject').fill('Crash');
  await field(page, 'Subject').press('Enter');
  // The user never stops typing, and still it is saved.
  const start = Date.now();
  let typed = '';
  const times: [number, string][] = [];
  while (Date.now() - start < 5_000) {
    await page.keyboard.type('word ');
    typed += 'word ';
    times.push([Date.now(), typed]);
  }
  const killedAt = Date.now();
  await kill(app);

  const opened = new Promise<Page>((resolve) => {
    void launchDemo(userData).then(async (started) => {
      ({ app, window } = started);
      await expect.poll(() => windowOf('/writing.html')).toBeDefined();
      resolve(windowOf('/writing.html') as Page);
    });
  });
  page = await ready(await opened);
  await expect(field(page, 'Subject')).toHaveValue('Crash');
  const [, least = ''] = times.findLast(([time]) => time <= killedAt - 2_000) ?? [];
  const found = ((await text(page).textContent()) ?? '').replaceAll('\u00a0', ' ');
  expect(least.length).toBeGreaterThan(20);
  expect(found.length).toBeGreaterThanOrEqual(least.trimEnd().length);
  expect(typed.startsWith(found.trimEnd())).toBe(true);

  // Left alone, it gets its copy on the server.
  await expect
    .poll(async () => (await stored(app, 'Crash', 'demo-gmail', '[Gmail]/Drafts')).length, {
      timeout: 60_000,
      intervals: [2_000],
    })
    .toBe(1);
  const [copy] = await stored(app, 'Crash', 'demo-gmail', '[Gmail]/Drafts');
  expect(copy?.text?.trim()).toBe(found.trim());
});

test('an untouched draft is thrown away on closing, and a changed one is kept', async () => {
  const untouched = await newMessage(app, window);
  expect(await drafts()).toHaveLength(1);
  await close(app, untouched);
  await expect.poll(drafts).toEqual([]);

  const page = await newMessage(app, window);
  await text(page).click();
  await page.keyboard.type('Something');
  // In the middle of the time in which nothing is saved yet.
  await close(app, page);
  await expect.poll(async () => (await drafts()).map(({ isOpen }) => isOpen)).toEqual([false]);
  await openFolder(window, 'demo-gmail', 'Drafts');
  await row(window, '(No Subject)').dblclick();
  const again = await expectWindow();
  await expect(text(again)).toHaveText('Something');
});

test('after a crash an untouched reply is gone, and a changed one is back with its quote', async () => {
  const lines = (subject: string) => [
    `From: Sam <${other}>`,
    `Subject: ${subject}`,
    `Message-ID: <${subject}@studio.example>`,
    'Content-Type: text/html',
    '',
    `<p>What Sam wrote about ${subject}</p>`,
  ];
  for (const subject of ['Lakes', 'Hills']) {
    await deliver(app, 'demo-gmail', lines(subject).join('\r\n'));
  }
  const reply = async (subject: string) => {
    const id = await idOf(window, 'demo-gmail', subject);
    const page = await writer(app, () =>
      window.evaluate((id) => macmail.answerMessage('reply', id), id),
    );
    await expect(text(page)).toContainText(`What Sam wrote about ${subject}`);
    return page;
  };
  const changed = await reply('Lakes');
  await text(changed).press(cursorTo.start);
  await changed.keyboard.type('My answer');
  await expect.poll(() => savedText(changed)).toContain('My answer');
  await reply('Hills');
  expect((await drafts()).map(({ subject }) => subject).sort()).toEqual(['Re: Hills', 'Re: Lakes']);
  await kill(app);

  await launch();
  const back = await expectWindow();
  await expect(field(back, 'Subject')).toHaveValue('Re: Lakes');
  await expect(text(back)).toContainText('My answer');
  await expect(text(back)).toContainText('What Sam wrote about Lakes');
  expect((await drafts()).map(({ subject }) => subject)).toEqual(['Re: Lakes']);
  await openFolder(window, 'demo-gmail', 'Drafts');
  await expect(window.getByRole('region', { name: 'Only on this computer' })).toHaveText(
    /Re: Lakes/,
  );
  await expect(window.getByRole('main')).not.toContainText('Hills');
  // There is no second window that comes later.
  await window.waitForTimeout(500);
  expect(app.windows()).toHaveLength(2);
});

async function expectWindow(): Promise<Page> {
  await expect.poll(() => windowOf('/writing.html')).toBeDefined();
  return ready(windowOf('/writing.html') as Page);
}

test('a draft that no server has yet stands above the folder, and opens like the others', async () => {
  await setServer(app, 'demo-gmail', false);
  const page = await newMessage(app, window);
  await address(page, 'Only here');
  await close(app, page);
  await openFolder(window, 'demo-gmail', 'Drafts');
  const group = window.getByRole('region', { name: 'Only on this computer' });
  await expect(group.getByRole('button')).toHaveText([/Only here/]);
  const again = await writer(app, () => group.getByRole('button').click());
  await expect(field(again, 'Subject')).toHaveValue('Only here');

  // A draft has one window at most.
  await toMainWindow(app);
  await group.getByRole('button').click();
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.webContents.getURL()),
    )
    .toContain('/writing.html');
  expect(app.windows()).toHaveLength(2);
  await close(app, again);
  await setServer(app, 'demo-gmail', true);
  await expect(row(window, 'Only here')).toBeVisible({ timeout: 60_000 });
  await expect(group).toHaveCount(0);

  // From the folder it opens with the keyboard and with a button too.
  await row(window, 'Only here').click();
  await close(app, await writer(app, () => window.keyboard.press('Enter')));
  await toMainWindow(app);
  await writer(app, () =>
    window.getByRole('main').getByRole('button', { name: 'Edit Draft' }).click(),
  );
});

test('a draft that cannot be saved keeps its window, and says so', async () => {
  const page = await newMessage(app, window);
  await text(page).click();
  await answerWith(app, 'saveDraft', 'failure');
  await page.keyboard.type('Precious');
  await expect(page.getByRole('status')).toHaveText(
    'The draft is not saved yet. The disk is full.',
  );
  await close(app, page);
  await expect(page.getByRole('alert')).toContainText(
    'This window was kept open, because its draft is not saved. The disk is full.',
  );
  await expect(text(page)).toHaveText('Precious');
  // And one can go on.
  await text(page).click();
  await page.keyboard.press(cursorTo.lineEnd);
  await page.keyboard.type(' text');
  await answerWith(app, 'saveDraft', 'as-before');
  await expect(page.getByRole('status')).toHaveText('', { timeout: 8_000 });
  const closed = page.waitForEvent('close');
  await close(app, page);
  await closed;
  await openFolder(window, 'demo-gmail', 'Drafts');
  await row(window, '(No Subject)').dblclick();
  await expect(text(await expectWindow())).toHaveText('Precious text');
});

test('closing in the middle of saving loses nothing', async () => {
  const page = await newMessage(app, window);
  await answerWith(app, 'saveDraft', 'late');
  await text(page).click();
  await page.keyboard.type('First');
  // The first part is being saved, and takes its time.
  await page.waitForTimeout(1_400);
  await page.keyboard.type(' second');
  const closed = page.waitForEvent('close');
  await close(app, page);
  await closed;
  await openFolder(window, 'demo-gmail', 'Drafts');
  await row(window, '(No Subject)').dblclick();
  await expect(text(await expectWindow())).toHaveText('First second');
});

test('a draft is deleted only after a question, and goes to Trash', async () => {
  const page = await newMessage(app, window);
  await address(page, 'Not wanted');
  await page.getByRole('button', { name: 'Delete Draft…' }).click();
  const question = page.getByRole('alertdialog', { name: 'Delete this draft?' });
  await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expect(field(page, 'Subject')).toHaveValue('Not wanted');
  await page.getByRole('button', { name: 'Delete Draft…' }).click();
  const closed = page.waitForEvent('close');
  await question.getByRole('button', { name: 'Delete Draft' }).click();
  await closed;
  expect(await drafts()).toEqual([]);
  await expect
    .poll(async () => (await stored(app, 'Not wanted', 'demo-gmail', '[Gmail]/Trash')).length)
    .toBe(1);
});

test('a draft that disappears is kept by its window as a new one', async () => {
  const page = await newMessage(app, window);
  await address(page, 'Kept');
  await text(page).click();
  await page.keyboard.type('Before');
  await expect.poll(() => savedText(page)).toBe('Before');
  const [before] = await drafts();
  inOutbox(userData, 'PRAGMA foreign_keys = ON; DELETE FROM drafts');
  await page.keyboard.type(' and after');
  await expect(page.getByRole('alert')).toContainText(
    'This draft was sent or deleted somewhere else. The text here is kept, as a new draft.',
  );
  await expect.poll(async () => (await drafts()).map(({ subject }) => subject)).toEqual(['Kept']);
  const [after] = await drafts();
  expect(after?.id).not.toBe(before?.id);
  await send(page);
  expect((await received(app, 'Kept')).text?.trim()).toBe('Before and after');
});

test('copies in Bcc are not in the message, and files arrive byte for byte', async () => {
  const content = randomBytes(300_000);
  const path = join(userData, 'plan.bin');
  writeFileSync(path, content);
  const page = await newMessage(app, window);
  await address(page, 'Files', 'kim@example.com');
  await page.getByRole('button', { name: 'Bcc' }).click();
  await expect(field(page, 'Bcc')).toBeFocused();
  await page.keyboard.type(`${other},`);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach…' }).click();
  await (await chooser).setFiles(path);
  const files = page.getByRole('region', { name: 'Attachments' }).getByRole('listitem');
  await expect(files).toHaveText([/plan\.bin300 KB/]);
  // It is with the draft from now on.
  await expect
    .poll(async () => (await ask(page, (macmail) => macmail.startWriting())).draft.files.length)
    .toBe(1);
  unlinkSync(path);
  // The menu can ask for files too, where nobody has touched the page just before.
  await page.waitForTimeout(6_000);
  const another = page.waitForEvent('filechooser');
  await chooseMenuItem(app, 'Attach Files…');
  await (await another).setFiles([]);
  await send(page);
  const message = await received(app, 'Files');
  expect(message.headers.map(({ key }) => key)).not.toContain('bcc');
  expect(message.raw).not.toContain(other);
  const [file] = message.attachments;
  expect(file?.filename).toBe('plan.bin');
  expect(Buffer.from(file?.content as ArrayBuffer).equals(content)).toBe(true);
});

test('a file that is taken out while it is still being saved is not sent', async () => {
  const page = await newMessage(app, window);
  await address(page, 'Taken out');
  await answerWith(app, 'addDraftFile', 'late');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach…' }).click();
  const [mimeType, buffer] = ['application/octet-stream', randomBytes(1_000_000)];
  await (await chooser).setFiles([
    { name: 'private.bin', mimeType, buffer },
    { name: 'plan.bin', mimeType, buffer },
  ]);
  await expect(page.getByRole('button', { name: 'Remove plan.bin' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove private.bin' }).click();
  await send(page);
  const { attachments } = await received(app, 'Taken out');
  expect(attachments.map(({ filename }) => filename)).toEqual(['plan.bin']);
});

test('files that are too much are named before anything is sent', async () => {
  const page = await newMessage(app, window);
  await address(page, 'Too much');
  const attach = async (name: string, size: number) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Attach…' }).click();
    await (await chooser).setFiles({
      name,
      mimeType: 'application/octet-stream',
      buffer: Buffer.alloc(size, 1),
    });
    await expect(page.getByRole('button', { name: `Remove ${name}` })).toBeVisible();
  };
  // Together they are less than 25 MB on the disk, and more in a message.
  await attach('Räume – 1.bin', 9_000_000);
  const warning = page.getByRole('region', { name: 'Attachments' }).getByRole('alert');
  await expect(warning).toHaveCount(0);
  await attach('two.bin', 10_000_000);
  await expect(warning).toContainText('The most that can be sent is 25 MB.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('alert').first()).toContainText('larger than 25 MB');
  await page.getByRole('button', { name: 'Remove two.bin' }).click();
  await expect(warning).toHaveCount(0);
  await send(page);
  const { attachments } = await received(app, 'Too much');
  expect(attachments.map(({ filename }) => filename)).toEqual(['Räume – 1.bin']);
});

test('two quick clicks send once', async () => {
  await answerWith(app, 'sendDraft', 'late');
  const page = await newMessage(app, window);
  await address(page, 'Twice');
  await text(page).click();
  await page.keyboard.type('Once');
  const closed = page.waitForEvent('close');
  await page.getByRole('button', { name: 'Send', exact: true }).dblclick();
  await page.keyboard.press('ControlOrMeta+Shift+D');
  // The window is there until the message is in the outbox.
  await page.waitForTimeout(400);
  expect(page.isClosed()).toBe(false);
  await closed;
  await received(app, 'Twice');
  await window.waitForTimeout(1_000);
  expect(await stored(app, 'Twice')).toHaveLength(1);
  expect(await stored(app, 'Twice', 'demo-gmail', '[Gmail]/Sent Mail')).toHaveLength(1);
});

test('when sending is refused, the window stays with the reason and the text', async () => {
  const page = await newMessage(app, window);
  await address(page, 'Refused', `${other}, not-an-address`);
  await text(page).click();
  await page.keyboard.type('My text');
  const button = page.getByRole('button', { name: 'Send', exact: true });
  await button.click();
  await expect(page.getByRole('alert')).toHaveText('“not-an-address” is not a mail address.');
  await page.getByRole('button', { name: 'Remove not-an-address' }).click();

  // The outbox itself refuses it, after everything before that has worked.
  inOutbox(
    userData,
    `CREATE TRIGGER refuse BEFORE INSERT ON messages
    BEGIN SELECT raise(ABORT, 'No'); END`,
  );
  await button.click();
  await expect(page.getByRole('alert')).toHaveText(
    'The message was not sent. The message could not be saved on this Mac.',
  );
  await expect(text(page)).toHaveText('My text');
  await expect(field(page, 'Subject')).toHaveValue('Refused');
  inOutbox(userData, 'DROP TRIGGER refuse');
  expect(await stored(app, 'Refused')).toEqual([]);

  // What cannot be saved is not sent either, because an older text would go out.
  await page.keyboard.press(cursorTo.lineEnd);
  await answerWith(app, 'saveDraft', 'failure');
  await button.click();
  await expect(page.getByRole('alert')).toHaveText('The message was not sent. The disk is full.');
  await answerWith(app, 'saveDraft', 'as-before');
  await send(page);
  expect((await received(app, 'Refused')).html).toBe(around('<div>My text</div>'));
});

test('what looks forgotten is asked about once', async () => {
  const page = await newMessage(app, window);
  await field(page, 'To').fill(other);
  await text(page).click();
  await page.keyboard.type('See the attached plan.');
  const button = page.getByRole('button', { name: 'Send', exact: true });
  await button.click();
  const noSubject = page.getByRole('alertdialog', { name: 'Send without a subject?' });
  const noFiles = page.getByRole('alertdialog', { name: 'Send without an attachment?' });
  await noSubject.getByRole('button', { name: 'Send' }).click();
  await noFiles.getByRole('button', { name: 'Cancel' }).click();
  await expect(noFiles).toHaveCount(0);
  await button.click();
  // The first question has its answer already.
  await expect(noSubject).toHaveCount(0);
  const closed = page.waitForEvent('close');
  await noFiles.getByRole('button', { name: 'Send' }).click();
  await closed;
  await received(app, '');
});

test('two windows at a time do not mix, and each reaches only its own draft', async () => {
  const one = await newMessage(app, window);
  const two = await newMessage(app, window);
  await address(one, 'One');
  await address(two, 'Two');
  for (const word of ['a', 'b', 'c', 'd']) {
    for (const [page, name] of [
      [one, 'one'],
      [two, 'two'],
    ] as const) {
      await toFront(app, page);
      await text(page).click();
      await page.keyboard.press(cursorTo.end);
      await page.keyboard.type(`${name} ${word} `);
      await page.waitForTimeout(300);
    }
  }
  await expect.poll(async () => (await savedText(one)).trim()).toBe('one a one b one c one d');
  await expect.poll(async () => (await savedText(two)).trim()).toBe('two a two b two c two d');

  // Whatever a page of such a window says, there is no way to name another draft.
  const ids = (await drafts()).map(({ id }) => id);
  const refused = await one.evaluate(async (ids) => {
    type Asking = (...values: unknown[]) => Promise<unknown>;
    const { macmail } = globalThis as unknown as {
      macmail: Record<string, Asking> & { startWriting: Asking };
    };
    const { draft } = (await macmail.startWriting()) as { draft: { fields: object } };
    const codes: unknown[] = [];
    const file = { name: 'a', type: '', content: new Uint8Array(1), contentId: null };
    for (const id of ids) {
      for (const [name, ...values] of [
        ['startWriting', id],
        ['saveDraft', { ...draft.fields, id }],
        ['saveDraft', draft.fields, id],
        ['sendDraft', id],
        ['deleteDraft', id],
        ['addDraftFile', { ...file, id }, crypto.randomUUID()],
        ['addDraftFile', file, crypto.randomUUID(), id],
        ['addDraftFile', file],
        ['addDraftFile', file, 'not a key'],
        ['addDraftFile', file, id],
      ] as const) {
        codes.push(
          await macmail[name]?.(...values).then(
            () => `${name} was answered`,
            ({ code }: { code: string }) => code,
          ),
        );
      }
    }
    return codes;
  }, ids);
  expect(new Set(refused)).toEqual(new Set(['wrong-arguments']));

  await send(one);
  await expect(field(two, 'Subject')).toHaveValue('Two');
  expect((await drafts()).map(({ subject }) => subject)).toEqual(['Two']);
  expect((await received(app, 'One')).text?.trim()).toBe('one a one b one c one d');
  await send(two);
  expect((await received(app, 'Two')).text?.trim()).toBe('two a two b two c two d');
});

test('no other page can make the calls of a writing window', async () => {
  await newMessage(app, window);
  const preload = join(userData, 'preload.cjs');
  writeFileSync(
    preload,
    `const { contextBridge, ipcRenderer } = require('electron');
    contextBridge.exposeInMainWorld('ask', (...values) => ipcRenderer.invoke(...values));`,
  );
  // A window like the app's own, but with a script that can ask for anything, in frames too.
  const load = (page: string) =>
    writerLike(async () => {
      await app.evaluate(
        ({ BrowserWindow }, [preload, page]) => {
          const window = new BrowserWindow({
            show: false,
            webPreferences: { preload, sandbox: true, nodeIntegrationInSubFrames: true },
          });
          void window.loadURL(`app://macmail/${page}`);
        },
        [preload, page] as const,
      );
    });
  const codes = (page: Page) =>
    page.evaluate(async (names) => {
      type Asking = {
        ask(name: string): Promise<{ ok: boolean; failure?: { code: string; message: string } }>;
      };
      const found: unknown[] = [];
      for (const name of names) {
        const { failure } = await (globalThis as unknown as Asking).ask(`call:${name}`);
        found.push([name, failure?.code]);
      }
      return found;
    }, writingCallNames);
  const refused = writingCallNames.map((name) => [name, 'not-allowed']);
  for (const page of ['index.html', 'settings.html', 'writing-text.html']) {
    expect(await codes(await load(page)), page).toEqual(refused);
  }
  // Even the right page has nothing to ask for in a window that was opened for no draft.
  const right = await load('writing.html');
  const { code } = await right.evaluate(async () => {
    type Asking = { ask(name: string): Promise<{ failure: { code: string } }> };
    return (await (globalThis as unknown as Asking).ask('call:sendDraft')).failure;
  });
  expect(code).toBe('not-allowed');
  expect(await window.evaluate(() => 'sendDraft' in macmail)).toBe(false);
});

async function writerLike(open: () => Promise<unknown>): Promise<Page> {
  const opened = app.waitForEvent('window');
  await open();
  const page = await opened;
  await page.waitForLoadState();
  return page;
}

test('the account in From can be changed, and the draft goes with it', async () => {
  const page = await newMessage(app, window);
  await address(page, 'From the other', 'alex@gmail-like.test');
  const from = page.getByRole('combobox', { name: 'From:' });
  await expect(from.locator('option')).toHaveText([
    'Alex Marlow <alex@gmail-like.test>',
    'Alex Marlow <alex@studio.example>',
  ]);
  await from.selectOption({ label: 'Alex Marlow <alex@studio.example>' });
  await send(page);
  await expect.poll(async () => (await stored(app, 'From the other', 'demo-gmail')).length).toBe(1);
  const [message] = await stored(app, 'From the other', 'demo-gmail');
  expect(message?.from).toEqual({ name: 'Alex Marlow', address: 'alex@studio.example' });
});

test('after a recipient is removed, the keyboard stays where the user goes with it', async () => {
  const page = await newMessage(app, window);
  // As on a computer that is so busy that it draws late.
  await page.evaluate(`{
    const draw = requestAnimationFrame;
    window.requestAnimationFrame = (done) => setTimeout(() => draw(done), 500);
  }`);
  await page.keyboard.type('kim@example.com, robin@example.com, sam@example.com,');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Delete');
  const label = page.getByRole('button', { name: 'sam@example.com, edit' });
  await expect(label).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(700);
  await expect(field(page, 'To')).toBeFocused();
});

test('recipients are added, edited and removed with the keyboard alone', async () => {
  const page = await newMessage(app, window);
  const names = () => page.getByRole('group', { name: 'To:' }).locator('.recipient-name');
  await page.keyboard.type('Kim Example <kim@example.com>, robin@example.com, sam@');
  await page.keyboard.press('Enter');
  await expect(names()).toHaveText(['Kim Example', 'robin@example.com', 'sam@']);
  // The one that is no address says so, and is put right.
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('button', { name: 'sam@, not a mail address, edit' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(field(page, 'To')).toHaveValue('sam@');
  await page.keyboard.type('example.com,');
  await expect(names()).toHaveText(['Kim Example', 'robin@example.com', 'sam@example.com']);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Delete');
  await expect(names()).toHaveText(['Kim Example', 'sam@example.com']);
  await expect(names().nth(1)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(field(page, 'To')).toBeFocused();
  await paste(app, { text: '"Doe, Jo" <jo@example.com>\nalex@example.com' });
  await expect(names()).toHaveText([
    ...['Kim Example', 'sam@example.com', 'Doe, Jo', 'alex@example.com'],
  ]);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Cc', exact: true })).toBeFocused();
});

test('a draft with all that a message can have is the same when it is opened again', async () => {
  const quoted = '<style>p { color: red }</style><p>Old <img src="https://a.example/x.png"></p>';
  await deliver(
    app,
    'demo-gmail',
    [
      `From: Sam <${other}>`,
      'Subject: Whole',
      'Message-ID: <whole@studio.example>',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      quoted,
    ].join('\r\n'),
  );
  const id = await idOf(window, 'demo-gmail', 'Whole');
  const page = await writer(app, () =>
    window.evaluate((id) => macmail.answerMessage('reply', id), id),
  );
  const own =
    '<p style="text-align: right"><b>Bold</b> <u style="color: red">red</u></p>' +
    '<ol start="3"><li>three<ul><li>dot</li></ul></li></ol><blockquote>Said</blockquote>' +
    `<table><tr><td>a</td><td>b</td></tr></table><p>x <img alt="dot" src="${dot}"></p>`;
  await paste(app, { html: own }, 'Paste with Formatting');
  await expect(text(page).getByAltText('dot')).toBeVisible();
  await close(app, page);
  const only = async () => {
    const [draft] = await drafts();
    return ready(
      await writer(app, () => window.evaluate((id) => macmail.editDraft(id), draft?.id ?? 0)),
    );
  };
  let again = await only();
  const first = (await ask(again, (macmail) => macmail.startWriting())).draft.fields;
  expect(first.html).toContain('src="https://a.example/x.png"');
  expect(first.inReplyTo).toBe('<whole@studio.example>');
  await expect(text(again).getByText('Old', { exact: true })).toHaveCSS('color', 'rgb(255, 0, 0)');
  // A small change has the window write all of it anew.
  await field(again, 'Subject').fill('Whole again');
  await close(app, again);
  again = await only();
  const second = (await ask(again, (macmail) => macmail.startWriting())).draft.fields;
  expect(second.html).toBe(first.html);
  expect(second.text).toBe(first.text);
  await send(again);
  const message = await received(app, 'Whole again');
  expect(message.html).toBe(second.html);
  expect(message.attachments).toHaveLength(1);
});

test('a draft of another program opens with its text, its quote and its files', async () => {
  const html =
    '<div dir="ltr" onclick="x()">Mine <b>bold</b><script>1</script></div>' +
    '<div class="gmail_quote"><div>On Monday, Kim wrote:<br></div>' +
    '<blockquote class="gmail_quote" style="margin:0 0 0 1ex"><h1 class="a">Hers</h1></blockquote></div>';
  const lines = [
    `To: ${other}`,
    'Subject: From elsewhere',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary=limit',
    '',
    '--limit',
    'Content-Type: text/html; charset=utf-8',
    '',
    html,
    '--limit',
    'Content-Type: text/plain; name=notes.txt',
    'Content-Disposition: attachment; filename=notes.txt',
    '',
    'Some notes',
    '--limit--',
  ];
  await asOtherProgram(app, 'demo-gmail', (client) =>
    client.append('[Gmail]/Drafts', lines.join('\r\n'), ['\\Draft']),
  );
  await openFolder(window, 'demo-gmail', 'Drafts');
  // By itself the app looks into all folders only twice a minute.
  await chooseMenuItem(app, 'Get New Mail');
  const page = await writer(app, () => row(window, 'From elsewhere').dblclick());
  await expect(page.getByRole('region', { name: 'Attachments' })).toContainText('notes.txt');
  await send(page);
  const message = await received(app, 'From elsewhere');
  expect(message.html).toBe(
    around('<div>Mine <b>bold</b></div><div>On Monday, Kim wrote:</div>') +
      '<blockquote type="cite" style="margin: 0px 0px 0px 8px; padding-left: 12px; border-left: 2px solid #c8c8cc;"><h1 class="a">Hers</h1></blockquote>',
  );
  expect(message.attachments).toHaveLength(1);
});

test('quitting saves what is open, and the engine may stop while one writes', async () => {
  const page = await newMessage(app, window);
  await address(page, 'Quit');
  await text(page).click();
  await page.keyboard.type('Before ');
  await killEngine(app);
  await page.keyboard.type('and after');
  await expect
    .poll(() => savedText(page).catch(() => ''), { timeout: 15_000 })
    .toBe('Before and after');
  await page.keyboard.type(' the end');
  const ended = new Promise((resolve) => app.process().once('exit', resolve));
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await ended;
  await launch();
  // It was closed like any other window, so it does not come back by itself.
  expect((await drafts()).map(({ isOpen }) => isOpen)).toEqual([false]);
  const id = (await drafts())[0]?.id ?? 0;
  const again = await writer(app, () => window.evaluate((id) => macmail.editDraft(id), id));
  await expect(text(again)).toHaveText('Before and after the end');
});

test('a reply that nobody has changed yet outlives a stop of the engine', async () => {
  await row(window, 'Quiz night moves to Thursday').click();
  const page = await reply();
  const [before] = await drafts();
  await killEngine(app);
  await expect.poll(async () => (await drafts().catch(() => []))[0]?.id).toBe(before?.id);
  await text(page).click();
  await page.keyboard.type('Late');
  await expect.poll(() => savedText(page).catch(() => '')).toContain('Late');
  await expect(page.getByRole('alert')).toHaveText('');
  // It is still the draft that knows what it answers.
  await send(page);
  const answered = () =>
    asOtherProgram(app, 'demo-gmail', async (client) => {
      await client.mailboxOpen('INBOX');
      const found = await client.search({ answered: true, subject: 'Quiz night' });
      return found ? found.length : 0;
    });
  await expect.poll(answered, { timeout: 30_000 }).toBe(1);
});

test('nothing can be typed until the window has its draft', async () => {
  const opened = app.waitForEvent('window');
  // The engine stands still from the moment in which the window is made.
  const engine = await app.evaluate(({ app }) => {
    const engine = app.getAppMetrics().find(({ name }) => name === 'MacMail engine');
    if (!engine) throw new Error('There is no engine');
    app.once('browser-window-created', () => process.kill(engine.pid, 'SIGSTOP'));
    return engine.pid;
  });
  await window.evaluate(() => macmail.newMessage('demo-gmail'));
  const page = await opened;
  try {
    await expect(page.locator('main')).toHaveAttribute('inert');
  } finally {
    process.kill(engine, 'SIGCONT');
  }
  await ready(page);
  await expect(page.locator('main')).not.toHaveAttribute('inert');
  await expect(field(page, 'To')).toBeFocused();
});

test.describe('a reply that nobody has changed is not left behind', () => {
  const engineId = () =>
    app.evaluate(({ app }) => {
      const engine = app.getAppMetrics().find(({ name }) => name === 'MacMail engine');
      return engine?.pid ?? 0;
    });
  const left = () => drafts().catch(() => undefined);

  test('when the engine stops as its window closes', async () => {
    await row(window, 'Quiz night moves to Thursday').click();
    const page = await reply();
    expect(await drafts()).toHaveLength(1);
    const engine = await engineId();
    process.kill(engine, 'SIGSTOP');
    await close(app, page);
    // Now the window waits for the engine to close the draft.
    await pause(500);
    process.kill(engine, 'SIGKILL');
    await expect.poll(left, { timeout: 15_000 }).toEqual([]);
  });

  test('when its window closes before there is another engine', async () => {
    await row(window, 'Quiz night moves to Thursday').click();
    const page = await reply();
    // After a few stops the app waits before it starts the engine again.
    for (let count = 0; count < 3; count += 1) await killEngine(app);
    process.kill(await engineId(), 'SIGKILL');
    await expect.poll(engineId).toBe(0);
    await close(app, page);
    await expect.poll(left, { timeout: 30_000 }).toEqual([]);
  });

  test('when it was asked for while the accounts change', async () => {
    const settings = await openSettings(app);
    const show = (showsDemo: boolean) =>
      askSettings(settings, (macmail, change) => macmail.changeSettings(change), { showsDemo });
    await row(window, 'Quiz night moves to Thursday').click();
    const page = await writer(app, () => window.evaluate(() => macmail.newMessage('demo-gmail')));
    // This page is slow to save, so the change takes a moment. It is busy before the change begins.
    await page.evaluate(() => {
      setTimeout(() => {
        const end = Date.now() + 2_500;
        while (Date.now() < end) {}
      });
    });
    const isOver = page.evaluate(() => {}).catch(() => {});
    const changed = show(false);
    await pause(500);
    await window.getByRole('button', { name: 'Reply', exact: true }).click();
    await changed;
    await isOver;
    await show(true);
    await expect.poll(left, { timeout: 15_000 }).toEqual([]);
  });
});
