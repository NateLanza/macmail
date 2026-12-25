import { create } from 'zustand';
import type { AccountCheckLine, AccountCheckReport } from '../shared/accountCheck.ts';
import type { SettingsBridge } from '../shared/bridge.ts';
import type { CallFailure } from '../shared/callError.ts';
import type {
  AccountDetails,
  ListedAccount,
  NewAccount,
  SettingsChange,
  SettingsView,
  SignInProblem,
} from '../shared/settings.ts';
import type { Signatures } from '../shared/signatures.ts';
import { oneAtATime } from './mailWindow.ts';

export const sections = {
  accounts: 'Accounts',
  checking: 'Checking Mail',
  reading: 'Reading',
  composing: 'Composing',
  signatures: 'Signatures',
  pasting: 'Pasting',
  notifications: 'Notifications',
} as const;
export type Section = keyof typeof sections;

/** What the section with the accounts shows. */
export type AccountPage =
  | { kind: 'list' }
  | { kind: 'add' }
  | { kind: 'change'; id: string; isAtPassword: boolean }
  | { kind: 'check'; id: string };

export interface Check {
  account: string;
  /** Those that have ended. */
  lines: readonly AccountCheckLine[];
  /** Undefined while the check runs, and when it ended without a report. */
  report: AccountCheckReport | undefined;
  /** Why there is no report. */
  failure: string;
  isRunning: boolean;
  isStopping: boolean;
}

interface State {
  /** Undefined until it has been read. */
  view: SettingsView | undefined;
  /** Undefined until they have been read. */
  signatures: Signatures | undefined;
  /** Whether the system gives them to this app. Undefined until it has said so. */
  opensMailLinks: boolean | undefined;
  section: Section;
  /** A new object for each time that it is opened. */
  page: AccountPage;
  /** Something that the user asked for did not work. */
  problem: string;
  check: Check | undefined;
  /** The account that the user is asked about before it is removed. */
  removing: { account: ListedAccount; isBusy: boolean; error: string } | undefined;
}

export type SettingsStore = ReturnType<typeof createSettingsWindow>;

