import { describeFailure } from '../shared/callError.ts';
import type {
  EngineMethod,
  EngineNotice,
  EngineReply,
  EngineRequest,
  EngineRequests,
} from '../shared/engineCalls.ts';
import type { MailEvent } from '../shared/mail.ts';
import { checkDisk } from './checkDisk.ts';
import { Demo } from './demo.ts';
import type { MailEngine } from './mailEngine.ts';
import { readAttachments, readMessage, readSource } from './readableMessage.ts';

/** True only in builds for the whole-app tests. */
declare const TEST_HOOKS: boolean;

/** The demo's folder. Without one, as for the self-test, there are no accounts. */
const [, , directory, servers] = process.argv;

const tell = (event: MailEvent) => process.parentPort.postMessage({ event } satisfies EngineNotice);

function listen(engine: MailEngine): void {
  engine.on('changed', (event) => tell({ type: 'changed', ...event }));
  engine.on('status', (event) => tell({ type: 'status', ...event }));
  engine.on('change-failed', (event) => tell({ type: 'change-failed', ...event }));
}

let demo: Promise<Demo> | undefined;

function start(options: { isNew?: boolean; areServersOn?: boolean } = {}): Promise<Demo> {
  if (!directory) throw new Error('This process was started without accounts');
  // Without accounts nothing works. The next call from a window starts this process again.
  return Demo.start({ directory, onEngine: listen, ...options }).catch(() => process.exit(1));
}

async function running(): Promise<Demo> {
  demo ??= start();
  return demo;
}

const engine = async () => (await running()).engine;

type Handlers = {
  [M in EngineMethod]?: (
    params: EngineRequests[M]['params'],
  ) => EngineRequests[M]['result'] | Promise<EngineRequests[M]['result']>;
};

const handlers: Handlers = {
  checkDisk: ({ directory }) => checkDisk(directory),
  accounts: async () => (await running()).accounts(),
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
  resetDemo: async () => {
    const before = running();
    demo = before
      .then((one) => one.stop())
      .then(
        () => start({ isNew: true }),
        () => process.exit(1),
      );
    // Before any event of the new one, in which the same id can be another message. Calls that
    // come in from now on wait for it.
    tell({ type: 'everything-changed', sameIds: false });
    await demo;
    return null;
  },
  stop: async () => {
    await (await demo)?.stop();
    return null;
  },
  ...(TEST_HOOKS
    ? {
        setDemoServer: async ({ account, isRunning }) => {
          const { host, port, user, password } = await (await running()).switchServer(
            account,
            isRunning,
          );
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

if (directory) demo = start({ areServersOn: !(TEST_HOOKS && servers === 'servers-off') });
process.parentPort.on('message', async (event) => {
  process.parentPort.postMessage(await answer(event.data as EngineRequest));
});
