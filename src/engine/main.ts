import { CallError, describeFailure } from '../shared/callError.ts';
import type {
  EngineMethod,
  EngineNotice,
  EngineReply,
  EngineRequest,
  EngineRequests,
  EngineSettings,
  EngineSetup,
} from '../shared/engineCalls.ts';
import type { MailEvent } from '../shared/mail.ts';
import { AccountCheck } from './accountCheck.ts';
import { checkDisk } from './checkDisk.ts';
import { realClock } from './clock.ts';
import { Demo } from './demo.ts';
import type { MailEngine } from './mailEngine.ts';
import { OwnAccounts, toSettings } from './ownAccounts.ts';
import { readAttachments, readMessage, readSource } from './readableMessage.ts';
import { findSignInProblems } from './signInCheck.ts';

declare const BUILD_VERSION: string;
/** True only in builds for the whole-app tests. */
declare const TEST_HOOKS: boolean;

const areServersOn = !(TEST_HOOKS && process.argv.includes('servers-off'));

const tell = (event: MailEvent) => process.parentPort.postMessage({ event } satisfies EngineNotice);

function listen(engine: MailEngine): void {
  engine.on('changed', (event) => tell({ type: 'changed', ...event }));
  engine.on('status', (event) => tell({ type: 'status', ...event }));
  engine.on('change-failed', (event) => tell({ type: 'change-failed', ...event }));
  engine.outbox.drafts.on('changed', (event) => tell({ type: 'draft', ...event }));
}

/** What this process was told in the beginning. For the self-test that never comes. */
let begin: (setup: EngineSetup) => void = () => {};
const begun = new Promise<EngineSetup>((resolve) => {
  begin = resolve;
});
let hasBegun = false;
let settings: EngineSettings;
let check: AccountCheck | undefined;

function apply(engine: MailEngine, isDemo: boolean): void {
  engine.checkEvery = settings.checkEvery * 1_000;
  engine.allowsDeletingForever = isDemo || settings.allowsDeletingForever;
}

async function start(isNew = false): Promise<Demo | OwnAccounts> {
  const { directory, accounts } = await begun;
  const onEngine = (engine: MailEngine) => {
    listen(engine);
    apply(engine, !accounts);
  };
  try {
    if (accounts) return new OwnAccounts({ directory, accounts, onEngine });
    return await Demo.start({ directory, onEngine, isNew, areServersOn: areServersOn || isNew });
  } catch {
    // Without accounts nothing works. The next call from a window starts this process again.
    process.exit(1);
  }
}

let mail = start();

const engine = async () => (await mail).engine;
const drafts = async () => (await engine()).outbox.drafts;

async function ownAccounts(): Promise<OwnAccounts> {
  const running = await mail;
  if (running instanceof OwnAccounts) return running;
  throw new Error('The accounts of the user are not shown');
}

type Handlers = {
  [M in EngineMethod]?: (
    params: EngineRequests[M]['params'],
  ) => EngineRequests[M]['result'] | Promise<EngineRequests[M]['result']>;
};

