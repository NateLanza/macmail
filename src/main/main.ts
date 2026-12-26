import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  type Notification,
  powerMonitor,
  type Size,
  utilityProcess,
} from 'electron';
import { eventChannels, pages, type SelfTestCalls } from '../shared/bridge.ts';
import { CallError } from '../shared/callError.ts';
import {
  type ChosenCommand,
  type CommandName,
  type MenuState,
  menuCommands,
  textEdits,
} from '../shared/commands.ts';
import type { MailEvent, NewMailTarget } from '../shared/mail.ts';
import { product } from '../shared/product.ts';
import { type CheckId, type CheckResult, checkIds, formatReport } from '../shared/selfTest.ts';
import { readingSettings, type SettingsEvent } from '../shared/settings.ts';
import { inside, short } from '../shared/text.ts';
import { Previews } from './attachments.ts';
import { answerCalls, answerMailCalls, editText, selfTestArguments } from './calls.ts';
import { EngineClient } from './engineClient.ts';
import { macTools } from './macTools.ts';
import { MailLinks, mailLinkIn } from './mailLinks.ts';
import {
  demoServersItem,
  menuTemplate,
  showDemoItems,
  showMenuState,
  withoutDeleting,
} from './menu.ts';
import { MessagePages } from './messagePages.ts';
import { watchNetwork } from './networkWatch.ts';
import { NewMailNotices } from './newMailNotices.ts';
import { bringForward, makeWindow, placeFor, whenLoaded } from './pageWindow.ts';
import { printMessage, printOnPaper } from './printing.ts';
import { closeChromiumNetwork, protectWindows, registerWindowScheme } from './security.ts';
import { runCheck, type SelfTestLimits } from './selfTest.ts';
import { Sending } from './sending.ts';
import { answerSettingsCalls, engineSetup } from './settingsCalls.ts';
import { SettingsFile } from './settingsFile.ts';
import { UnreadCount } from './unreadCount.ts';
import { vault } from './vault.ts';
import { showWritingItems, withWritingItems } from './writingMenu.ts';
import { WritingWindows } from './writingWindows.ts';

declare const BUILD_VERSION: string;
/** True only in builds for the whole-app tests, never in the packed app. */
declare const TEST_HOOKS: boolean;

/** How long the engine may take to save everything when the app quits, in milliseconds. */
const stopLimit = 4_500;
/** How long the windows for writing may take to save, in milliseconds. */
const saveLimit = 5_000;

const built = join(import.meta.dirname, '..');
const reportPath = app.commandLine.getSwitchValue('self-test-report');
const userData = app.getPath('userData');
// The self-test needs no accounts, and must not touch the file of a user who has some.
const settings = reportPath ? undefined : new SettingsFile(userData, vault);
const engine = new EngineClient(startEngine, tellWindows, {
  ...(settings && {
    setup: async () => ({
      ...(await engineSetup(settings, userData)),
      openDrafts: writing.openDrafts(),
    }),
  }),
  onChecked: (line) => openPage(pages.settings)?.webContents.send(eventChannels.onCheckLine, line),
  onOutbox: (event) => sending.heard(event),
  onAlert: (alert, message) => {
    const notice = sending.alert(alert, message);
    if (TEST_HOOKS) testNotices.push(notice);
  },
  onMissed: (messages) => {
    const notice = sending.missed(messages);
    if (TEST_HOOKS) testNotices.push(notice);
  },
  onNewMail: (mail) => {
    const notices = newMailNotices.show(mail, settings?.settings.notifiesAbout);
    if (TEST_HOOKS) testMailNotices.push(...notices);
  },
});
const writing = new WritingWindows({
  engine,
  settings: () => {
    const { settings: own, signatures } = settings as SettingsFile;
    return { ...own, signatures, checksSpelling: own.checksSpelling ?? true };
  },
  mainWindow: () => openPage(pages.main),
});
const sending = new Sending({
  engine,
  mainWindow: () => openPage(pages.main),
  openMainWindow,
  writing,
});
const newMailNotices = new NewMailNotices(({ id, account }) => void showNewMail({ id, account }));
const unreadCount = new UnreadCount({
  count: () => engine.request('countUnread', null),
  isShown: () => settings?.settings.showsUnreadCount !== false,
  // On a Mac this is the number at the icon in the Dock.
  show: (count) => {
    app.setBadgeCount(count);
    if (TEST_HOOKS) Object.assign(globalThis, { testBadge: count });
  },
});
const mailLinks = new MailLinks((link) => void openNewMessage(link));
/** Every notification that was shown, for the tests: about sending, and about new mail. */
const testNotices: Notification[] = [];
const testMailNotices: Notification[] = [];
/** Every message that was printed, as a PDF, for the tests. */
const testPrints: string[] = [];
const messages = new MessagePages();
const previews = new Previews(join(userData, 'previews'));
const results = new Map<CheckId, CheckResult>();
/** The window of each page. There is one of each at most. */
const windows = new Map<string, BrowserWindow>();
/** Those that are being closed. It takes a moment until they are. */
const going = new WeakSet<BrowserWindow>();
/** The end of the last change between the demo and the user's own accounts. Never rejects. */
let lastChange: Promise<unknown> = Promise.resolve();
/** `maybe` while the user can still say no. */
let quitting: 'no' | 'maybe' | 'yes' = 'no';
/** What is offered while there is no main window. */
const noMail: MenuState = { enabled: ['new'], other: [] };
/** What the main window can do. */
let mailState = noMail;

