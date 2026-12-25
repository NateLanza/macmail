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
import type { OutboxAlert, OutboxEvent, OutboxMessage } from '../shared/outbox.ts';
import { AccountCheck } from './accountCheck.ts';
import { checkDisk } from './checkDisk.ts';
import { type Clock, realClock } from './clock.ts';
import { Demo } from './demo.ts';
import type { MailEngine } from './mailEngine.ts';
import { OwnAccounts, toSettings } from './ownAccounts.ts';
import { readAttachments, readMessage, readSource } from './readableMessage.ts';
import { findSignInProblems } from './signInCheck.ts';
import { SkippingClock } from './skippingClock.ts';
import { isTestSubject } from './testMessage.ts';

declare const BUILD_VERSION: string;
/** True only in builds for the whole-app tests. */
declare const TEST_HOOKS: boolean;

const areServersOn = !(TEST_HOOKS && process.argv.includes('servers-off'));

const skipping = TEST_HOOKS ? new SkippingClock() : undefined;
const clock: Clock = skipping ?? realClock;

const tell = (event: MailEvent) => process.parentPort.postMessage({ event } satisfies EngineNotice);

function listen(engine: MailEngine): void {
  engine.on('changed', (event) => tell({ type: 'changed', ...event }));
  engine.on('status', (event) => tell({ type: 'status', ...event }));
  engine.on('change-failed', (event) => tell({ type: 'change-failed', ...event }));
  engine.outbox.drafts.on('changed', (event) => {
    if (!event.draft || isUsers(event.draft)) tell({ type: 'draft', ...event });
  });
  engine.on('new-mail', ({ messages, isAfterGap }) => {
    const newMail = { messages: messages.filter(isUsers), isAfterGap };
    if (newMail.messages.length > 0) {
      process.parentPort.postMessage({ newMail } satisfies EngineNotice);
    }
  });
  listenToOutbox(engine);
}

/** The test message and the test draft of the account check are not the user's. */
const isUsers = ({ subject }: { subject: string }) => !isTestSubject(subject);

const tellOutbox = (outbox: OutboxEvent) =>
  process.parentPort.postMessage({ outbox } satisfies EngineNotice);

function listenToOutbox({ outbox }: MailEngine): void {
  outbox.on('changed', (change) => {
    if (!change.message || isUsers(change.message)) tellOutbox({ type: 'changed', ...change });
  });
  const alertOf = (alert: OutboxAlert) => (message: OutboxMessage) => {
    if (isUsers(message)) {
      process.parentPort.postMessage({ alert, message } satisfies EngineNotice);
    }
  };
  outbox.on('late', alertOf('late'));
  outbox.on('needs-attention', alertOf('needs-attention'));
  outbox.on('needs-answer', alertOf('needs-answer'));
  outbox.on('bounced', alertOf('bounced'));
  outbox.on('missed', (missed) =>
    process.parentPort.postMessage({ missed } satisfies EngineNotice),
  );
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
  engine.pictures.loadsAll = settings.loadsPictures === true;
  engine.pictures.senders = settings.picturesFrom ?? [];
}

async function start(isNew = false): Promise<Demo | OwnAccounts> {
  const { directory, accounts, openDrafts } = await begun;
  const onEngine = (engine: MailEngine) => {
    engine.outbox.drafts.forgetUnchanged(openDrafts);
    listen(engine);
    apply(engine, !accounts);
  };
  try {
    if (accounts) {
      const own = new OwnAccounts({ directory, accounts, clock, onEngine });
      tellOutbox({ type: 'demo-servers', mode: null });
      return own;
    }
    const areOn = areServersOn || isNew;
    const demo = await Demo.start({ directory, clock, onEngine, isNew, areServersOn: areOn });
    tellOutbox({ type: 'demo-servers', mode: demo.mode });
    return demo;
  } catch {
    // Without accounts nothing works. The next call from a window starts this process again.
    process.exit(1);
  }
}

let mail = start();

const engine = async () => (await mail).engine;
const drafts = async () => (await engine()).outbox.drafts;

