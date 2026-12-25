import {
  BrowserWindow,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  systemPreferences,
  type WebContents,
  type WebFrameMain,
} from 'electron';
import { z } from 'zod';
import { isAddress } from '../shared/address.ts';
import {
  type CallAnswer,
  callPrefix,
  eventChannels,
  type MailCalls,
  pages,
  type SelfTestCalls,
  type SettingsCalls,
} from '../shared/bridge.ts';
import { CallError, describeFailure } from '../shared/callError.ts';
import {
  answers,
  type CommandName,
  commandNames,
  type MenuState,
  type TextEdit,
  textEdits,
} from '../shared/commands.ts';
import type { AnswerKind, DraftFields } from '../shared/drafts.ts';
import { type FolderContents, type ListQuery, listFilters, type Mailbox } from '../shared/lists.ts';
import type { MailAction } from '../shared/mail.ts';
import { largestFile } from '../shared/messageSize.ts';
import type { OutgoingFile } from '../shared/outbox.ts';
import { defaultPasting, type PastingChoices } from '../shared/pasting.ts';
import { leastScale, type PrintedMessage } from '../shared/print.ts';
import { checkIds } from '../shared/selfTest.ts';
import type { ReadingSettings } from '../shared/settings.ts';
import type { WritingCalls } from '../shared/writing.ts';
import { type Previews, saveAll, saveAs } from './attachments.ts';
import type { EngineClient } from './engineClient.ts';
import { folderMenuTemplate, messageMenuTemplate, withoutDeleting } from './menu.ts';
import type { MessagePages } from './messagePages.ts';
import { windowOrigin } from './security.ts';
import { accountDetails, newAccount, settingSchemas, signatures } from './settingsFile.ts';
import type { WritingWindows } from './writingWindows.ts';

const account = z.string().min(1).max(200);
const path = z.string().min(1).max(1_000);
const messageId = z.int().positive();
const draftId = z.int().positive();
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

/** An account can have more messages than this, but no window shows so many. */
const messageIds = z.array(messageId).max(1_000_000);
/** A path, or the kind of a mailbox of all accounts. */
const mailbox: z.ZodType<Mailbox> = z.strictObject({
  account,
  folder: path,
  isEverywhere: z.boolean(),
});
const searchText = z.string().max(10_000);

const listQuery: z.ZodType<ListQuery> = z.strictObject({
  account,
  folder: path,
  text: searchText.nullable(),
  isEverywhere: z.boolean(),
  found: messageIds,
  isByConversation: z.boolean(),
  filters: z.array(z.enum(listFilters)).max(listFilters.length),
  kept: messageIds,
});

const folderContents: z.ZodType<FolderContents> = z.strictObject({
  count: z.int().nonnegative(),
  uidNext: z.int().nonnegative(),
  uidValidity: z.int().nonnegative(),
});

const menuState: z.ZodType<MenuState> = z.strictObject({
  enabled: z.array(z.enum(commandNames)).max(100),
  other: z.array(z.enum(commandNames)).max(100),
});

// A message with its pictures inside, far larger than any provider lets through.
const cleanedHtml = z.string().max(200_000_000);

const printedMessage: z.ZodType<PrintedMessage> = z.strictObject({
  kind: z.enum(['html', 'text']),
  html: cleanedHtml,
  scale: z.number().min(leastScale).max(1),
  subject: z.string().max(10_000),
  lines: z
    .array(z.strictObject({ label: z.string().max(100), text: z.string().max(1_000_000) }))
    .max(10),
});

const answerKind: z.ZodType<AnswerKind> = z.enum(answers);

