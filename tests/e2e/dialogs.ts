/** Helpers for quitting, and for the dialogs of the system, in which a test cannot press a button. */
import type { ElectronApplication } from 'playwright/test';

/** In the main process: what dialogs of the system said, and what they are answered with. */
interface Dialogs {
  said: { message: string; detail: string; buttons: string[] }[];
  /** The button to press at once. A dialog waits for `press` while there is none. */
  answer: number | undefined;
  press(button: number): void;
}
declare global {
  var testDialogs: Dialogs;
}

/** From now on every dialog is answered with its first button. Otherwise the app would never end. */
export const answerDialogs = (app: ElectronApplication) =>
  app.evaluate(({ dialog }) => {
    const waiting: ((button: number) => void)[] = [];
    const dialogs: Dialogs = {
      said: [],
      answer: 0,
      press: (button) => waiting.shift()?.(button),
    };
    globalThis.testDialogs = dialogs;
    const showMessageBox = async (options: Electron.MessageBoxOptions) => {
      const { message, detail = '', buttons = [] } = options;
      dialogs.said.push({ message, detail, buttons });
      const { promise, resolve } = Promise.withResolvers<number>();
      if (dialogs.answer === undefined) waiting.push(resolve);
      else resolve(dialogs.answer);
      return { response: await promise, checkboxChecked: false };
    };
    Object.assign(dialog, { showMessageBox });
  });

/** From now on a dialog waits until the test presses a button. */
export const answerLater = (app: ElectronApplication) =>
  app.evaluate(() => {
    globalThis.testDialogs.answer = undefined;
  });

export const said = (app: ElectronApplication) => app.evaluate(() => globalThis.testDialogs.said);

export const press = (app: ElectronApplication, button: number) =>
  app.evaluate((_, button) => globalThis.testDialogs.press(button), button);

/** Quits as the user does. Resolves when the app has begun to. */
export const quit = (app: ElectronApplication) =>
  app.evaluate(({ app }) => setImmediate(() => app.quit()));

/** As the Mac does when it shuts down. */
export const shutDown = (app: ElectronApplication) =>
  app.evaluate(({ powerMonitor }) => {
    const event = { preventDefault: () => {} };
    setImmediate(() => powerMonitor.emit('shutdown', event));
  });
