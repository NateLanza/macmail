import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { rawMail } from '../../src/engine/testing.ts';
import { mailCallNames } from '../../src/shared/bridge.ts';
import type { MailEvent } from '../../src/shared/mail.ts';
import {
  asOtherProgram,
  chooseMenuItem,
  deliver,
  idOf,
  launchApp,
  messagesIn,
  openSelfTest,
  root,
  setServer,
  subjects,
  upToDate,
} from './app.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

async function launch(...args: string[]): Promise<void> {
  app = await launchApp(userData, ...args);
  window = await app.firstWindow();
}

async function restart(...args: string[]): Promise<void> {
  await app.close();
  await launch(...args);
}

/** What the window is told from now on. */
async function listen(): Promise<() => Promise<MailEvent[]>> {
  await window.evaluate(() => {
    const heard: MailEvent[] = [];
    Object.assign(globalThis, { heard });
    macmail.onMailEvent((event) => heard.push(event));
  });
  return () => window.evaluate(() => (globalThis as unknown as { heard: MailEvent[] }).heard);
}

const signalEngine = (signal: 'SIGKILL' | 'SIGSTOP') =>
  app.evaluate(({ app }, signal) => {
    const engine = app.getAppMetrics().find(({ name }) => name === 'MacMail engine');
    if (!engine) throw new Error('The engine is not running');
    process.kill(engine.pid, signal);
  }, signal);

const killEngine = () => signalEngine('SIGKILL');

/** Everything a window can see of both accounts, but for the ids and the times of checks. */
const everything = () =>
  window.evaluate(async () => {
    const all: Record<string, unknown> = {};
    for (const { id } of await macmail.accounts()) {
      for (const folder of await macmail.folders(id)) {
        const query = { account: id, folder: folder.path, text: null, isEverywhere: false };
        const settled = { isByConversation: false, filters: [], found: [], kept: [] };
        const ids = await macmail.list({ ...query, ...settled });
        const messages = await macmail.rows(ids.map((id) => [id].flat()));
        all[`${id} ${folder.path}`] = {
          ...folder,
          messages: messages.map(({ subject, unread, flagged, answered, from }) => ({
            subject,
            unread,
            flagged,
            answered,
            from,
          })),
        };
      }
    }
    return all;
  });

const act = async (
  subject: string,
  action: { type: 'flag' | 'archive' | 'read' },
  folder = 'INBOX',
) => {
  const messages = await messagesIn(window, 'demo-gmail', folder);
  const ids = messages.filter((one) => one.subject === subject).map(({ id }) => id);
  if (ids.length === 0) throw new Error('No such message');
  return window.evaluate(
    ([folder, ids, action]) => macmail.act('demo-gmail', folder, ids, action),
    [folder, ids, action] as const,
  );
};

/** The subjects of the messages in a folder of the Gmail server that match a search there. */
const onServer = (folder: string, query: object) =>
  asOtherProgram(app, 'demo-gmail', async (client) => {
    await client.mailboxOpen(folder, { readOnly: true });
    const found: string[] = [];
    for await (const { envelope } of client.fetch(query, { envelope: true })) {
      found.push(envelope?.subject ?? '');
    }
    return found;
  });

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-e2e-'));
  await launch();
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

test('the accounts are read without a window asking for anything', async () => {
  const states = await window.evaluate(
    () =>
      new Promise((resolve) => {
        const ready = new Set<string>();
        macmail.onMailEvent((event) => {
          if (event.type !== 'status' || event.status.state !== 'up-to-date') return;
          ready.add(event.account);
          if (ready.size === 2) resolve([...ready].sort());
        });
      }),
  );
  expect(states).toEqual(['demo-gmail', 'demo-zoho']);
});

test('a window reads both demo accounts', async () => {
  await upToDate(window);
  const accounts = await window.evaluate(() => macmail.accounts());
  expect(accounts).toEqual([
    {
      id: 'demo-gmail',
      name: 'Gmail demo',
      address: 'alex@gmail-like.test',
      status: { state: 'up-to-date' },
    },
    {
      id: 'demo-zoho',
      name: 'Zoho demo',
      address: 'alex@studio.example',
      status: { state: 'up-to-date' },
    },
  ]);
  expect(await subjects(window, 'demo-gmail', 'INBOX')).toContain('Walk on Saturday?');
  const found = await window.evaluate(async () => {
    const query = { account: '*', folder: 'inbox', text: 'lighthouse', isEverywhere: true };
    const settled = { isByConversation: false, filters: [], found: [], kept: [] };
    const ids = await macmail.list({ ...query, ...settled });
    return macmail.rows(ids.slice(0, 10).map((id) => [id].flat()));
  });
  expect(found[0]?.subject).toBe('Re: Walk on Saturday?');
});

