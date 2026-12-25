import { beforeEach, expect, test, vi } from 'vitest';
import type { AccountCheckLine, AccountCheckReport } from '../shared/accountCheck.ts';
import type { SettingsBridge } from '../shared/bridge.ts';
import type {
  ListedAccount,
  NewAccount,
  OwnAccount,
  SettingsEvent,
  SettingsView,
  SignInProblem,
} from '../shared/settings.ts';
import { noSignatures } from '../shared/signatures.ts';
import { createSettingsWindow, type SettingsStore } from './settingsWindow.ts';

const server = { host: '127.0.0.1', port: 1, encryption: 'none' } as const;
const kim: OwnAccount = {
  ...{ id: 'kim', kind: 'other', name: 'Work', senderName: '', address: 'kim@example.com' },
  ...{ incoming: server, outgoing: server },
};
const { id: _, ...details } = kim;
const listed: ListedAccount = { ...kim, status: { state: 'up-to-date' }, own: kim };
const demo: ListedAccount = { ...listed, id: 'demo', own: null };

let view: SettingsView;
let tell: (event: SettingsEvent) => void;
let tellLine: (line: AccountCheckLine) => void;
let settings: SettingsStore;
const calls = {
  settings: vi.fn(async () => structuredClone(view)),
  changeSettings: vi.fn(async () => {}),
  resetPasting: vi.fn(async () => {}),
  signatures: vi.fn(async () => noSignatures),
  addAccount: vi.fn(async (): Promise<SignInProblem[]> => []),
  changeAccount: vi.fn(async (): Promise<SignInProblem[]> => []),
  removeAccount: vi.fn(async () => {}),
  checkAccount: vi.fn(),
  stopAccountCheck: vi.fn(async () => {}),
  copyReport: vi.fn(async () => {}),
  saveClipboard: vi.fn(async () => false),
  onSettingsEvent: (listener: typeof tell) => {
    tell = listener;
    return () => {};
  },
  onCheckLine: (listener: typeof tellLine) => {
    tellLine = listener;
    return () => {};
  },
};
const state = () => settings.use.getState();
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(async () => {
  vi.clearAllMocks();
  view = {
    settings: {
      ...{ showsDemo: false, checkEvery: 30, undoSending: 10, allowsDeletingForever: false },
      pasting: { links: true, bold: false } as SettingsView['settings']['pasting'],
    },
    accounts: [listed, demo],
    ownCount: 1,
  };
  settings = createSettingsWindow(calls as unknown as SettingsBridge);
  await settle();
});

test('a change is shown at once, and taken back when it was not saved', async () => {
  let refuse: (failure: unknown) => void = () => {};
  calls.changeSettings.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        refuse = reject;
      }),
  );
  const done = settings.change({ pasting: { bold: true } });
  expect(calls.changeSettings).toHaveBeenCalledWith({ pasting: { bold: true } });
  expect(state().view?.settings.pasting).toEqual({ links: true, bold: true });
  // Read before the change arrived.
  tell({ type: 'changed' });
  await settle();
  expect(state().view?.settings.pasting.bold).toBe(true);
  refuse({ code: 'settings-not-saved', message: 'Not saved.' });
  await done;
  expect(state()).toMatchObject({ problem: 'Not saved.' });
  expect(state().view?.settings.pasting.bold).toBe(false);
  settings.goTo('composing');
  expect(state().problem).toBe('');
});

test('a changed state of an account leaves the settings the same object', async () => {
  const before = state().view?.settings;
  view.accounts = [{ ...listed, status: { state: 'checking' } }];
  tell({ type: 'changed' });
  await settle();
  expect(state().view?.accounts[0]?.status.state).toBe('checking');
  expect(state().view?.settings).toBe(before);
});

test('the main window can ask for the password of an account that is the own', async () => {
  settings.goTo('pasting');
  tell({ type: 'ask-password', account: 'kim' });
  await settle();
  const page = { kind: 'change', id: 'kim', isAtPassword: true };
  expect(state()).toMatchObject({ section: 'accounts', page });
  for (const account of ['demo', 'gone']) {
    tell({ type: 'ask-password', account });
    await settle();
    expect(state().page).toEqual({ kind: 'list' });
  }
});

