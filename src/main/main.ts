import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, BrowserWindow, clipboard, dialog, Menu, utilityProcess } from 'electron';
import { eventChannels, pages, type SelfTestCalls } from '../shared/bridge.ts';
import { menuCommands } from '../shared/commands.ts';
import type { MailEvent } from '../shared/mail.ts';
import { product } from '../shared/product.ts';
import { type CheckId, type CheckResult, checkIds, formatReport } from '../shared/selfTest.ts';
import { Previews } from './attachments.ts';
import { answerCalls, answerMailCalls, selfTestArguments } from './calls.ts';
import { EngineClient } from './engineClient.ts';
import { macTools } from './macTools.ts';
import { menuTemplate } from './menu.ts';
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

/** Opens a page in its window, or brings that window forward. */
function openWindow(page: string, options: Electron.BrowserWindowConstructorOptions): void {
  const open = windows.get(page);
  if (open) {
    if (open.isMinimized()) open.restore();
    open.show();
    open.focus();
    return;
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
}

const openMainWindow = () =>
  openWindow(pages.main, {
    width: 1_100,
    height: 720,
    minWidth: 480,
    minHeight: 320,
    // Electron keeps the size and place of a window under its name.
    name: 'main',
    windowStatePersistence: true,
  });

const openSelfTest = () => openWindow(pages.selfTest, { width: 640, height: 520 });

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
  const sendCommand = (name: string) =>
    BrowserWindow.getFocusedWindow()?.webContents.send(eventChannels.onCommand, name);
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
  openMainWindow();
  app.on('activate', () => {
    if (!windows.has(pages.main)) openMainWindow();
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