test('new mail on the server is in the open window within 5 seconds', async () => {
  await upToDate(window);
  const heard = await listen();
  for (const account of ['demo-gmail', 'demo-zoho'] as const) {
    await deliver(app, account, rawMail(`News for ${account}`));
    // Well below the 30 seconds between two checks, so it was the server that said so.
    await expect
      .poll(() => subjects(window, account, 'INBOX'), { timeout: 5_000 })
      .toContain(`News for ${account}`);
    expect(await heard()).toContainEqual(expect.objectContaining({ type: 'changed', account }));
  }
});

test('actions show at once, can be undone, and create folders', async () => {
  await upToDate(window);
  await deliver(app, 'demo-gmail', rawMail('To be filed'));
  await idOf(window, 'demo-gmail', 'To be filed');
  const undo = await act('To be filed', { type: 'archive' });
  expect(await subjects(window, 'demo-gmail', 'INBOX')).not.toContain('To be filed');
  expect(await window.evaluate((id) => macmail.undo(id), undo)).toBe(true);
  expect(await subjects(window, 'demo-gmail', 'INBOX')).toContain('To be filed');
  expect(await window.evaluate((id) => macmail.undo(id), undo)).toBe(false);

  // The Zoho account has no Archive folder yet.
  const [first] = await messagesIn(window, 'demo-zoho', 'INBOX');
  const failure = await window.evaluate(
    (id) =>
      macmail.act('demo-zoho', 'INBOX', [id], { type: 'archive' }).catch((error) => ({ ...error })),
    first?.id ?? 0,
  );
  expect(failure).toEqual({
    code: 'missing-folder',
    role: 'archive',
    message: 'The account has no folder for that (archive).',
  });
  expect(await window.evaluate(() => macmail.createFolder('demo-zoho', 'Archive'))).toBe('Archive');
  await window.evaluate(
    (id) => macmail.act('demo-zoho', 'INBOX', [id], { type: 'archive' }),
    first?.id ?? 0,
  );
  expect(await subjects(window, 'demo-zoho', 'Archive')).toHaveLength(1);
});

test('an action made without the server survives a restart and reaches the server', async () => {
  await deliver(app, 'demo-gmail', rawMail('Made offline'));
  await idOf(window, 'demo-gmail', 'Made offline');
  await upToDate(window);
  await setServer(app, 'demo-gmail', false);
  await act('Made offline', { type: 'flag' });
  await act('Made offline', { type: 'archive' });

  await restart('--demo-servers-off');
  expect(await subjects(window, 'demo-gmail', 'INBOX')).not.toContain('Made offline');
  const [message] = await messagesIn(window, 'demo-gmail', '[Gmail]/All Mail');
  expect(message).toMatchObject({ subject: 'Made offline', flagged: true });
  await expect
    .poll(() => window.evaluate(async () => (await macmail.accounts())[0]?.status.state))
    .toBe('offline');

  await setServer(app, 'demo-gmail');
  await window.evaluate(() => macmail.checkNow('demo-gmail'));
  await expect
    .poll(() => onServer('[Gmail]/All Mail', { flagged: true }))
    .toContain('Made offline');
  expect(await onServer('INBOX', { all: true })).not.toContain('Made offline');
});

test('after the engine was killed the next call starts it again with the same mail', async () => {
  await deliver(app, 'demo-gmail', rawMail('Before the crash'));
  const id = await idOf(window, 'demo-gmail', 'Before the crash');
  await upToDate(window);
  const before = await everything();
  const heard = await listen();

  await killEngine();
  await expect.poll(heard).toContainEqual({ type: 'everything-changed', sameIds: true });
  expect(await everything()).toEqual(before);
  expect(await idOf(window, 'demo-gmail', 'Before the crash')).toBe(id);

  // Once with the change on its way, and once with a server that cannot take it yet.
  await act('Before the crash', { type: 'flag' });
  await killEngine();
  await expect.poll(async () => (await heard()).filter(isRestart).length).toBe(2);
  await expect.poll(() => onServer('INBOX', { flagged: true })).toContain('Before the crash');

  await setServer(app, 'demo-gmail', false);
  await act('Before the crash', { type: 'archive' });
  await killEngine();
  await expect.poll(async () => (await heard()).filter(isRestart).length).toBe(3);
  expect(await subjects(window, 'demo-gmail', 'INBOX')).not.toContain('Before the crash');
  await expect.poll(() => onServer('INBOX', { all: true })).not.toContain('Before the crash');
  expect(await onServer('[Gmail]/All Mail', { all: true })).toContain('Before the crash');
});