/** What each call takes. Anything else is refused before it goes on. */
export const mailArguments: Arguments<MailCalls> = {
  accounts: z.tuple([]),
  folders: z.tuple([account]),
  message: z.tuple([messageId]),
  act: z.tuple([account, path, z.array(messageId).max(10_000), action]),
  undo: z.tuple([z.string().max(100)]),
  createFolder: z.tuple([account, path]),
  list: z.tuple([listQuery]),
  rows: z.tuple([z.array(messageIds.min(1)).max(1_000)]),
  placesToFile: z.tuple([mailbox, messageIds]),
  conversation: z.tuple([mailbox, messageIds]),
  countFlagged: z.tuple([]),
  searchServers: z.tuple([mailbox, searchText]),
  stopServerSearch: z.tuple([]),
  renameFolder: z.tuple([account, path, path]),
  lookIntoFolder: z.tuple([account, path]),
  deleteFolder: z.tuple([account, path, folderContents]),
  openFolderMenu: z.tuple([menuState]),
  checkNow: z.tuple([account]),
  networkReturned: z.tuple([]),
  readMessage: z.tuple([messageId]),
  source: z.tuple([messageId]),
  showMessage: z.tuple([z.enum(['html', 'text']), cleanedHtml]),
  loadPictures: z.tuple([messageId, z.array(z.string().max(100_000)).max(100_000), z.boolean()]),
  allowPicturesFrom: z.tuple([z.string().max(320).refine(isAddress)]),
  printMessage: z.tuple([printedMessage]),
  saveAttachment: z.tuple([messageId, index]),
  saveAllAttachments: z.tuple([messageId]),
  previewAttachment: z.tuple([messageId, index]),
  newMessage: z.tuple([account.nullable()]),
  answerMessage: z.tuple([answerKind, messageId]),
  editMessage: z.tuple([messageId]),
  drafts: z.tuple([]),
  editDraft: z.tuple([draftId]),
  setMenuState: z.tuple([menuState]),
  openMessageMenu: z.tuple([menuState]),
  editText: z.tuple([z.enum(textEdits)]),
  accentColor: z.tuple([]),
  openSettings: z.tuple([account.nullable()]),
  readingSettings: z.tuple([]),
  organize: z.tuple([z.boolean()]),
};

export const selfTestArguments: Arguments<SelfTestCalls> = {
  version: z.tuple([]),
  runCheck: z.tuple([z.enum(checkIds)]),
  copyResults: z.tuple([]),
};

const password = z.string().min(1).max(1_000);

const pastingChange: z.ZodType<Partial<PastingChoices>> = z.partialRecord(
  z.enum(Object.keys(defaultPasting) as (keyof PastingChoices)[]),
  z.boolean(),
);

export const settingsArguments: Arguments<SettingsCalls> = {
  settings: z.tuple([]),
  changeSettings: z.tuple([
    z.strictObject({
      showsDemo: settingSchemas.showsDemo.exactOptional(),
      checkEvery: settingSchemas.checkEvery.exactOptional(),
      undoSending: settingSchemas.undoSending.exactOptional(),
      allowsDeletingForever: settingSchemas.allowsDeletingForever.exactOptional(),
      pasting: pastingChange.exactOptional(),
      newMessagesFrom: settingSchemas.newMessagesFrom.exactOptional(),
      checksSpelling: settingSchemas.checksSpelling.exactOptional(),
      loadsPictures: settingSchemas.loadsPictures.exactOptional(),
      picturesFrom: settingSchemas.picturesFrom.exactOptional(),
      marksRead: settingSchemas.marksRead.exactOptional(),
      isByConversation: settingSchemas.isByConversation.exactOptional(),
      notifiesAbout: settingSchemas.notifiesAbout.exactOptional(),
      showsUnreadCount: settingSchemas.showsUnreadCount.exactOptional(),
    }),
  ]),
  resetPasting: z.tuple([]),
  signatures: z.tuple([]),
  changeSignatures: z.tuple([signatures]),
  opensMailLinks: z.tuple([]),
  takeMailLinks: z.tuple([]),
  addAccount: z.tuple([newAccount, password]),
  changeAccount: z.tuple([account, z.strictObject(accountDetails), password.nullable()]),
  removeAccount: z.tuple([account]),
  checkAccount: z.tuple([account]),
  stopAccountCheck: z.tuple([]),
  copyReport: z.tuple([]),
  saveClipboard: z.tuple([]),
  accent: z.tuple([]),
};

