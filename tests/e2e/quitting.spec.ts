/** Quitting, and changing between the demo and own accounts, while the user is writing. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import type { SmtpFault } from '../../src/fakes/smtp.ts';
import { defaultPasting } from '../../src/shared/pasting.ts';
import {
  addOwnAccount,
  askSettings,
  cursorTo,
  engine,
  killEngine,
  launchApp,
  openSettings,
  root,
} from './app.ts';
import { answerDialogs, answerLater, press, quit, said, shutDown } from './dialogs.ts';
import { OwnServer } from './mailServer.ts';
import {
  address,
  answerWith,
  ask,
  close,
  field,
  inOutbox,
  ready,
  send,
  text,
  writer,
} from './writing.ts';

const password = 'an invented password';

let userData: string;
let server: OwnServer;
let app: ElectronApplication;
let window: Page;
let account: string;

async function launch(): Promise<void> {
  app = await launchApp(userData);
  window = await app.firstWindow();
  await answerDialogs(app);
  await answerLater(app);
}

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-quitting-'));
  const settings = { showsDemo: false, undoSending: 0, pasting: defaultPasting };
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({ version: 1, settings, accounts: [] }),
  );
  server = new OwnServer();
  await server.start(password);
  await launch();
  account = await addOwnAccount(app, window, server.account, password);
});
test.afterEach(async () => {
  server.smtp.goOn();
  // The app may be gone already, and otherwise nothing may hold it up.
  await answerDialogs(app).catch(() => {});
  await app.close();
  await server.stop();
  rmSync(userData, { recursive: true, force: true });
});

const drafts = () => window.evaluate(() => macmail.drafts());
const writers = () => app.windows().filter((one) => one.url().includes('/writing.html'));
const ended = () => app.waitForEvent('close');
const taken = (subject: string) =>
  server.smtp.taken.filter(({ source }) => String(source).includes(`Subject: ${subject}\r\n`))
    .length;

/** A window with a message in it, whose last words nobody has saved yet. */
async function write(subject: string, words = `The words of ${subject}`): Promise<Page> {
  const page = await writer(app, () =>
    window.evaluate((account) => macmail.newMessage(account), account),
  );
  await address(page, subject, 'kim@example.com');
  await text(page).click();
  await page.keyboard.type(words);
  return page;
}

/** The same, and waits until all of it is on the drive. */
async function writeAndSave(subject: string): Promise<Page> {
  const page = await write(subject);
  await expect
    .poll(async () => (await ask(page, (macmail) => macmail.startWriting())).draft.fields.text)
    .toBe(`The words of ${subject}`);
  return page;
}

/** Opens a draft that has no window, and gives its text. */
async function textOf(subject: string): Promise<string | null> {
  const draft = (await drafts()).find((one) => one.subject === subject);
  if (!draft) return null;
  const page = await writer(app, () => window.evaluate((id) => macmail.editDraft(id), draft.id));
  return text(page).textContent();
}

/** From now on the drive does not take a draft with this word in it. */
const refuse = (word: string) =>
  inOutbox(
    userData,
    `CREATE TRIGGER refuse BEFORE UPDATE OF content ON drafts WHEN NEW.content LIKE '%${word}%'
    BEGIN SELECT raise(ABORT, 'No'); END`,
  );
const refuseNothing = () => inOutbox(userData, 'DROP TRIGGER refuse');

/** One message that the server does not finish. */
async function beginSending(
  subject = 'Being sent',
  fault: SmtpFault = { at: 'end', does: 'wait', accepts: true },
): Promise<void> {
  server.smtp.failNext(fault);
  const reached = new Promise<void>((resolve) => {
    server.smtp.onPoint = (at) => {
      if (at === fault.at) resolve();
    };
  });
  await send(await write(subject));
  await reached;
  server.smtp.onPoint = undefined;
}

/** And one that has more than a minute until it goes. */
const wait = (subject = 'Waiting') =>
  engine(app, 'testSend', {
    message: {
      ...{ account, from: { name: '', address: server.address }, subject, text: 'Later' },
      ...{ to: [{ name: 'Robin', address: 'robin@example.com' }], cc: [], bcc: [], html: null },
      ...{ files: [], inReplyTo: null, references: [] },
    },
    undoFor: 300_000,
  });