const handlers: Handlers = {
  checkDisk: ({ directory }) => checkDisk(directory),
  begin: async (setup) => {
    settings = setup.settings;
    hasBegun = true;
    begin(setup);
    await mail;
    return null;
  },
  changeSettings: async (changed) => {
    settings = changed;
    const running = await mail;
    apply(running.engine, running instanceof Demo);
    return null;
  },
  saveAccount: async (account) => {
    await (await ownAccounts()).save(account);
    return null;
  },
  removeAccount: async ({ account }) => {
    await (await ownAccounts()).remove(account);
    return null;
  },
  trySignIn: (account) => findSignInProblems(toSettings(account, ''), realClock),
  checkAccount: async ({ account: id }) => {
    const running = await engine();
    const account = running.account(id);
    if (!account) throw new CallError('no-such-account', 'There is no such account.');
    if (check) throw new CallError('check-running', 'An account is being checked already.');
    check = new AccountCheck({
      engine: running,
      account,
      clock: realClock,
      version: BUILD_VERSION,
      onLine: (checked) => process.parentPort.postMessage({ checked } satisfies EngineNotice),
    });
    try {
      return await check.run();
    } finally {
      check = undefined;
    }
  },
  stopAccountCheck: () => {
    check?.stop();
    return null;
  },
  accounts: async () => (await mail).accounts(),
  folders: async ({ account }) => (await engine()).folders(account),
  page: async ({ account, folder, offset, limit }) =>
    (await engine()).page(account, folder, offset, limit),
  messageIds: async ({ account, folder }) => (await engine()).messageIds(account, folder),
  message: async ({ id }) => (await engine()).message(id) ?? null,
  search: async (query) => (await engine()).search(query),
  act: async ({ account, folder, ids, action }) =>
    (await engine()).act(account, folder, ids, action),
  undo: async ({ id }) => (await engine()).undo(id),
  createFolder: async ({ account, path }) => (await engine()).createFolder(account, path),
  checkNow: async ({ account }) => {
    await (await engine()).checkNow(account);
    return null;
  },
  networkReturned: async () => {
    (await engine()).networkReturned();
    return null;
  },
  readMessage: async ({ id }) => readMessage(id, await (await engine()).body(id)),
  source: async ({ id }) => readSource(await (await engine()).body(id)),
  attachments: async ({ id, index }) => readAttachments(await (await engine()).body(id), index),
  drafts: async () => (await drafts()).list(),
  makeDraft: async ({ account }) => (await drafts()).make(account),
  answer: async ({ kind, id }) => (await engine()).answer(kind, id),
  openDraft: async ({ id }) => (await engine()).openDraft(id),
  readDraft: async ({ id }) => (await drafts()).open(id),
  saveDraft: async ({ id, fields }) => {
    (await drafts()).save(id, fields);
    return null;
  },
  addDraftFile: async ({ id, file }) => (await drafts()).addFile(id, file),
  removeDraftFile: async ({ id, fileId }) => {
    (await drafts()).removeFile(id, fileId);
    return null;
  },
  addDraft: async ({ fields, files }) => {
    const all = await drafts();
    const draft = all.add({ fields, files });
    // To save it counts as a change, so it stays.
    all.save(draft.id, fields);
    return draft;
  },
  closeDraft: async ({ id }) => {
    (await drafts()).close(id);
    return null;
  },
  discardDraft: async ({ id }) => {
    (await drafts()).discard(id);
    return null;
  },
  sendDraft: async ({ id, delay }) =>
    (await engine()).outbox.sendDraft(id, realClock.now() + delay),
  resetDemo: async () => {
    if ((await begun).accounts) throw new Error('The demo is not shown');
    mail = mail
      .then((one) => one.stop())
      .then(
        () => start(true),
        () => process.exit(1),
      );
    // Before any event of the new one, in which the same id can be another message. Calls that
    // come in from now on wait for it.
    tell({ type: 'everything-changed', sameIds: false });
    await mail;
    return null;
  },
  stop: async () => {
    check?.stop();
    if (hasBegun) await (await mail).stop();
    return null;
  },
  ...(TEST_HOOKS
    ? {
        setDemoServer: async ({ account, isRunning }) => {
          const running = await mail;
          if (!(running instanceof Demo)) throw new Error('The demo is not shown');
          const { host, port, user, password } = await running.switchServer(account, isRunning);
          return { host, port, user, password };
        },
      }
    : {}),
};

async function answer({ id, method, params }: EngineRequest): Promise<EngineReply> {
  try {
    const handle = handlers[method] as ((params: unknown) => unknown) | undefined;
    if (!handle) throw new Error('Unknown request');
    return {
      id,
      ok: true,
      result: (await handle(params)) as EngineRequests[EngineMethod]['result'],
    };
  } catch (error) {
    // The self-test shows what went wrong with the disk, whatever it was.
    if (method === 'checkDisk') {
      return { id, ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    const { message, ...failure } = describeFailure(error);
    return { id, ok: false, error: message, ...failure };
  }
}

process.parentPort.on('message', async (event) => {
  process.parentPort.postMessage(await answer(event.data as EngineRequest));
});