const isRestart = ({ type }: MailEvent) => type === 'everything-changed';

test('a call that the engine dies under fails with a code', async () => {
  await upToDate(window);
  // It cannot answer any more, so the call waits in this engine and not in the one after it.
  await signalEngine('SIGSTOP');
  const waiting = window.evaluate(() =>
    macmail.createFolder('demo-gmail', 'Never').then(
      () => 'made',
      ({ code }) => code,
    ),
  );
  // The main process answers this without the engine, and after it was given the call before.
  await window.evaluate(() => macmail.accentColor());
  await killEngine();
  expect(await waiting).toBe('engine-stopped');
});

test('quitting and starting again finds the same mail, and a reset the invented one', async () => {
  await upToDate(window);
  const invented = await everything();
  await deliver(app, 'demo-gmail', rawMail('Kept'));
  await idOf(window, 'demo-gmail', 'Kept');
  await act('Kept', { type: 'read' });
  await act('Re: Walk on Saturday?', { type: 'archive' });
  await window.evaluate(() => macmail.createFolder('demo-gmail', 'Mine'));
  await upToDate(window);
  await expect.poll(() => onServer('INBOX', { seen: true })).toContain('Kept');
  const before = await everything();
  expect(before).not.toEqual(invented);

  await restart();
  await upToDate(window);
  expect(await everything()).toEqual(before);

  const heard = await listen();
  await chooseMenuItem(app, 'Reset Demo Mail');
  await expect.poll(heard).toContainEqual({ type: 'everything-changed', sameIds: false });
  await upToDate(window);
  expect(await everything()).toEqual(invented);
});

test('every call refuses wrong arguments', async () => {
  const mailbox = { account: 'demo-gmail', folder: 'INBOX', isEverywhere: false };
  const list = {
    ...{ ...mailbox, text: null, isByConversation: true, filters: [], found: [], kept: [] },
  };
  const printed = { kind: 'text', html: '', scale: 1, subject: '', lines: [] };
  const wrong: Record<(typeof mailCallNames)[number], unknown[][]> = {
    accounts: [['more']],
    folders: [[], [1], [''], ['demo-gmail', 'more']],
    message: [[], ['1'], [0], [-1], [2 ** 60], [{ id: 1 }]],
    act: [
      ['demo-gmail', 'INBOX', Array(10_001).fill(1), { type: 'read' }],
      ['demo-gmail', 'INBOX', ['1'], { type: 'read' }],
      ['demo-gmail', 'INBOX', [1], { type: 'burn' }],
      ['demo-gmail', 'INBOX', [1], { type: 'move' }],
      ['demo-gmail', 'INBOX', [1], { type: 'read', to: 'INBOX' }],
    ],
    undo: [[], [1], ['x'.repeat(101)]],
    createFolder: [['demo-gmail'], ['demo-gmail', ''], ['demo-gmail', 'x'.repeat(1_001)]],
    list: [
      [],
      [{ ...list, text: 1 }],
      [{ ...list, filters: ['burnt'] }],
      [{ ...list, kept: ['1'] }],
      [{ ...list, more: 1 }],
    ],
    rows: [[], [[1]], [[[]]], [[['1']]], [Array(1_001).fill([1])]],
    placesToFile: [[mailbox], [{ ...mailbox, folder: '' }, [1]], [mailbox, [0]]],
    conversation: [[mailbox], [{ ...mailbox, more: 1 }, [1]], [mailbox, ['1']]],
    countFlagged: [['demo-gmail']],
    searchServers: [[mailbox], [mailbox, 'x'.repeat(10_001)], [{}, 'x']],
    stopServerSearch: [[1]],
    renameFolder: [
      ['demo-gmail', 'Travel'],
      ['demo-gmail', 'Travel', ''],
    ],
    lookIntoFolder: [['demo-gmail'], ['demo-gmail', 1]],
    deleteFolder: [
      ['demo-gmail', 'Travel'],
      ['demo-gmail', 'Travel', { count: 0, uidNext: 1 }],
      ['demo-gmail', 'Travel', { count: -1, uidNext: 1, uidValidity: 1 }],
    ],
    openFolderMenu: [[], [{ enabled: ['burn'], other: [] }]],
    checkNow: [[], [null]],
    networkReturned: [['demo-gmail']],
    readMessage: [[], ['1']],
    source: [[], ['1']],
    showMessage: [[], ['html'], ['pdf', ''], ['html', 1]],
    loadPictures: [[], [1, []], [0, [], true], [1, [1], true], [1, [], 'yes']],
    allowPicturesFrom: [[], ['not an address'], ['Pat <pat@prints.example>'], [null]],
    printMessage: [
      [],
      [{ ...printed, scale: 0 }],
      [{ ...printed, scale: 2 }],
      [{ ...printed, kind: 'pdf' }],
      [{ ...printed, lines: [{ label: 'From' }] }],
      [{ ...printed, more: 1 }],
    ],
    saveAttachment: [[1], [1, -1], [1, 0, '/tmp/x'], ['1', 0]],
    saveAllAttachments: [[], [1, '/tmp']],
    previewAttachment: [[1], [1, 'x']],
    newMessage: [[], [''], [1], ['demo-gmail', 1]],
    answerMessage: [['reply'], ['answer', 1], ['reply', 0], [1, 'reply']],
    editMessage: [[], ['1'], [0]],
    drafts: [['demo-gmail']],
    editDraft: [[], ['1'], [-1]],
    setMenuState: [[], [{ enabled: [] }], [{ enabled: ['burn'], other: [] }]],
    openMessageMenu: [[], [{ enabled: [], other: ['burn'] }], [{ enabled: [], other: [], x: 1 }]],
    editText: [[], ['paste']],
    accentColor: [['red']],
    openSettings: [[], [1], [''], [null, 'more']],
    readingSettings: [['more']],
    organize: [[], ['yes'], [true, 1]],
  };
  for (const name of mailCallNames) {
    for (const values of wrong[name]) {
      const code = await window.evaluate(
        ([name, values]) =>
          (macmail[name] as (...values: unknown[]) => Promise<unknown>)(...values).then(
            () => 'answered',
            (failure) => failure.code,
          ),
        [name, values] as const,
      );
      expect([name, code]).toEqual([name, 'wrong-arguments']);
    }
  }
});