/** All that the settings window knows and does, apart from drawing it. */
export function createSettingsWindow(macmail: SettingsBridge) {
  const use = create<State>()(() => ({
    view: undefined,
    signatures: undefined,
    opensMailLinks: undefined,
    section: 'accounts',
    page: { kind: 'list' },
    problem: '',
    check: undefined,
    removing: undefined,
  }));
  const { getState: get, setState: set } = use;
  /** Changes on their way. What is read meanwhile can be older than what the window shows. */
  let unsaved = 0;

  const tell = (failure: unknown) => set({ problem: (failure as CallFailure).message });

  const load = oneAtATime(async () => {
    try {
      const view = await macmail.settings();
      if (unsaved > 0) return;
      // The same object while nothing in it has changed, so that the sample is not drawn anew.
      const settings = get().view?.settings;
      const isSame = JSON.stringify(settings) === JSON.stringify(view.settings);
      set({ view: { ...view, settings: isSame && settings ? settings : view.settings } });
    } catch (failure) {
      tell(failure);
    }
  });

  /** Shows it at once, and goes back to what is saved when it cannot be saved. */
  async function save(shown: SettingsView['settings'], work: () => Promise<void>): Promise<void> {
    set(({ view }) => ({ view: view && { ...view, settings: shown }, problem: '' }));
    unsaved += 1;
    try {
      await work();
    } catch (failure) {
      tell(failure);
    } finally {
      unsaved -= 1;
    }
    await load();
  }

  async function change({ pasting, ...others }: SettingsChange): Promise<void> {
    const { view } = get();
    if (!view) return;
    const { settings } = view;
    const shown = { ...settings, ...others, pasting: { ...settings.pasting, ...pasting } };
    await save(shown, () => macmail.changeSettings({ ...others, ...(pasting ? { pasting } : {}) }));
  }

  async function resetPasting(): Promise<void> {
    const { view } = get();
    if (view) await save(view.settings, macmail.resetPasting);
  }

  const goTo = (section: Section) => set({ section, problem: '' });
  const open = (page: AccountPage) => set({ section: 'accounts', page, problem: '' });

  /** Resolves with what went wrong. The list is shown when nothing did. */
  async function saveAccount(work: () => Promise<SignInProblem[]>): Promise<SignInProblem[]> {
    const { page } = get();
    set({ problem: '' });
    try {
      const problems = await work();
      if (problems.length > 0) return problems;
      await load();
      // The user can have gone elsewhere meanwhile.
      if (get().page === page) set({ page: { kind: 'list' } });
    } catch (failure) {
      if (get().page === page) tell(failure);
    }
    return [];
  }

  async function answerRemoval(isYes: boolean): Promise<void> {
    const { removing } = get();
    if (!removing || removing.isBusy) return;
    set({ removing: isYes ? { ...removing, isBusy: true, error: '' } : undefined });
    if (!isYes) return;
    try {
      await macmail.removeAccount(removing.account.id);
      await load();
      set({ removing: undefined });
    } catch (failure) {
      set({ removing: { ...removing, error: (failure as CallFailure).message } });
    }
  }

  /** While a check runs, it is the one that is shown. */
  function openCheck(id: string): void {
    const { check } = get();
    if (check?.isRunning) open({ kind: 'check', id: check.account });
    else {
      set({ check: undefined });
      open({ kind: 'check', id });
    }
  }

  async function runCheck(account: string): Promise<void> {
    const start = { account, lines: [], report: undefined, failure: '', isStopping: false };
    set({ check: { ...start, isRunning: true } });
    const end = (result: Partial<Check>) =>
      set(({ check }) => ({ check: check && { ...check, ...result, isRunning: false } }));
    try {
      const report = await macmail.checkAccount(account);
      end({ report, lines: report.lines });
    } catch (failure) {
      end({ failure: (failure as CallFailure).message });
    }
  }

  function stopCheck(): void {
    set(({ check }) => ({ check: check && { ...check, isStopping: true } }));
    macmail.stopAccountCheck().catch(tell);
  }

  /** Resolves with whether they are saved. */
  function saveSignatures(signatures: Signatures): Promise<boolean> {
    return did(async () => {
      await macmail.changeSignatures(signatures);
      set({ signatures });
    });
  }

  const askAboutMailLinks = (ask: () => Promise<boolean>) =>
    did(async () => set({ opensMailLinks: await ask() }));

  /** Whether it was done, and not cancelled. */
  async function did(work: () => Promise<unknown>): Promise<boolean> {
    set({ problem: '' });
    try {
      return (await work()) !== false;
    } catch (failure) {
      tell(failure);
      return false;
    }
  }

  let edit: ((edit: 'undo' | 'redo') => void) | undefined;
  macmail.onSettingsEvent((event) => {
    if (event.type === 'edit') {
      edit?.(event.edit);
      return;
    }
    void load().then(() => {
      if (event.type !== 'ask-password') return;
      const isOwn = get().view?.accounts.some(({ id, own }) => id === event.account && own);
      open(isOwn ? { kind: 'change', id: event.account, isAtPassword: true } : { kind: 'list' });
    });
  });
  macmail.onCheckLine((line) =>
    set(({ check }) => ({
      check: check?.isRunning ? { ...check, lines: [...check.lines, line] } : check,
    })),
  );
  void load();
  macmail.signatures().then((signatures) => set({ signatures }), tell);

  return {
    use,
    goTo,
    open,
    change,
    resetPasting,
    saveSignatures,
    lookAtMailLinks: () => askAboutMailLinks(macmail.opensMailLinks),
    takeMailLinks: () => askAboutMailLinks(macmail.takeMailLinks),
    /** Whoever has a text with an undo of its own listens until the function is called. */
    onEdit: (listener: typeof edit) => {
      edit = listener;
      return () => {
        edit = undefined;
      };
    },
    addAccount: (account: NewAccount, password: string) =>
      saveAccount(() => macmail.addAccount(account, password)),
    changeAccount: (id: string, details: AccountDetails, password: string | null) =>
      saveAccount(() => macmail.changeAccount(id, details, password)),
    askToRemove: (account: ListedAccount) =>
      set({ removing: { account, isBusy: false, error: '' } }),
    answerRemoval,
    openCheck,
    runCheck,
    stopCheck,
    copyReport: () => did(macmail.copyReport),
    saveClipboard: () => did(macmail.saveClipboard),
  };
}