function startEngine() {
  const hooks = TEST_HOOKS && app.commandLine.hasSwitch('demo-servers-off') ? ['servers-off'] : [];
  return utilityProcess.fork(join(built, 'engine', 'main.js'), hooks, {
    serviceName: 'MacMail engine',
    // An error that nobody expected could have words from a message in it.
    stdio: app.isPackaged ? 'ignore' : 'inherit',
  });
}

function tellWindows(event: MailEvent): void {
  if (event.type === 'everything-changed' && !event.sameIds) {
    sending.forgetIds();
    newMailNotices.clear();
  }
  if (event.type === 'changed' || event.type === 'everything-changed') unreadCount.refresh();
  for (const { webContents } of BrowserWindow.getAllWindows()) {
    if (!webContents.isDestroyed()) webContents.send(eventChannels.onMailEvent, event);
  }
  writing.heard(event);
  if (event.type === 'status' || event.type === 'everything-changed') {
    tellSettings({ type: 'changed' });
  }
}

function tellSettings(event: SettingsEvent): void {
  openPage(pages.settings)?.webContents.send(eventChannels.onSettingsEvent, event);
}

async function check(id: CheckId, limits: SelfTestLimits): Promise<CheckResult> {
  const result = await runCheck(id, macTools(engine), limits);
  results.set(id, result);
  return result;
}

function finishedResults(): CheckResult[] {
  return checkIds.flatMap((id) => results.get(id) ?? []);
}

/** The window of a page, but not one that is about to go: nothing can be done with that. */
function openPage(page: string): BrowserWindow | undefined {
  const window = windows.get(page);
  return window && !going.has(window) && !window.isDestroyed() ? window : undefined;
}

/**
 * Opens a page in a window. When it has one, that comes forward, and one that is about to go makes
 * way first. A new window is prepared before anything can happen in it.
 */
async function openWindow(
  page: string,
  options: Electron.BrowserWindowConstructorOptions,
  prepare: (window: BrowserWindow) => void = () => {},
): Promise<BrowserWindow> {
  while (windows.has(page) && !openPage(page)) await pause(10);
  const open = openPage(page);
  if (open) {
    bringForward(open);
    return open;
  }
  const window = makeWindow(page, options);
  windows.set(page, window);
  // Nothing on these pages refuses to close.
  window.once('close', () => going.add(window));
  // A page that is closed by itself takes its window along, and that does not say it before.
  window.webContents.once('destroyed', () => going.add(window));
  // On a Mac a window can lose its page a while before it is closed.
  window.webContents.once('destroyed', () => going.add(window));
  // Electron gives the name of a window free only a moment after this.
  window.once('closed', () => setTimeout(() => windows.delete(page), 100));
  prepare(window);
  return window;
}