test('calls are answered only for the page they are for, and not for a frame in it', async () => {
  // A window like the app's own, but with a script that can ask for anything, in frames too.
  const preload = join(userData, 'preload.cjs');
  writeFileSync(
    preload,
    `const { contextBridge, ipcRenderer } = require('electron');
    contextBridge.exposeInMainWorld('ask', (...values) => ipcRenderer.invoke(...values));`,
  );
  const opened = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }, preload) => {
    const window = new BrowserWindow({
      show: false,
      webPreferences: { preload, sandbox: true, nodeIntegrationInSubFrames: true },
    });
    void window.loadURL('app://macmail/index.html');
  }, preload);
  const other = await opened;
  type Asking = { ask(...values: unknown[]): Promise<{ ok: boolean; failure?: { code: string } }> };
  const ask = async (page: Pick<Page, 'evaluate'>, name: string, ...values: unknown[]) => {
    const answer = await page.evaluate(
      (all) => (globalThis as unknown as Asking).ask(...all),
      [`call:${name}`, ...values],
    );
    return answer.ok ? 'answered' : answer.failure?.code;
  };

  expect(await ask(other, 'accounts')).toBe('answered');
  expect(await ask(other, 'version')).toBe('not-allowed');
  await other.evaluate(`(async () => {
    const answer = await ask('call:showMessage', 'html', '<p>Hello</p>');
    const frame = document.createElement('iframe');
    frame.src = answer.result;
    document.body.append(frame);
  })()`);
  await expect.poll(() => other.frames().map((frame) => frame.url())).toHaveLength(2);
  const [, inside] = other.frames();
  if (!inside) throw new Error('There is no frame');
  await expect(inside.locator('p')).toHaveText('Hello');
  const values: Record<string, unknown[]> = {
    folders: ['demo-gmail'],
    showMessage: ['html', ''],
  };
  for (const name of [...mailCallNames, 'version', 'copyResults']) {
    expect([name, await ask(inside, name, ...(values[name] ?? []))]).toEqual([name, 'not-allowed']);
  }

  await other.goto('app://macmail/self-test.html');
  expect(await ask(other, 'version')).toBe('answered');
  expect(await ask(other, 'accounts')).toBe('not-allowed');
  // A page that is not the app's own does not even open, apart from the empty one.
  const load = (address: string) =>
    app.evaluate(async ({ BrowserWindow }, address) => {
      const [window] = BrowserWindow.getAllWindows().filter((one) => !one.isVisible());
      return window?.loadURL(address).then(
        () => 'open',
        () => 'refused',
      );
    }, address);
  expect(await load('data:text/html,<p>Another page')).toBe('refused');
  expect(await load('about:blank')).toBe('open');
  expect(await ask(other, 'accounts')).toBe('not-allowed');
});

