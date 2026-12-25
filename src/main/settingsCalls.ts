import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, type BrowserWindow, clipboard, dialog } from 'electron';
import { type AccountCheckReport, formatAccountReport } from '../shared/accountCheck.ts';
import { pages, type SettingsCalls } from '../shared/bridge.ts';
import { CallError } from '../shared/callError.ts';
import type { EngineSettings, EngineSetup } from '../shared/engineCalls.ts';
import {
  type ListedAccount,
  mostPictureSenders,
  type Settings,
  type SettingsChange,
  type SettingsView,
} from '../shared/settings.ts';
import { accentColor, answerCalls, settingsArguments } from './calls.ts';
import type { EngineClient } from './engineClient.ts';
import { alreadyThere, defaultSettings, type SettingsFile } from './settingsFile.ts';

const mailScheme = 'mailto';

interface Options {
  engine: EngineClient;
  file: SettingsFile;
  /** The accounts or their names are different now. */
  onAccounts(): void;
  /** Something that the settings window shows is different now. */
  onChanged(): void;
  /**
   * For a change after which the app shows the demo instead of the user's own accounts, or the other
   * way round. Makes the change, and then shows them. Rejects when it cannot be made now.
   */
  showOtherAccounts<T>(change: () => T | Promise<T>): Promise<T>;
}

/** What a new engine process is told. This is the only way for a password out of the main process. */
export async function engineSetup(
  file: SettingsFile,
  userData: string,
): Promise<Omit<EngineSetup, 'openDrafts'>> {
  const { showsDemo } = file.settings;
  const accounts = showsDemo
    ? null
    : await Promise.all(
        file.accounts.map(async (one) => ({ ...one, password: await file.password(one.id) })),
      );
  return {
    directory: join(userData, showsDemo ? 'demo' : 'mail'),
    accounts,
    settings: engineSettings(file.settings),
  };
}

const engineSettings = (settings: Settings): EngineSettings => {
  const { checkEvery, allowsDeletingForever, loadsPictures = false, picturesFrom = [] } = settings;
  return { checkEvery, allowsDeletingForever, loadsPictures, picturesFrom };
};