function openMainWindow(): Promise<BrowserWindow> {
  const options: Electron.BrowserWindowConstructorOptions = {
    width: 1_100,
    height: 720,
    minWidth: 700,
    minHeight: 420,
    // The window's own toolbar stands in place of the title bar, with the buttons over the sidebar.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 19, y: 18 } }
      : {}),
    // Electron keeps the size and place of a window under its name.
    name: 'main',
    windowStatePersistence: true,
  };
  return openWindow(pages.main, options, (window) => {
    window.webContents.on('before-input-event', (_, { type, key, control, meta, alt, shift }) => {
      // The page does not hear the keys that are pressed inside the frame of the message.
      const isInMessage = window.webContents.focusedFrame?.parent != null;
      const isPlain = !(control || meta || alt || shift);
      if (type === 'keyDown' && isPlain && isInMessage && ['Backspace', 'Delete'].includes(key)) {
        const command: ChosenCommand = { name: 'delete', isByShortcut: true };
        window.webContents.send(eventChannels.onCommand, command);
      }
    });
    window.once('closed', () => {
      mailState = noMail;
      fitMenu();
    });
  });
}

/** These are about all messages that are sent, also while the user writes the next one. */
const fromAnywhere: readonly CommandName[] = ['undo-send', 'outbox'];

/** The demo has only invented mail. */
const allowsDeletingForever = () =>
  settings?.settings.showsDemo === true || settings?.settings.allowsDeletingForever === true;

/** While a message is being written, the menus are for that, and not for the list of mail. */
function fitMenu(): void {
  const menu = Menu.getApplicationMenu();
  const isWriting = writing.isWriting(BrowserWindow.getFocusedWindow());
  const ofMail = mailState.enabled.filter((name) => fromAnywhere.includes(name));
  const enabled = [...noMail.enabled, ...ofMail];
  const state = allowsDeletingForever() ? mailState : withoutDeleting(mailState);
  showMenuState(menu, isWriting ? { ...mailState, enabled } : state);
  showWritingItems(menu, isWriting);
}

/** On the display where the user has the app. */
const placeOnApp = (size: Size) => placeFor(size, { main: openPage(pages.main) });

/** Goes to the password of an account when one is given. */
async function openSettings(account: string | null = null): Promise<void> {
  const options = {
    // With the title bar, so that the whole window has its place.
    ...placeOnApp({ width: 700, height: 548 }),
    minWidth: 620,
    minHeight: 420,
    fullscreenable: false,
  };
  const { webContents } = await openWindow(pages.settings, options, (window) => {
    window.once('closed', () => {
      engine.request('stopAccountCheck', null).catch(() => {});
    });
  });
  if (account === null) return;
  whenLoaded(webContents, () => tellSettings({ type: 'ask-password', account }));
}

async function showNewMail(target: NewMailTarget): Promise<void> {
  const { webContents } = await openMainWindow();
  whenLoaded(webContents, () => webContents.send(eventChannels.onNewMailChosen, target));
}

const openSelfTest = () => void openWindow(pages.selfTest, placeOnApp({ width: 640, height: 520 }));

function sendCommand(name: string, isByShortcut: boolean): void {
  const window = BrowserWindow.getFocusedWindow();
  const main = openPage(pages.main);
  if (main && (window === main || fromAnywhere.some((one) => one === name))) {
    if (window !== main) void openMainWindow();
    main.webContents.send(eventChannels.onCommand, { name, isByShortcut });
    return;
  }
  if (name === 'new') {
    void openNewMessage();
    return;
  }
  const edit = textEdits.find((one) => one === name);
  if (!window || !edit) return;
  // The text of a message has an undo of its own.
  const isInFrame = window.webContents.focusedFrame?.parent != null;
  if ((edit === 'undo' || edit === 'redo') && isInFrame && writing.isWriting(window)) {
    void writing.sendCommand(window, { name: edit });
  } else if (
    (edit === 'undo' || edit === 'redo') &&
    isInFrame &&
    window === openPage(pages.settings)
  ) {
    tellSettings({ type: 'edit', edit });
  } else editText(window.webContents, edit);
}

