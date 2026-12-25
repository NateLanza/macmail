import { BrowserWindow, ipcMain, type WebFrameMain } from 'electron';
import { z } from 'zod';
import {
  type CallAnswer,
  callPrefix,
  eventChannels,
  type MailCalls,
  pages,
  type SelfTestCalls,
} from '../shared/bridge.ts';
import { CallError, describeFailure } from '../shared/callError.ts';
import type { MailAction, SearchQuery } from '../shared/mail.ts';
import { checkIds } from '../shared/selfTest.ts';
import { type Previews, saveAll, saveAs } from './attachments.ts';
import type { EngineClient } from './engineClient.ts';
import type { MessagePages } from './messagePages.ts';
import { windowOrigin } from './security.ts';

const account = z.string().min(1).max(200);
const path = z.string().min(1).max(1_000);
const messageId = z.int().positive();
const offset = z.int().nonnegative();
const limit = z.int().min(1).max(1_000);
const index = z.int().nonnegative();

const action: z.ZodType<MailAction> = z.union([
  z.strictObject({
    type: z.enum([
      'read',
      'unread',
      'flag',
      'unflag',
      'archive',
      'trash',
      'junk',
      'not-junk',
      'delete-forever',
    ]),
  }),
  z.strictObject({ type: z.literal('move'), to: path }),
]);

const query: z.ZodType<SearchQuery> = z.strictObject({
  text: z.string().max(10_000),
  account: account.exactOptional(),
  folder: path.exactOptional(),
  offset,
  limit,
});

/** What each call takes. Anything else is refused before it goes on. */
export const mailArguments: Arguments<MailCalls> = {
  accounts: z.tuple([]),
  folders: z.tuple([account]),
  page: z.tuple([account, path, offset, limit]),
  message: z.tuple([messageId]),
  search: z.tuple([query]),
  act: z.tuple([account, path, z.array(messageId).max(10_000), action]),
  undo: z.tuple([z.string().max(100)]),
  createFolder: z.tuple([account, path]),
  checkNow: z.tuple([account]),
  readMessage: z.tuple([messageId]),
  source: z.tuple([messageId]),
  // A message with its pictures inside, far larger than any provider lets through.
  showMessage: z.tuple([z.enum(['html', 'text']), z.string().max(200_000_000)]),
  saveAttachment: z.tuple([messageId, index]),
  saveAllAttachments: z.tuple([messageId]),
  previewAttachment: z.tuple([messageId, index]),
};

export const selfTestArguments: Arguments<SelfTestCalls> = {
  version: z.tuple([]),
  runCheck: z.tuple([z.enum(checkIds)]),
  copyResults: z.tuple([]),
};

type Call = (...values: never[]) => Promise<unknown>;
type Arguments<C> = { [N in keyof C]: C[N] extends Call ? z.ZodType<Parameters<C[N]>> : never };
/** The same calls, told which window asks. */
type Work<C> = {
  [N in keyof C]: C[N] extends Call
    ? (window: BrowserWindow, ...values: Parameters<C[N]>) => ReturnType<C[N]>
    : never;
};

export function answerMailCalls(
  engine: EngineClient,
  messages: MessagePages,
  previews: Previews,
): void {
  const one = async (id: number, index: number) => {
    const [file] = await engine.request('attachments', { id, index });
    if (!file) throw new Error('No attachment came back');
    return file;
  };
  answerCalls<MailCalls>(pages.main, mailArguments, {
    accounts: () => engine.request('accounts', null),
    folders: (_, account) => engine.request('folders', { account }),
    page: (_, account, folder, offset, limit) =>
      engine.request('page', { account, folder, offset, limit }),
    message: (_, id) => engine.request('message', { id }),
    search: (_, query) => engine.request('search', query),
    act: (_, account, folder, ids, action) =>
      engine.request('act', { account, folder, ids, action }),
    undo: (_, id) => engine.request('undo', { id }),
    createFolder: (_, account, path) => engine.request('createFolder', { account, path }),
    checkNow: async (_, account) => {
      await engine.request('checkNow', { account });
    },
    readMessage: (_, id) => engine.request('readMessage', { id }),
    source: (_, id) => engine.request('source', { id }),
    showMessage: async ({ webContents }, kind, html) => {
      // The link under the pointer is gone with the message before.
      webContents.send(eventChannels.onLinkTarget, '');
      return messages.show(webContents.id, kind, html);
    },
    saveAttachment: async (window, id, index) => saveAs(window, await one(id, index)),
    saveAllAttachments: (window, id) =>
      saveAll(window, () => engine.request('attachments', { id, index: null })),
    previewAttachment: async (window, id, index) => previews.show(window, await one(id, index)),
  });
}

/** Answers the calls of one page, whose arguments have to fit. */
export function answerCalls<C>(page: string, schemas: Arguments<C>, work: Work<C>): void {
  for (const name of Object.keys(schemas) as (keyof C & string)[]) {
    const schema = schemas[name] as z.ZodType<unknown[]>;
    const run = work[name] as unknown as (
      window: BrowserWindow,
      ...values: unknown[]
    ) => Promise<unknown>;
    ipcMain.handle(callPrefix + name, async (event, ...values): Promise<CallAnswer> => {
      try {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window || !isPage(event.senderFrame, page)) {
          throw new CallError('not-allowed', 'This page may not do that.');
        }
        const checked = schema.safeParse(values);
        if (!checked.success) {
          throw new CallError('wrong-arguments', `Wrong arguments for ${name}.`);
        }
        return { ok: true, result: await run(window, ...checked.data) };
      } catch (error) {
        return { ok: false, failure: describeFailure(error) };
      }
    });
  }
}

/** Whether a call comes from the page itself, and not from a frame in it or from another page. */
function isPage(frame: WebFrameMain | null, page: string): boolean {
  if (!frame || frame.parent !== null) return false;
  const { host, protocol, pathname } = new URL(frame.url);
  return `${protocol}//${host}` === windowOrigin && pathname === `/${page}`;
}
