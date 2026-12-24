import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, BrowserWindow, clipboard, ipcMain, utilityProcess } from 'electron';
import { channels } from '../shared/bridge.ts';
import {
  type CheckId,
  type CheckResult,
  checkIds,
  formatReport,
  isCheckId,
} from '../shared/selfTest.ts';
import { EngineClient } from './engineClient.ts';
import { macTools } from './macTools.ts';
import {
  closeChromiumNetwork,
  protectWindows,
  registerWindowScheme,
  windowOrigin,
} from './security.ts';
import { runCheck, type SelfTestLimits } from './selfTest.ts';

declare const BUILD_VERSION: string;

const built = join(import.meta.dirname, '..');
const engine = new EngineClient(() =>
  utilityProcess.fork(join(built, 'engine', 'main.js'), [], { serviceName: 'MacMail engine' }),
);
const results = new Map<CheckId, CheckResult>();

async function check(id: CheckId, limits: SelfTestLimits): Promise<CheckResult> {
  const result = await runCheck(id, macTools(engine), limits);
  results.set(id, result);
  return result;
}

function finishedResults(): CheckResult[] {
  return checkIds.flatMap((id) => results.get(id) ?? []);
}

function openWindow(): void {
  const window = new BrowserWindow({
    width: 640,
    height: 520,
    show: false,
    webPreferences: {
      preload: join(built, 'preload', 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  window.once('ready-to-show', () => window.show());
  void window.loadURL(`${windowOrigin}/index.html`);
}

/** Runs the checks without a window and writes the results to a file, for the automated tests. */
async function writeReport(path: string): Promise<void> {
  await Promise.all(checkIds.map((id) => check(id, { notificationMs: 10_000, otherMs: 30_000 })));
  await writeFile(
    path,
    `${JSON.stringify({ version: BUILD_VERSION, results: finishedResults() }, null, 2)}\n`,
  );
}

closeChromiumNetwork();
registerWindowScheme();
const reportPath = app.commandLine.getSwitchValue('self-test-report');

void app.whenReady().then(async () => {
  if (reportPath) {
    try {
      await writeReport(reportPath);
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
    return;
  }
  protectWindows(join(built, 'renderer'));
  ipcMain.handle(channels.version, () => BUILD_VERSION);
  ipcMain.handle(channels.runCheck, (_, id: unknown) => {
    if (!isCheckId(id)) throw new Error('Unknown check');
    return check(id, { notificationMs: 45_000, otherMs: 60_000 });
  });
  ipcMain.handle(channels.copyResults, () =>
    clipboard.writeText(formatReport(BUILD_VERSION, finishedResults())),
  );
  openWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