/** Answers the settings window. Gives back what the main window does with the same settings. */
export function answerSettingsCalls(options: Options): {
  change(change: SettingsChange): Promise<void>;
  allowPicturesFrom(address: string): Promise<void>;
} {
  const { engine, file, onAccounts, onChanged, showOtherAccounts } = options;
  let report: AccountCheckReport | undefined;

  /** The engine of the demo must not hear of the user's own accounts. */
  const ownAccount = (id: string) => {
    const account = file.accounts.find((one) => one.id === id);
    if (!account || file.settings.showsDemo) {
      throw new CallError('no-such-account', 'There is no such account.');
    }
    return account;
  };

  /** When it cannot be told now, the next process is told in its setup. */
  const giveToEngine = async (id: string) => {
    const account = file.accounts.find((one) => one.id === id);
    if (!account) return;
    const password = await file.password(id);
    await engine.request('saveAccount', { ...account, password }).catch(() => {});
  };

  const view = async (): Promise<SettingsView> => {
    const { settings, accounts: own } = file;
    const running = await engine.request('accounts', null).catch(() => []);
    const offline = { state: 'offline', reason: 'Mail is not available right now.' } as const;
    const accounts: ListedAccount[] = settings.showsDemo
      ? running.map((one) => ({ ...one, own: null }))
      : own.map((account) => {
          const { id, name, address } = account;
          const status = running.find((one) => one.id === id)?.status ?? offline;
          return { id, name, address, status, own: account };
        });
    return { settings, accounts, ownCount: own.length };
  };

  const change = async (change: SettingsChange) => {
    const { showsDemo = file.settings.showsDemo } = change;
    if (showsDemo !== file.settings.showsDemo) {
      await showOtherAccounts(() => file.change(change));
    } else {
      file.change(change);
      // The same as in `giveToEngine`.
      await engine.request('changeSettings', engineSettings(file.settings)).catch(() => {});
    }
    onChanged();
  };

  const allowPicturesFrom = async (address: string) => {
    const others = file.settings.picturesFrom ?? [];
    const sender = address.toLowerCase();
    if (others.includes(sender)) return;
    if (others.length >= mostPictureSenders) {
      throw new CallError('failed', 'There are too many senders already. Remove some in Settings.');
    }
    await change({ picturesFrom: [...others, sender] });
  };

  answerCalls<SettingsCalls>(pages.settings, settingsArguments, {
    settings: view,
    changeSettings: (_, wanted) => change(wanted),
    resetPasting: async () => {
      file.change({ pasting: defaultSettings.pasting });
      onChanged();
    },
    signatures: async () => file.signatures,
    changeSignatures: async (_, signatures) => {
      file.changeSignatures(signatures);
      onChanged();
    },
    opensMailLinks: async () => app.isDefaultProtocolClient(mailScheme),
    takeMailLinks: async () => {
      app.setAsDefaultProtocolClient(mailScheme);
      return app.isDefaultProtocolClient(mailScheme);
    },
    addAccount: async (_, account, password) => {
      await file.assertSafe();
      if (file.has(account.address)) throw alreadyThere();
      const problems = await engine.request('trySignIn', { ...account, password });
      if (problems.length > 0) return problems;
      const add = () => file.addAccount(account, password);
      if (file.settings.showsDemo) await showOtherAccounts(add);
      else {
        await giveToEngine(await add());
        onAccounts();
      }
      return [];
    },
    changeAccount: async (_, id, details, password) => {
      const before = ownAccount(id);
      if (password !== null) await file.assertSafe();
      const servers = ({ incoming, outgoing }: typeof details) =>
        JSON.stringify([incoming, outgoing]);
      if (password !== null || servers(before) !== servers(details)) {
        const wanted = password ?? (await file.password(id));
        const { kind, address } = before;
        const account = { kind, address, ...details, password: wanted };
        const problems = await engine.request('trySignIn', account);
        if (problems.length > 0) return problems;
      }
      await file.changeAccount(ownAccount(id).id, details, password);
      await giveToEngine(id);
      onAccounts();
      return [];
    },
    removeAccount: async (_, id) => {
      ownAccount(id);
      await engine.request('removeAccount', { account: id });
      try {
        file.removeAccount(id);
      } catch (error) {
        // It is still in the file, so it goes on, and its mail is downloaded again.
        await giveToEngine(id);
        throw error;
      } finally {
        onAccounts();
      }
    },
    checkAccount: async (_, id) => {
      report = await engine.request('checkAccount', { account: id });
      return report;
    },
    stopAccountCheck: async () => {
      await engine.request('stopAccountCheck', null);
    },
    copyReport: async () => {
      if (report) await clipboard.writeText(formatAccountReport(report));
    },
    saveClipboard: (window) => saveClipboard(window),
    accent: async () => accentColor(),
  });
  return { change, allowPicturesFrom };
}

/** For test samples of what other programs put on the clipboard. */
async function saveClipboard(window: BrowserWindow): Promise<boolean> {
  // Before the dialog, in which the user can copy something else.
  const items = await clipboard.read();
  const read = async (type: string) => {
    const item = items.find(({ types }) => types.includes(type));
    const content = await item?.getType(type);
    return content instanceof Blob ? content.text() : '';
  };
  const sample = {
    html: await read('text/html'),
    text: await read('text/plain'),
    otherTypes: items
      .flatMap(({ types }) => types)
      .filter((type) => !['text/html', 'text/plain'].includes(type)),
  };
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    defaultPath: 'Clipboard sample.json',
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled || !filePath) return false;
  try {
    await writeFile(filePath, `${JSON.stringify(sample, null, 2)}\n`);
  } catch {
    throw new CallError('failed', 'The sample could not be saved there.');
  }
  return true;
}