const waitingQuestion = {
  message: '1 message is not sent yet',
  detail: 'Robin: Waiting\n\nIt is sent when MacMail is opened again.',
  buttons: ['Quit', 'Keep MacMail Open'],
};
const unsavedQuestion = {
  message: '“Precious” could not be saved',
  detail: 'If you quit now, the last changes to this draft are lost.',
  buttons: ['Quit Anyway', 'Keep MacMail Open'],
};

test('two windows with changes are saved and closed, and nobody is asked', async () => {
  await write('One');
  await write('Two');
  const closed = ended();
  await quit(app);
  await closed;
  await launch();
  await expect.poll(async () => (await drafts()).length).toBe(2);
  expect((await drafts()).map(({ isOpen }) => isOpen)).toEqual([false, false]);
  expect(writers()).toEqual([]);
  expect(await textOf('One')).toBe('The words of One');
  expect(await textOf('Two')).toBe('The words of Two');
});

test('a window that cannot save is asked about, and Keep MacMail Open changes nothing', async () => {
  const other = await write('Other');
  const page = await writeAndSave('Precious');
  refuse('Precious');
  await page.keyboard.type(', and more');
  await quit(app);
  await expect.poll(() => said(app)).toEqual([unsavedQuestion]);
  // Nothing can be written while the question is open, because it would be lost without a word.
  await expect(other.locator('main')).toHaveAttribute('inert');
  await press(app, 1);
  await expect(page.getByRole('alert')).toContainText(
    'This window was kept open, because its draft is not saved.',
  );
  await expect(text(page)).toHaveText('The words of Precious, and more');
  await expect(other.locator('main')).not.toHaveAttribute('inert');
  expect(writers()).toHaveLength(2);

  // The app sends again, and both windows work.
  await send(other);
  await expect.poll(() => taken('Other')).toBe(1);
  await text(page).click();
  await page.keyboard.press(cursorTo.lineEnd);
  await page.keyboard.type(' of it');

  // It is asked again as long as it is so, and not any more when it is not.
  await quit(app);
  await expect.poll(() => said(app)).toEqual([unsavedQuestion, unsavedQuestion]);
  await press(app, 1);
  await expect(page.locator('main')).not.toHaveAttribute('inert');
  refuseNothing();
  const closed = ended();
  await quit(app);
  await closed;
  await launch();
  expect(await textOf('Precious')).toBe('The words of Precious, and more of it');
});

test('Quit Anyway loses only the last changes, and the window is back at the next start', async () => {
  const page = await writeAndSave('Precious');
  refuse('more');
  await page.keyboard.type(', and more');
  await quit(app);
  await expect.poll(() => said(app)).toEqual([unsavedQuestion]);
  const closed = ended();
  await press(app, 0);
  await closed;
  refuseNothing();
  await launch();
  await expect.poll(() => writers().length).toBe(1);
  const [again] = writers();
  if (!again) throw new Error('The window is gone again');
  await expect(text(await ready(again))).toHaveText('The words of Precious');
});

/** Has the page of this window break down as soon as it is saving, and waits for the next page. */
async function breakWhileSaving(page: Page, begin: () => Promise<void>): Promise<void> {
  await answerWith(app, 'saveDraft', 'never');
  const contents = await app.browserWindow(page);
  await begin();
  await page.waitForTimeout(300);
  const loaded = contents.evaluate(
    ({ webContents }: BrowserWindow) =>
      new Promise<void>((resolve) => {
        webContents.once('did-finish-load', () => resolve());
        webContents.forcefullyCrashRenderer();
      }),
  );
  await loaded;
}

/** What stands in the text of the only window for writing, whose page is not the first one. */
const textNow = () =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find(({ webContents }) => webContents.getURL().includes('/writing.html'))
      ?.webContents.executeJavaScript(
        "document.querySelector('iframe')?.contentDocument?.getElementById('text')?.textContent",
      ),
  );