/** Where no account is given, the settings name one, and otherwise it is the first. */
async function newMessage(id: string | null, link: string | null = null): Promise<void> {
  if (id !== null) return writing.openNew(id, link);
  const accounts = await engine.request('accounts', null);
  const wanted = settings?.settings.newMessagesFrom;
  const account = accounts.find((one) => one.id === wanted) ?? accounts[0];
  if (account) await writing.openNew(account.id, link);
}

async function openNewMessage(link: string | null = null): Promise<void> {
  try {
    await newMessage(null, link);
  } catch {
    dialog.showErrorBox(product.name, 'Mail is not available right now. Try this again.');
  }
}

function resetDemo(): void {
  engine.request('resetDemo', null).catch(() => {
    dialog.showErrorBox(product.name, 'The demo mail could not be reset.');
  });
}

/** Runs the checks without a window and writes the results to a file, for the automated tests. */
async function writeReport(path: string): Promise<void> {
  await Promise.all(checkIds.map((id) => check(id, { notificationMs: 10_000, otherMs: 30_000 })));
  await writeFile(
    path,
    `${JSON.stringify({ version: BUILD_VERSION, results: finishedResults() }, null, 2)}\n`,
  );
}

async function reportAndQuit(path: string): Promise<void> {
  await app.whenReady();
  try {
    await writeReport(path);
    app.exit(0);
  } catch (error) {
    if (!app.isPackaged) console.error(error);
    app.exit(1);
  }
}

/** The demo and the user's own accounts never share a process or a folder. */
async function showOtherAccounts<T>(change: () => T | Promise<T>): Promise<T> {
  if (quitting !== 'no') throw new CallError('too-late', `${product.name} is about to quit.`);
  const done = lastChange.then(() => changeAccounts(change));
  lastChange = done.catch(() => {});
  return done;
}

async function changeAccounts<T>(change: () => T | Promise<T>): Promise<T> {
  try {
    const [unsaved] = await writing.hold(saveLimit);
    if (unsaved !== undefined) {
      const draft = `“${inside(short(unsaved, 80))}”`;
      throw new CallError(
        'not-saved',
        `The accounts stay as they are, because the draft ${draft} could not be saved.`,
      );
    }
    const result = await change();
    const { showsDemo } = (settings as SettingsFile).settings;
    await writing.closeAll(saveLimit);
    await sending.finishBeforeChange(showsDemo);
    showDemoItems(Menu.getApplicationMenu(), showsDemo);
    await engine.replace(stopLimit);
    return result;
  } finally {
    writing.letGo();
    writing.showUnsaved();
  }
}

