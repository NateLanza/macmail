import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  type Notification,
  powerMonitor,
  utilityProcess,
} from 'electron';
import { eventChannels, pages, type SelfTestCalls } from '../shared/bridge.ts';
import { type ChosenCommand, menuCommands, textEdits } from '../shared/commands.ts';
import type { MailEvent } from '../shared/mail.ts';
import { product } from '../shared/product.ts';
import { type CheckId, type CheckResult, checkIds, formatReport } from '../shared/selfTest.ts';
import type { SettingsEvent } from '../shared/settings.ts';
import { Previews } from './attachments.ts';
import { answerCalls, answerMailCalls, editText, selfTestArguments } from './calls.ts';
import { EngineClient } from './engineClient.ts';
import { macTools } from './macTools.ts';
import { demoServersItem, menuTemplate, showDemoItems, showMenuState } from './menu.ts';
import { MessagePages } from './messagePages.ts';
import {
  closeChromiumNetwork,
  protectWindows,
  registerWindowScheme,
  windowOrigin,
} from './security.ts';
import { runCheck, type SelfTestLimits } from './selfTest.ts';
import { Sending } from './sending.ts';
import { answerSettingsCalls, engineSetup } from './settingsCalls.ts';
import { SettingsFile } from './settingsFile.ts';
import { vault } from './vault.ts';
import * as writing from './writingWindows.ts';

declare const BUILD_VERSION: string;
/** True only in builds for the whole-app tests, never in the packed app. */
declare const TEST_HOOKS: boolean;

/** How long the engine may take to save everything when the app quits, in milliseconds. */
const stopLimit = 4_500;

const built = join(import.meta.dirname, '..');
const reportPath = app.commandLine.getSwitchValue('self-test-report');
const userData = app.getPath('userData');
// The self-test needs no accounts, and must not touch the file of a user who has some.
const settings = reportPath ? undefined : new SettingsFile(userData, vault);
const engine = new EngineClient(startEngine, tellWindows, {
  ...(settings && { setup: () => engineSetup(settings, userData) }),
  onChecked: (line) =>
    windows.get(pages.settings)?.webContents.send(eventChannels.onCheckLine, line),
  onOutbox: (event) => sending.heard(event),
  onAlert: (alert, message) => {
    const notice = sending.alert(alert, message);
    if (TEST_HOOKS) testNotices.push(notice);
  },
});
const sending = new Sending({
  engine,
  mainWindow: () => windows.get(pages.main),
  openMainWindow,
});
/** Every notification that was shown, for the tests. */
const testNotices: Notification[] = [];
const messages = new MessagePages();
const previews = new Previews(join(userData, 'previews'));
const results = new Map<CheckId, CheckResult>();
/** The window of each page. There is one of each at most. */
const windows = new Map<string, BrowserWindow>();

function startEngine() {
  const hooks = TEST_HOOKS && app.commandLine.hasSwitch('demo-servers-off') ? ['servers-off'] : [];
  return utilityProcess.fork(join(built, 'engine', 'main.js'), hooks, {
    serviceName: 'MacMail engine',
    // An error that nobody expected could have words from a message in it.
    stdio: app.isPackaged ? 'ignore' : 'inherit',
  });
}

function tellWindows(event: MailEvent): void {
  if (event.type === 'everything-changed' && !event.sameIds) sending.forgetIds();
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(eventChannels.onMailEvent, event);
  }
  if (event.type === 'status' || event.type === 'everything-changed') {
    tellSettings({ type: 'changed' });
  }
}

function tellSettings(event: SettingsEvent): void {
  windows.get(pages.settings)?.webContents.send(eventChannels.onSettingsEvent, event);
}

async function check(id: CheckId, limits: SelfTestLimits): Promise<CheckResult> {
  const result = await runCheck(id, macTools(engine), limits);
  results.set(id, result);
  return result;
}

function finishedResults(): CheckResult[] {
  return checkIds.flatMap((id) => results.get(id) ?? []);
}