const address = z.strictObject({ name: z.string().max(10_000), address: z.string().max(10_000) });
const addresses = z.array(address).max(10_000);
const headerId = z.string().max(10_000);

/** Far more than what can be sent. The window says so before anything is lost by a limit here. */
const draftFields: z.ZodType<DraftFields> = z.strictObject({
  account,
  from: address,
  to: addresses,
  cc: addresses,
  bcc: addresses,
  subject: z.string().max(100_000),
  html: z.string().max(100_000_000).nullable(),
  text: z.string().max(100_000_000),
  inReplyTo: headerId.nullable(),
  references: z.array(headerId).max(10_000),
});

const outgoingFile: z.ZodType<OutgoingFile> = z.strictObject({
  name: z.string().max(10_000),
  type: z.string().max(1_000),
  content: z.instanceof(Uint8Array).refine(({ byteLength }) => byteLength <= largestFile),
  contentId: z.string().max(1_000).nullable(),
});

/** A moment that a date can hold. */
export const timeToSend = z.int().positive().max(8_640_000_000_000_000);

export const writingArguments: Arguments<WritingCalls> = {
  startWriting: z.tuple([]),
  saveDraft: z.tuple([draftFields]),
  addDraftFile: z.tuple([outgoingFile, z.uuid()]),
  removeDraftFile: z.tuple([z.int().positive()]),
  replaceDraft: z.tuple([draftFields, z.array(outgoingFile).max(10_000)]),
  sendDraft: z.tuple([]),
  sendDraftLater: z.tuple([timeToSend]),
  deleteDraft: z.tuple([]),
  suggestPeople: z.tuple([z.string().max(1_000)]),
  forgetPerson: z.tuple([z.string().max(1_000)]),
  paste: z.tuple([]),
  finishSaving: z.tuple([z.boolean()]),
  writingAccent: z.tuple([]),
};

type Call = (...values: never[]) => Promise<unknown>;
export type Arguments<C> = {
  [N in keyof C]: C[N] extends Call ? z.ZodType<Parameters<C[N]>> : never;
};
/** The same calls, told which window asks. */
type Work<C> = {
  [N in keyof C]: C[N] extends Call
    ? (window: BrowserWindow, ...values: Parameters<C[N]>) => ReturnType<C[N]>
    : never;
};

interface MailCallOptions {
  engine: EngineClient;
  messages: MessagePages;
  previews: Previews;
  writing: Pick<WritingWindows, 'open' | 'openAnswer' | 'openMessage'>;
  openSettings(account: string | null): void;
  newMessage(account: string | null): Promise<void>;
  showState(state: MenuState): void;
  allowsDeletingForever(): boolean;
  readingSettings(): ReadingSettings;
  organize(isByConversation: boolean): Promise<void>;
  allowPicturesFrom(address: string): Promise<void>;
  print(message: PrintedMessage): Promise<void>;
}