async function openApp(settings: SettingsFile): Promise<void> {
  // Previews are left over when the app did not end properly.
  await Promise.allSettled([app.whenReady(), previews.removeAll()]);
  protectWindows(join(built, 'renderer'), messages, (link) => mailLinks.take(link));
  const showState = (state: MenuState) => {
    mailState = state;
    fitMenu();
  };
  const { change, allowPicturesFrom } = answerSettingsCalls({
    engine,
    file: settings,
    onAccounts: () => tellWindows({ type: 'everything-changed', sameIds: true }),
    onChanged: () => {
      tellSettings({ type: 'changed' });
      openPage(pages.main)?.webContents.send(
        eventChannels.onReadingSettings,
        readingSettings(settings.settings),
      );
      writing.settingsChanged();
      unreadCount.refresh();
      fitMenu();
    },
    showOtherAccounts,
  });
  answerMailCalls({
    engine,
    messages,
    previews,
    writing,
    openSettings,
    newMessage,
    showState,
    allowsDeletingForever,
    readingSettings: () => readingSettings(settings.settings),
    organize: (isByConversation) => change({ isByConversation }),
    allowPicturesFrom,
    print: (message) =>
      printMessage(message, messages, async (contents) => {
        if (!TEST_HOOKS) return printOnPaper(contents);
        // The same page, without the system's window, which no test can answer.
        const pdf = await contents.printToPDF({});
        testPrints.push(pdf.toString('base64'));
      }),
  });
  writing.answerCalls();
  sending.answerCalls();
  answerCalls<SelfTestCalls>(pages.selfTest, selfTestArguments, {
    version: async () => BUILD_VERSION,
    runCheck: (_, id) => check(id, { notificationMs: 45_000, otherMs: 60_000 }),
    copyResults: async () => clipboard.writeText(formatReport(BUILD_VERSION, finishedResults())),
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      withWritingItems(
        menuTemplate(
          process.platform,
          menuCommands,
          {
            sendCommand,
            resetDemo,
            checkThisMac: openSelfTest,
            openSettings: () => openSettings(),
          },
          [demoServersItem((mode) => sending.chooseDemoServers(mode))],
        ),
        (command) => {
          const window = BrowserWindow.getFocusedWindow();
          if (window && writing.isWriting(window)) void writing.sendCommand(window, command);
        },
      ),
    ),
  );
  for (const event of ['browser-window-focus', 'browser-window-blur'] as const) {
    app.on(event as 'browser-window-focus', fitMenu);
  }
  showDemoItems(Menu.getApplicationMenu(), settings.settings.showsDemo);
  engine.start();
  unreadCount.refresh();
  const networkReturned = () => {
    // When it fails, the engine is about to start anew and connects by itself.
    engine.request('networkReturned', null).catch(() => {});
  };
  watchNetwork(networkReturned);
  for (const event of ['resume', 'unlock-screen'] as const) {
    powerMonitor.on(event as 'resume', networkReturned);
  }
  const quitSoon = (event: Electron.Event) => {
    // The Mac waits for a moment, and then the app has to be gone.
    event.preventDefault();
    sending.hurry();
    app.quit();
  };
  // The types leave out that there is an event.
  powerMonitor.on('shutdown', quitSoon as () => void);
  openMainWindow();
  // When it fails, the drafts are still in their folder.
  void writing.openAgain().catch(() => {});
  if (settings.problem) {
    void dialog.showMessageBox({
      type: 'warning',
      message: product.name,
      detail: settings.problem,
    });
  }
  app.on('activate', () => {
    if (!openPage(pages.main)) void openMainWindow();
  });
  app.on('second-instance', (_, argv) => {
    const link = mailLinkIn(argv || []);
    if (link === undefined) void openMainWindow();
    else mailLinks.take(link);
  });
  mailLinks.take(mailLinkIn(process.argv));
  mailLinks.begin();
}

/** Nothing that is being sent is broken off, and the user hears what would be lost or has to wait. */
function finishBeforeQuitting(): void {
  app.on('before-quit', (event) => {
    if (quitting === 'yes') return;
    event.preventDefault();
    if (quitting === 'maybe') return;
    quitting = 'maybe';
    void lastChange
      .then(() => sending.mayQuit())
      .then((isYes) => {
        quitting = isYes ? 'yes' : 'no';
        if (isYes) app.quit();
      });
  });
}

function saveBeforeQuitting(): void {
  let isSaved = false;
  app.on('will-quit', (event) => {
    if (isSaved) return;
    event.preventDefault();
    void Promise.allSettled([engine.stop(stopLimit), previews.removeAll()]).then(() => {
      isSaved = true;
      app.quit();
    });
  });
}

closeChromiumNetwork();
registerWindowScheme();
if (!settings) {
  void reportAndQuit(reportPath);
} else if (app.requestSingleInstanceLock()) {
  if (TEST_HOOKS) {
    // Reached by the tests through Playwright's connection to this process, and by no window.
    Object.assign(globalThis, {
      setDemoServer: (account: string, isRunning: boolean) =>
        engine.request('setDemoServer', { account, isRunning }),
      testEngine: engine,
      testNotices,
      testMailNotices,
      testPrints,
    });
  }
  finishBeforeQuitting();
  saveBeforeQuitting();
  // On a Mac. The first one can come before the app is ready.
  app.on('open-url', (event, link) => {
    event.preventDefault();
    mailLinks.take(link);
  });
  void openApp(settings);
} else {
  // The copy that is open already brings its window forward.
  app.exit(0);
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