test.describe('a page that breaks down while it is saving', () => {
  for (const stage of ['at first', 'after the question about what waits'] as const) {
    test(`${stage}: quitting asks about its draft, and goes on with what was saved`, async () => {
      if (stage !== 'at first') await wait();
      const page = await writeAndSave('Precious');
      const asked = stage === 'at first' ? [] : [waitingQuestion];
      if (stage !== 'at first') {
        await quit(app);
        await expect.poll(() => said(app)).toEqual(asked);
      }
      await breakWhileSaving(page, async () => {
        await page.keyboard.type(', and more');
        await (stage === 'at first' ? quit(app) : press(app, 0));
      });
      await expect.poll(() => said(app)).toEqual([...asked, unsavedQuestion]);
      await press(app, 1);
      await expect.poll(textNow).toBe('The words of Precious');
      await answerWith(app, 'saveDraft', 'as-before');

      // Nothing is held any more, and nothing is unsaved.
      const closed = ended();
      await quit(app);
      if (stage !== 'at first') {
        await expect.poll(() => said(app)).toHaveLength(3);
        await press(app, 0);
      }
      await closed;
      await launch();
      expect(await textOf('Precious')).toBe('The words of Precious');
    });
  }

  test('its window stays, and can be closed after that', async () => {
    const page = await writeAndSave('Precious');
    await breakWhileSaving(page, async () => {
      await page.keyboard.type(', and more');
      await close(app, page);
    });
    await expect.poll(textNow).toBe('The words of Precious');
    expect((await drafts()).map(({ isOpen }) => isOpen)).toEqual([true]);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find(({ webContents }) => webContents.getURL().includes('/writing.html'))
        ?.close(),
    );
    await expect.poll(async () => (await drafts()).map(({ isOpen }) => isOpen)).toEqual([false]);
    await expect.poll(textNow).toBeUndefined();
  });
});

test('one being sent, one waiting and one still open: all three are there in the end', async () => {
  await beginSending();
  await wait();
  await write('Still open');
  await quit(app);
  await expect(window.getByRole('status').filter({ hasText: 'Finishing sending…' })).toBeVisible();
  expect(await said(app)).toEqual([]);
  server.smtp.goOn();
  await expect.poll(() => said(app)).toEqual([waitingQuestion]);
  // Only yes closes the windows.
  expect(writers()).toHaveLength(1);
  const closed = ended();
  await press(app, 0);
  await closed;
  expect(taken('Being sent')).toBe(1);
  expect(taken('Waiting')).toBe(0);

  await launch();
  await expect.poll(async () => (await drafts()).map(({ isOpen }) => isOpen)).toEqual([false]);
  expect(await textOf('Still open')).toBe('The words of Still open');
  await engine(app, 'testSkip', { milliseconds: 300_000 });
  await expect.poll(() => taken('Waiting'), { timeout: 20_000 }).toBe(1);
  expect(taken('Being sent')).toBe(1);
});

test('after Keep MacMail Open the next message is sent, and quitting begins anew', async () => {
  await wait();
  const page = await write('Written before');
  await quit(app);
  await expect.poll(() => said(app)).toHaveLength(1);
  // What is written while the question is open is kept too.
  await page.keyboard.type('!');
  await press(app, 1);
  await send(page);
  await expect.poll(() => taken('Written before')).toBe(1);
  await send(await write('Written after'));
  await expect.poll(() => taken('Written after')).toBe(1);
  await quit(app);
  await expect.poll(() => said(app)).toEqual([waitingQuestion, waitingQuestion]);
  const closed = ended();
  await press(app, 0);
  await closed;
});

test('a draft that waits for the answer opens after it, also when the engine has stopped', async () => {
  const page = await writeAndSave('Precious');
  refuse('Precious');
  await page.keyboard.type(', and more');
  await quit(app);
  await expect.poll(() => said(app)).toEqual([unsavedQuestion]);
  const opened = app.waitForEvent('window');
  const asked = window.evaluate((account) => macmail.newMessage(account), account);
  await expect.poll(async () => (await drafts()).length).toBe(2);
  await killEngine(app);
  await press(app, 1);
  await asked;
  const next = await ready(await opened);
  await address(next, 'Next', 'kim@example.com');
  await send(next);
  await expect.poll(() => taken('Next')).toBe(1);
});

test('asked twice quickly, the app asks once', async () => {
  await wait();
  await write('Open');
  await app.evaluate(({ app }) => {
    setImmediate(() => {
      app.quit();
      app.quit();
    });
  });
  await expect.poll(() => said(app)).toHaveLength(1);
  await quit(app);
  await window.waitForTimeout(500);
  expect(await said(app)).toHaveLength(1);
  const closed = ended();
  await press(app, 0);
  await closed;
  await launch();
  expect(await textOf('Open')).toBe('The words of Open');
});