export function answerMailCalls(options: MailCallOptions): void {
  const { engine, messages, previews, writing } = options;
  const one = async (id: number, index: number) => {
    const [file] = await engine.request('attachments', { id, index });
    if (!file) throw new Error('No attachment came back');
    return file;
  };
  answerCalls<MailCalls>(pages.main, mailArguments, {
    accounts: () => engine.request('accounts', null),
    folders: (_, account) => engine.request('folders', { account }),
    message: (_, id) => engine.request('message', { id }),
    act: (_, account, folder, ids, action) =>
      engine.request('act', { account, folder, ids, action }),
    undo: (_, id) => engine.request('undo', { id }),
    createFolder: (_, account, path) => engine.request('createFolder', { account, path }),
    list: (_, query) => engine.request('list', query),
    rows: (_, rows) => engine.request('rows', { rows }),
    placesToFile: (_, mailbox, ids) => engine.request('placesToFile', { mailbox, ids }),
    conversation: (_, mailbox, ids) => engine.request('conversation', { mailbox, ids }),
    countFlagged: () => engine.request('countFlagged', null),
    searchServers: (_, mailbox, text) => engine.request('searchServers', { ...mailbox, text }),
    stopServerSearch: async () => {
      await engine.request('stopServerSearch', null);
    },
    renameFolder: (_, account, path, newPath) =>
      engine.request('renameFolder', { account, path, newPath }),
    lookIntoFolder: (_, account, path) => engine.request('lookIntoFolder', { account, path }),
    deleteFolder: async (_, account, path, contents) => {
      await engine.request('deleteFolder', { account, path, contents });
    },
    openFolderMenu: (window, state) =>
      choose(window, (choose) =>
        folderMenuTemplate(
          options.allowsDeletingForever() ? state : withoutDeleting(state),
          choose,
        ),
      ),
    checkNow: async (_, account) => {
      await engine.request('checkNow', { account });
    },
    networkReturned: async () => {
      await engine.request('networkReturned', null);
    },
    readMessage: (_, id) => engine.request('readMessage', { id }),
    source: (_, id) => engine.request('source', { id }),
    showMessage: async ({ webContents }, kind, html) => {
      // The link under the pointer is gone with the message before.
      webContents.send(eventChannels.onLinkTarget, '');
      return messages.show(webContents.id, kind, html);
    },
    loadPictures: (_, id, addresses, isAsked) =>
      engine.request('loadPictures', { id, addresses, isAsked }),
    allowPicturesFrom: (_, address) => options.allowPicturesFrom(address),
    printMessage: (_, message) => options.print(message),
    saveAttachment: async (window, id, index) => saveAs(window, await one(id, index)),
    saveAllAttachments: (window, id) =>
      saveAll(window, () => engine.request('attachments', { id, index: null })),
    previewAttachment: async (window, id, index) => previews.show(window, await one(id, index)),
    newMessage: (_, account) => options.newMessage(account),
    answerMessage: (_, kind, id) => writing.openAnswer(kind, id),
    editMessage: (_, id) => writing.openMessage(id),
    drafts: () => engine.request('drafts', null),
    editDraft: async (_, id) => writing.open(id),
    setMenuState: async (_, state) => options.showState(state),
    openMessageMenu: (window, state) =>
      choose(window, (choose) => messageMenuTemplate(state, choose)),
    editText: async ({ webContents }, edit) => editText(webContents, edit),
    accentColor: async () => accentColor(),
    openSettings: async (_, account) => options.openSettings(account),
    readingSettings: async () => options.readingSettings(),
    organize: (_, isByConversation) => options.organize(isByConversation),
  });
}

/** Opens a menu at the pointer. */
function choose(
  window: BrowserWindow,
  template: (choose: (name: CommandName) => void) => MenuItemConstructorOptions[],
): Promise<CommandName | null> {
  return new Promise((resolve) => {
    let chosen: CommandName | null = null;
    const items = template((name) => {
      chosen = name;
    });
    Menu.buildFromTemplate(items).popup({
      window,
      // Some systems report the end before the choice.
      callback: () => setImmediate(() => resolve(chosen)),
    });
  });
}

/** Empty when the system has none. */
export function accentColor(): string {
  // As `rrggbbaa`.
  const color = systemPreferences.getAccentColor();
  return /^[\da-f]{8}$/i.test(color) ? `#${color.slice(0, 6)}` : '';
}

export function editText(contents: WebContents, edit: TextEdit): void {
  if (edit === 'undo') contents.undo();
  if (edit === 'redo') contents.redo();
  if (edit === 'delete') contents.delete();
  if (edit === 'select-all') contents.selectAll();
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