test('a second start brings the first window forward and ends', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.hide());
  const electron = createRequire(import.meta.url)('electron') as string;
  const second = spawn(
    electron,
    [
      ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : []),
      `--user-data-dir=${userData}`,
      root,
    ],
    { stdio: 'ignore' },
  );
  expect(await new Promise((resolve) => second.once('exit', resolve))).toBe(0);
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()))
    .toBe(true);
  expect(app.windows()).toHaveLength(1);
});

test('the main window opens where it was', async () => {
  const wanted = { x: 60, y: 70, width: 760, height: 480 };
  const bounds = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getBounds());
  await app.evaluate(
    ({ BrowserWindow }, wanted) => BrowserWindow.getAllWindows()[0]?.setBounds(wanted),
    wanted,
  );
  await expect.poll(bounds).toEqual(wanted);
  // Electron writes it down a moment after the last change.
  await window.waitForTimeout(1_000);
  await restart();
  expect(await bounds()).toEqual(wanted);
});

/** Where the window of this page is. */
const placeOf = (page: string) =>
  app.evaluate(({ BrowserWindow }, page) => {
    const found = BrowserWindow.getAllWindows().find((one) =>
      one.webContents.getURL().endsWith(page),
    );
    return found?.getBounds();
  }, page);

/**
 * The machines of the tests have one display, and a Mac brings back what is beyond its edge. So the
 * left or right part of it counts as a display of its own here, and the narrow rest is the primary
 * one. The main window becomes small and stands in the outer corner of its display.
 */
const toCorner = (corner: 'upper left' | 'lower right', rest = 300) =>
  app.evaluate(
    ({ screen, BrowserWindow }, [corner, rest]) => {
      const main = BrowserWindow.getAllWindows()[0];
      if (!main) throw new Error('There is no window');
      const real = screen.getDisplayMatching(main.getBounds());
      const { x, y, width, height } = real.workArea;
      const isLower = corner === 'lower right';
      const part = (x: number, width: number) => {
        const area = { x, y, width, height };
        return { ...real, bounds: area, workArea: area };
      };
      const own = part(isLower ? x + rest : x, width - rest);
      const primary = part(isLower ? x : x + width - rest, rest);
      Object.assign(screen, {
        getAllDisplays: () => [primary, own],
        getPrimaryDisplay: () => primary,
      });
      main.setMinimumSize(300, 300);
      main.setBounds({
        x: isLower ? x + width - 500 : x,
        y: isLower ? y + height - 400 : y,
        ...{ width: 500, height: 400 },
      });
      return { display: own.workArea, main: main.getBounds() };
    },
    [corner, rest] as const,
  );

/** Does this, and says where the window is that it opens, and what it is. */
async function openedBy(page: string, open: () => Promise<unknown>) {
  const opened = app.waitForEvent('window');
  await open();
  const other = await opened;
  await other.waitForLoadState();
  const place = await placeOf(page);
  if (!place) throw new Error(`There is no ${page}`);
  return { other, place };
}

test('other windows open on the display where the main window is, over it', async () => {
  const id = await idOf(window, 'demo-gmail', 'Quiz night moves to Thursday');
  const reply = () => window.evaluate((id) => macmail.answerMessage('reply', id), id);
  const openers = [
    ['/writing.html', () => chooseMenuItem(app, 'New Message')],
    ['/writing.html', reply],
    ['/settings.html', () => chooseMenuItem(app, 'Settings…')],
    ['/self-test.html', () => chooseMenuItem(app, 'Check This Mac…')],
  ] as const;
  for (const corner of ['lower right', 'upper left'] as const) {
    const { display, main } = await toCorner(corner);
    for (const [page, open] of openers) {
      const { other, place } = await openedBy(page, open);
      const within = (value: number, start: number, room: number) =>
        Math.min(Math.max(value, start), start + room);
      const x = main.x + (main.width - place.width) / 2;
      const y = main.y + (main.height - place.height) / 2;
      // Over the middle of the main window, to a point or two, and whole on the display.
      const wantedX = within(x, display.x, display.width - place.width);
      const wantedY = within(y, display.y, display.height - place.height);
      expect(Math.abs(place.x - wantedX), `${page}, ${corner}`).toBeLessThan(3);
      expect(Math.abs(place.y - wantedY), `${page}, ${corner}`).toBeLessThan(3);
      await other.close();
    }
  }
});