async function demo(): Promise<Demo> {
  const running = await mail;
  if (running instanceof Demo) return running;
  throw new Error('The demo is not shown');
}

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
  trySignIn: (account) => findSignInProblems(toSettings(account, ''), clock),
  checkAccount: async ({ account: id }) => {
    const running = await engine();
    const account = running.account(id);
    if (!account) throw new CallError('no-such-account', 'There is no such account.');
    if (check) throw new CallError('check-running', 'An account is being checked already.');
    check = new AccountCheck({
      engine: running,
      account,
      clock,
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
  senders: async () => {
    const running = await mail;
    return running.accounts().flatMap(({ id, address }) => {
      const known = running.engine.outbox.drafts.addresses(id);
      return (known.length > 0 ? known : [{ name: '', address }]).map((one) => ({ id, ...one }));
    });
  },
  folders: async ({ account }) => (await engine()).folders(account),
  message: async ({ id }) => (await engine()).message(id) ?? null,
  act: async ({ account, folder, ids, action }) =>
    (await engine()).act(account, folder, ids, action),
  undo: async ({ id }) => (await engine()).undo(id),
  createFolder: async ({ account, path }) => (await engine()).createFolder(account, path),
  list: async (query) => (await engine()).list(query),
  rows: async ({ rows }) => (await engine()).rows(rows),
  placesToFile: async ({ mailbox, ids }) => (await engine()).placesToFile(mailbox, ids),
  conversation: async ({ mailbox, ids }) => (await engine()).conversation(mailbox, ids),
  countFlagged: async () => (await engine()).countFlagged(),
  countUnread: async () => (await engine()).countUnread(),
  searchServers: async (query) => (await engine()).searchServers(query),
  stopServerSearch: async () => {
    (await engine()).stopServerSearch();
    return null;
  },
  renameFolder: async ({ account, path, newPath }) =>
    (await engine()).folderWork.rename(account, path, newPath),
  lookIntoFolder: async ({ account, path }) => (await engine()).folderWork.look(account, path),
  deleteFolder: async ({ account, path, contents }) => {
    await (await engine()).folderWork.delete(account, path, contents);
    return null;
  },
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
  loadPictures: async ({ id, addresses, isAsked }) =>
    (await engine()).pictures.load(id, addresses, isAsked),
  attachments: async ({ id, index }) => readAttachments(await (await engine()).body(id), index),
  drafts: async () => (await drafts()).list().filter(isUsers),
  makeDraft: async ({ account }) => (await drafts()).make(account),
  answer: async ({ kind, id }) => (await engine()).answer(kind, id),
  openDraft: async ({ id }) => (await engine()).openDraft(id),
  readDraft: async ({ id }) => (await drafts()).open(id),
  saveDraft: async ({ id, fields }) => {
    (await drafts()).save(id, fields);
    return null;
  },
  addDraftFile: async ({ id, file, key }) => (await drafts()).addFile(id, file, key),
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
  sendDraft: async ({ id, delay }) => (await engine()).outbox.sendDraft(id, clock.now() + delay),
  suggestPeople: async ({ typed }) => (await engine()).people.suggest(typed),
  forgetPerson: async ({ address }) => {
    (await engine()).outbox.correspondents.forget(address, clock.now());
    return null;
  },
  sendDraftLater: async ({ id, at }) => (await engine()).outbox.sendDraft(id, at, true),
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
  outbox: async () => (await engine()).outbox.view().filter(isUsers),
  sendingHistory: async ({ id }) => (await engine()).outbox.history(id) ?? null,
  actOnSending: async ({ id, action }) => (await engine()).outbox.act(id, action),
  sendLater: async ({ id, at }) => {
    (await engine()).outbox.sendLater(id, at);
    return null;
  },
  finishSending: async ({ limit }) => (await engine()).outbox.finishSending(limit),
  resumeSending: async () => {
    (await engine()).outbox.resumeSending();
    return null;
  },
  changeDemoServers: async ({ mode }) => {
    await (await demo()).setMode(mode);
    tellOutbox({ type: 'demo-servers', mode });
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
          const server = await (await demo()).switchServer(account, isRunning);
          const { host, port, user, password } = server;
          return { host, port, user, password };
        },
        testSend: async ({ message, undoFor }) =>
          (await engine()).outbox.send(message, clock.now() + undoFor),
        testFaults: async ({ account, faults }) => {
          const { smtp } = await (await demo()).switchServer(account, true);
          for (const one of faults) smtp.failNext(...one);
          return null;
        },
        testTaken: async ({ account }) => {
          const { smtp } = await (await demo()).switchServer(account, true);
          return smtp.taken.map(({ to, source }) => ({ to, source: String(source) }));
        },
        testSkip: ({ milliseconds }) => {
          skipping?.skip(milliseconds);
          return null;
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