test('an engine that is killed in the middle costs neither the message nor the draft', async () => {
  await beginSending();
  await wait();
  const page = await write('Open');
  await quit(app);
  await expect(window.getByRole('status').filter({ hasText: 'Finishing sending…' })).toBeVisible();
  await page.keyboard.type(' at the end');
  await killEngine(app);
  await expect.poll(() => said(app), { timeout: 20_000 }).toHaveLength(1);
  expect((await said(app))[0]?.detail).toContain('Robin: Waiting');
  // And once more, right before the windows save for the last time.
  await killEngine(app);
  const closed = ended();
  await press(app, 0);
  await closed;
  await launch();
  expect(await textOf('Open')).toBe('The words of Open at the end');
  expect(taken('Being sent')).toBe(1);
  const [message] = await engine(app, 'outbox', null);
  expect(message).toMatchObject({ subject: 'Being sent' });
});

test('when the Mac shuts down, a window that says nothing does not hold up the app', async () => {
  await beginSending('Silent', { at: 'greeting', does: 'silence' });
  await writeAndSave('Good');
  const precious = await writeAndSave('Precious');
  refuse('Precious');
  await precious.keyboard.type(', and more');
  const hung = await writeAndSave('Hung');
  // Its page never comes to anything else.
  hung.evaluate('for (;;) {}').catch(() => {});
  const start = Date.now();
  const closed = ended();
  await shutDown(app);
  await closed;
  expect(Date.now() - start).toBeLessThan(15_000);
  refuseNothing();
  await launch();
  const subjects = async () => (await drafts()).map(({ subject }) => subject).sort();
  await expect.poll(subjects).toEqual(['Good', 'Hung', 'Precious']);
  await expect.poll(() => taken('Silent'), { timeout: 20_000 }).toBe(1);
});

test('to the demo and back with a window open and a message being sent', async () => {
  await beginSending();
  await wait();
  const page = await writeAndSave('Precious');
  const settings = await openSettings(app);
  /** Says why not, when it is refused. */
  const show = (showsDemo: boolean) =>
    askSettings(
      settings,
      (macmail, change) =>
        macmail.changeSettings(change).then(
          () => '',
          ({ message }) => message as string,
        ),
      { showsDemo },
    );

  // One that cannot be saved stops it, and nothing has changed.
  refuse('Precious');
  await page.keyboard.type(', and more');
  expect(await show(true)).toBe(
    'The accounts stay as they are, because the draft “Precious” could not be saved.',
  );
  await expect(page.locator('main')).not.toHaveAttribute('inert');
  expect(taken('Being sent')).toBe(1);
  expect((await window.evaluate(() => macmail.accounts())).map(({ name }) => name)).toEqual([
    'Work',
  ]);

  refuseNothing();
  await page.keyboard.type(' of it');
  const gone = page.waitForEvent('close');
  const changed = show(true);
  // The window goes first, while the message is still on its way.
  await gone;
  await expect(window.getByRole('status').filter({ hasText: 'Finishing sending…' })).toBeVisible();
  server.smtp.goOn();
  await expect
    .poll(() => said(app))
    .toEqual([
      {
        message: '1 message is not sent yet',
        detail: 'Robin: Waiting\n\nIt is sent when you show your own accounts again.',
        buttons: [],
      },
    ]);
  await press(app, 0);
  expect(await changed).toBe('');
  await expect.poll(async () => (await window.evaluate(() => macmail.accounts())).length).toBe(2);
  expect(writers()).toEqual([]);
  expect(await drafts()).toEqual([]);
  // A new window belongs to the demo.
  await writer(app, () => window.evaluate(() => macmail.newMessage('demo-zoho')));

  expect(await show(false)).toBe('');
  await expect.poll(() => writers().length).toBe(0);
  expect(await textOf('Precious')).toBe('The words of Precious, and more of it');
  expect(taken('Being sent')).toBe(1);
});

/** Nothing takes a picture of a dialog of the system, so its words are put into a file. */
test('the question about a draft that cannot be saved, for people to read', async () => {
  const page = await write('Precious');
  refuse('Precious');
  await page.keyboard.type('.');
  await quit(app);
  await expect.poll(() => said(app)).toHaveLength(1);
  const pictures = join(root, 'out', 'joined');
  mkdirSync(pictures, { recursive: true });
  const [question] = await said(app);
  const words = [question?.message, question?.detail, question?.buttons.join(' | ')].join('\n\n');
  writeFileSync(join(pictures, 'quit-with-unsaved-draft.txt'), `${words}\n`);
  await press(app, 1);
  await expect(page.locator('main')).not.toHaveAttribute('inert');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: join(pictures, `window-stays-open-${colorScheme}.png`) });
  }
  await expect(field(page, 'Subject')).toHaveValue('Precious');
});