/** Opens a page in a window. Undefined when it has one, which comes forward. */
function openWindow(
  page: string,
  options: Electron.BrowserWindowConstructorOptions,
): BrowserWindow | undefined {
  const open = windows.get(page);
  if (open) {
    if (open.isMinimized()) open.restore();
    open.show();
    open.focus();
    return undefined;
  }
  const window = new BrowserWindow({
    ...options,
    show: false,
    webPreferences: {
      preload: join(built, 'preload', 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  windows.set(page, window);
  window.once('closed', () => windows.delete(page));
  window.once('ready-to-show', () => window.show());
  // It fails only when the window is closed before its page is there.
  window.loadURL(`${windowOrigin}/${page}`).catch(() => {});
  return window;
}

function openMainWindow(): void {
  const window = openWindow(pages.main, {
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
  });
  window?.webContents.on('before-input-event', (_, { type, key, control, meta, alt, shift }) => {
    // The page does not hear the keys that are pressed inside the frame of the message.
    const isInMessage = window.webContents.focusedFrame?.parent != null;
    const isPlain = !(control || meta || alt || shift);
    if (type === 'keyDown' && isPlain && isInMessage && ['Backspace', 'Delete'].includes(key)) {
      const command: ChosenCommand = { name: 'delete', isByShortcut: true };
      window.webContents.send(eventChannels.onCommand, command);
    }
  });
  window?.once('closed', () =>
    showMenuState(Menu.getApplicationMenu(), { enabled: [], other: [] }),
  );
}

/** Goes to the password of an account when one is given. */
function openSettings(account: string | null = null): void {
  const window = openWindow(pages.settings, {
    width: 700,
    height: 520,
    useContentSize: true,
    minWidth: 620,
    minHeight: 420,
    fullscreenable: false,
  });
  const ask = () => {
    if (account !== null) tellSettings({ type: 'ask-password', account });
  };
  // A page that has loaded listens already.
  if (window) window.webContents.once('did-finish-load', ask);
  else ask();
  window?.once('closed', () => {
    engine.request('stopAccountCheck', null).catch(() => {});
  });
}

const openSelfTest = () => void openWindow(pages.selfTest, { width: 640, height: 520 });

/** These are about all messages that are sent, also while the user writes the next one. */
const fromAnywhere = ['undo-send', 'outbox'];

function sendCommand(name: string, isByShortcut: boolean): void {
  const window = BrowserWindow.getFocusedWindow();
  const main = windows.get(pages.main);
  if (main && (window === main || fromAnywhere.includes(name))) {
    if (window !== main) openMainWindow();
    main.webContents.send(eventChannels.onCommand, { name, isByShortcut });
    return;
  }
  const edit = textEdits.find((one) => one === name);
  if (window && edit) editText(window.webContents, edit);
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
async function showOtherAccounts(isDemo: boolean): Promise<void> {
  await sending.finishBeforeChange(isDemo);
  showDemoItems(Menu.getApplicationMenu(), isDemo);
  await engine.replace(stopLimit);
}

async function openApp(settings: SettingsFile): Promise<void> {
  // Previews are left over when the app did not end properly.
  await Promise.allSettled([app.whenReady(), previews.removeAll()]);
  protectWindows(join(built, 'renderer'), messages);
  answerMailCalls(engine, messages, previews, openSettings);
  sending.answerCalls();
  answerSettingsCalls({
    engine,
    file: settings,
    onAccounts: () => tellWindows({ type: 'everything-changed', sameIds: true }),
    onChanged: () => tellSettings({ type: 'changed' }),
    onOtherAccounts: () => showOtherAccounts(settings.settings.showsDemo),
  });
  answerCalls<SelfTestCalls>(pages.selfTest, selfTestArguments, {
    version: async () => BUILD_VERSION,
    runCheck: (_, id) => check(id, { notificationMs: 45_000, otherMs: 60_000 }),
    copyResults: async () => clipboard.writeText(formatReport(BUILD_VERSION, finishedResults())),
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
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
    ),
  );
  showDemoItems(Menu.getApplicationMenu(), settings.settings.showsDemo);
  engine.start();
  for (const event of ['resume', 'unlock-screen'] as const) {
    powerMonitor.on(event as 'resume', () => {
      // When it fails, the engine is about to start anew and connects by itself.
      engine.request('networkReturned', null).catch(() => {});
    });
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
  if (settings.problem) {
    void dialog.showMessageBox({
      type: 'warning',
      message: product.name,
      detail: settings.problem,
    });
  }
  app.on('activate', () => {
    if (!windows.has(pages.main)) openMainWindow();
  });
  app.on('second-instance', openMainWindow);
}

/** Nothing that is being sent is broken off, and the user hears what is not sent yet. */
function finishBeforeQuitting(): void {
  let state: 'open' | 'asking' | 'quitting' = 'open';
  app.on('before-quit', (event) => {
    if (state === 'quitting') return;
    event.preventDefault();
    if (state === 'asking') return;
    state = 'asking';
    void sending.mayQuit().then((isYes) => {
      state = isYes ? 'quitting' : 'open';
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
      testOpenedDrafts: writing.opened,
    });
  }
  finishBeforeQuitting();
  saveBeforeQuitting();
  void openApp(settings);
} else {
  // The copy that is open already brings its window forward.
  app.exit(0);
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