test('the form stays while a server refuses, and the list follows when it worked', async () => {
  const account: NewAccount = details;
  settings.open({ kind: 'add' });
  const problem = { server: 'incoming', kind: 'wrong-password', message: 'No.' } as const;
  calls.addAccount.mockResolvedValueOnce([problem]);
  expect(await settings.addAccount(account, 'x')).toEqual([problem]);
  expect(state().page.kind).toBe('add');
  calls.addAccount.mockRejectedValueOnce({ code: 'account-exists', message: 'It is there.' });
  expect(await settings.addAccount(account, 'x')).toEqual([]);
  expect(state()).toMatchObject({ page: { kind: 'add' }, problem: 'It is there.' });
  await settings.addAccount(account, 'x');
  expect(state()).toMatchObject({ page: { kind: 'list' }, problem: '' });
});

test('an answer that comes late does not take the user away from another page', async () => {
  settings.open({ kind: 'add' });
  let answer: (problems: SignInProblem[]) => void = () => {};
  calls.addAccount.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const done = settings.addAccount(details, 'x');
  settings.open({ kind: 'check', id: 'kim' });
  answer([]);
  await done;
  expect(state().page).toEqual({ kind: 'check', id: 'kim' });
});

test('an account is removed after a yes, and a refusal is said in the question', async () => {
  settings.askToRemove(listed);
  await settings.answerRemoval(false);
  expect(state().removing).toBe(undefined);
  expect(calls.removeAccount).not.toHaveBeenCalled();

  settings.askToRemove(listed);
  calls.removeAccount.mockRejectedValueOnce({ code: 'unsent-messages', message: 'Unsent.' });
  const refused = settings.answerRemoval(true);
  // Nothing can call it back any more.
  void settings.answerRemoval(false);
  expect(state().removing).toMatchObject({ isBusy: true });
  await refused;
  expect(state().removing).toMatchObject({ isBusy: false, error: 'Unsent.' });
  await settings.answerRemoval(true);
  expect(calls.removeAccount).toHaveBeenLastCalledWith('kim');
  expect(state().removing).toBe(undefined);
});

test('one check runs at a time, and its lines come one after the other', async () => {
  let end: (report: AccountCheckReport) => void = () => {};
  calls.checkAccount.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        end = resolve;
      }),
  );
  const line = { step: 'sending', result: 'passed', detail: '', milliseconds: 1 } as const;
  settings.openCheck('kim');
  expect(calls.checkAccount).not.toHaveBeenCalled();
  const done = settings.runCheck('kim');
  tellLine(line);
  expect(state().check).toMatchObject({ isRunning: true, lines: [line] });
  settings.openCheck('demo');
  expect(state().page).toEqual({ kind: 'check', id: 'kim' });
  settings.stopCheck();
  expect(calls.stopAccountCheck).toHaveBeenCalledOnce();
  expect(state().check?.isStopping).toBe(true);
  end({ version: '1', kind: 'other', lines: [line], left: 'Nothing.' });
  await done;
  expect(state().check).toMatchObject({ isRunning: false, report: { left: 'Nothing.' } });

  settings.openCheck('demo');
  expect(state().check).toBe(undefined);
  calls.checkAccount.mockRejectedValueOnce({ code: 'engine-stopped', message: 'Stopped.' });
  await settings.runCheck('demo');
  expect(state().check).toMatchObject({ isRunning: false, failure: 'Stopped.' });
});

test('a dialog that was cancelled saved nothing', async () => {
  expect(await settings.saveClipboard()).toBe(false);
  calls.saveClipboard.mockResolvedValueOnce(true);
  expect(await settings.saveClipboard()).toBe(true);
  expect(await settings.copyReport()).toBe(true);
  calls.copyReport.mockRejectedValueOnce({ code: 'failed', message: 'No.' });
  expect(await settings.copyReport()).toBe(false);
  expect(state().problem).toBe('No.');
});
