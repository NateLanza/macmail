import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  powerMonitor,
  utilityProcess,
} from 'electron';
import { eventChannels, pages, type SelfTestCalls } from '../shared/bridge.ts';
import { type ChosenCommand, menuCommands, textEdits } from '../shared/commands.ts';
import type { MailEvent } from '../shared/mail.ts';
import { product } from '../shared/product.ts';
import { type CheckId, type CheckResult, checkIds, formatReport } from '../shared/selfTest.ts';
import { Previews } from './attachments.ts';
import { answerCalls, answerMailCalls, editText, selfTestArguments } from './calls.ts';
import { EngineClient } from './engineClient.ts';
import { macTools } from './macTools.ts';
import { menuTemplate, showMenuState } from './menu.ts';
import { MessagePages } from './messagePages.ts';
import {
  closeChromiumNetwork,
  protectWindows,
  registerWindowScheme,
  windowOrigin,
} from './security.ts';
import { runCheck, type SelfTestLimits } from './selfTest.ts';

declare const BUILD_VERSION: string;
/** True only in builds for the whole-app tests, never in the packed app. */
declare const TEST_HOOKS: boolean;

/** How long the engine may take to save everything when the app quits, in milliseconds. */
const stopLimit = 4_500;

const built = join(import.meta.dirname, '..');
const reportPath = app.commandLine.getSwitchValue('self-test-report');
const engine = new EngineClient(startEngine, tellWindows);
const messages = new MessagePages();
const previews = new Previews(join(app.getPath('userData'), 'previews'));
const results = new Map<CheckId, CheckResult>();
/** The window of each page. There is one of each at most. */
const windows = new Map<string, BrowserWindow>();
/** Those that are being closed. It takes a moment until they are. */
const going = new WeakSet<BrowserWindow>();

function startEngine() {
  // The self-test needs no mail, so its engine gets no folder to keep any in.
  const demo = reportPath ? [] : [join(app.getPath('userData'), 'demo')];
  if (TEST_HOOKS && app.commandLine.hasSwitch('demo-servers-off')) demo.push('servers-off');
  return utilityProcess.fork(join(built, 'engine', 'main.js'), demo, {
    serviceName: 'MacMail engine',
    // An error that nobody expected could have words from a message in it.
    stdio: app.isPackaged ? 'ignore' : 'inherit',
  });
}

function tellWindows(event: MailEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(eventChannels.onMailEvent, event);
  }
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
): Promise<void> {
  const open = openPage(page);
  if (open) {
    if (open.isMinimized()) open.restore();
    open.show();
    open.focus();
    return;
  }
  const last = windows.get(page);
  if (last) {
    await once(last, 'closed');
    // Its name is free only a moment after it says that it is closed.
    await pause(50);
    return openWindow(page, options, prepare);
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
  window.once('close', () => going.add(window));
  // On a Mac a window can lose its page a while before it is closed.
  window.webContents.once('destroyed', () => going.add(window));
  window.once('closed', () => windows.delete(page));
  window.once('ready-to-show', () => window.show());
  prepare(window);
  // It fails only when the window is closed before its page is there.
  window.loadURL(`${windowOrigin}/${page}`).catch(() => {});
}

function openMainWindow(): void {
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
  void openWindow(pages.main, options, (window) => {
    window.webContents.on('before-input-event', (_, { type, key, control, meta, alt, shift }) => {
      // The page does not hear the keys that are pressed inside the frame of the message.
      const isInMessage = window.webContents.focusedFrame?.parent != null;
      const isPlain = !(control || meta || alt || shift);
      if (type === 'keyDown' && isPlain && isInMessage && ['Backspace', 'Delete'].includes(key)) {
        const command: ChosenCommand = { name: 'delete', isByShortcut: true };
        window.webContents.send(eventChannels.onCommand, command);
      }
    });
    window.once('closed', () =>
      showMenuState(Menu.getApplicationMenu(), { enabled: [], other: [] }),
    );
  });
}

const openSelfTest = () => void openWindow(pages.selfTest, { width: 640, height: 520 });

function sendCommand(name: string, isByShortcut: boolean): void {
  const window = BrowserWindow.getFocusedWindow();
  if (window && window === openPage(pages.main)) {
    window.webContents.send(eventChannels.onCommand, { name, isByShortcut });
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

async function openApp(): Promise<void> {
  // Previews are left over when the app did not end properly.
  await Promise.allSettled([app.whenReady(), previews.removeAll()]);
  protectWindows(join(built, 'renderer'), messages);
  answerMailCalls(engine, messages, previews);
  answerCalls<SelfTestCalls>(pages.selfTest, selfTestArguments, {
    version: async () => BUILD_VERSION,
    runCheck: (_, id) => check(id, { notificationMs: 45_000, otherMs: 60_000 }),
    copyResults: async () => clipboard.writeText(formatReport(BUILD_VERSION, finishedResults())),
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      menuTemplate(process.platform, menuCommands, {
        sendCommand,
        resetDemo,
        checkThisMac: openSelfTest,
      }),
    ),
  );
  engine.start();
  for (const event of ['resume', 'unlock-screen'] as const) {
    powerMonitor.on(event as 'resume', () => {
      // When it fails, the engine is about to start anew and connects by itself.
      engine.request('networkReturned', null).catch(() => {});
    });
  }
  openMainWindow();
  app.on('activate', () => {
    if (!openPage(pages.main)) openMainWindow();
  });
  app.on('second-instance', openMainWindow);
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
if (reportPath) {
  void reportAndQuit(reportPath);
} else if (app.requestSingleInstanceLock()) {
  if (TEST_HOOKS) {
    // Reached by the tests through Playwright's connection to this process, and by no window.
    Object.assign(globalThis, {
      setDemoServer: (account: string, isRunning: boolean) =>
        engine.request('setDemoServer', { account, isRunning }),
    });
  }
  saveBeforeQuitting();
  void openApp();
} else {
  // The copy that is open already brings its window forward.
  app.exit(0);
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