test('no new message lies exactly over another', async () => {
  // Room for the steps.
  const { display } = await toCorner('upper left', 60);
  await openedBy('/writing.html', () => chooseMenuItem(app, 'New Message'));
  const places = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .filter((one) => one.webContents.getURL().endsWith('/writing.html'))
        .map((one) => one.getBounds()),
    );
  // From the main window, and then from whatever is in front.
  await window.getByRole('button', { name: 'New Message' }).click();
  await expect.poll(async () => (await places()).length).toBe(2);
  await chooseMenuItem(app, 'New Message');
  await expect.poll(async () => (await places()).length).toBe(3);
  const found = (await places()).sort((one, other) => one.x - other.x);
  for (const [at, one] of found.slice(1).entries()) {
    const before = found[at] ?? one;
    // To a point or two, as the system rounds.
    expect(Math.abs(one.x - before.x - 24)).toBeLessThan(3);
    // Below a display that is too low it begins again at the top.
    const isRoom = before.y + 24 + one.height <= display.y + display.height;
    expect(Math.abs(one.y - (isRoom ? before.y + 24 : display.y))).toBeLessThan(3);
  }
});

test('without another window, a new message opens on the display with the mouse', async () => {
  const right = await app.evaluate(({ app, BrowserWindow, screen }) => {
    const [display] = screen.getAllDisplays();
    if (!display) throw new Error('There is no display');
    // The right part of the display counts as a display of its own, and another one is primary.
    const { x, y, width, height } = display.workArea;
    const area = { x: x + width - 800, y, width: 800, height };
    const mouse = { ...display, bounds: area, workArea: area };
    const far = { ...area, x: x - 5_000 };
    const primary = { ...display, bounds: far, workArea: far };
    Object.assign(screen, {
      getAllDisplays: () => [primary, mouse],
      getPrimaryDisplay: () => primary,
      getDisplayNearestPoint: () => mouse,
    });
    // Elsewhere than on a Mac the app would end.
    app.removeAllListeners('window-all-closed');
    app.on('window-all-closed', () => {});
    BrowserWindow.getAllWindows()[0]?.destroy();
    return area;
  });
  const link = 'mailto:robin@example.com';
  const { place } = await openedBy('/writing.html', () =>
    app.evaluate(({ app }, link) => app.emit('open-url', { preventDefault: () => {} }, link), link),
  );
  expect(Math.abs(place.x + place.width / 2 - right.x - right.width / 2)).toBeLessThan(3);
});

test('a window that is asked for while it closes, or just after, opens again', async () => {
  // Another window keeps the app alive on a system that is not a Mac.
  await openSelfTest(app);
  const ask = (when: 'at once' | 'closed', event: 'activate' | 'second-instance') =>
    app.evaluate(
      ({ app, BrowserWindow }, [when, event]) => {
        const main = BrowserWindow.getAllWindows().find((one) =>
          one.webContents.getURL().endsWith('/index.html'),
        );
        if (!main) throw new Error('There is no main window');
        const ask = () => app.emit(event, {}, false);
        if (when === 'closed') main.once('closed', ask);
        main.close();
        if (when === 'at once') ask();
      },
      [when, event] as const,
    );
  for (const when of ['at once', 'closed'] as const) {
    for (const event of ['activate', 'second-instance'] as const) {
      const opened = app.waitForEvent('window');
      await ask(when, event);
      window = await opened;
      await upToDate(window);
      expect(app.windows()).toHaveLength(2);
    }
  }
});

test('on a Mac the app stays open without a window, and a click in the Dock opens it', async () => {
  test.skip(process.platform !== 'darwin', 'Elsewhere the app ends with its last window.');
  await window.close();
  const opened = app.waitForEvent('window');
  await app.evaluate(({ app }) => app.emit('activate', {}, false));
  window = await opened;
  await upToDate(window);
});
