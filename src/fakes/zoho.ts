import type { IMAPServer, Plugin, StorageNamespace } from 'imapkit';
import { zohoReports } from './bounceReports.ts';
import { zohoDemoMail, zohoUser } from './demoMail.ts';
import {
  type FakeMessage,
  type FakeOptions,
  type FakeServer,
  type FakeState,
  oldestFirst,
  startServer,
} from './server.ts';

export interface ZohoOptions extends FakeOptions {
  /** Whether the account has an Archive folder. New Zoho accounts have none. */
  archive?: boolean;
  /** False when it does not put a copy of what is sent into Sent. The user can choose that. */
  filesCopies?: boolean;
}

const folders = ['Drafts', 'Templates', 'Snoozed', 'Sent', 'Spam', 'Trash', 'Outbox'];

/** What a Zoho account has been seen to announce. SPECIAL-USE is not in it. */
const capabilities = [
  'UNSELECT',
  'CHILDREN',
  'XLIST',
  'NAMESPACE',
  'IDLE',
  'MOVE',
  'ID',
  'AUTH=PLAIN',
  'SASL-IR',
  'XOAUTH2',
  'UIDPLUS',
  'ESEARCH',
  'LIST-EXTENDED',
  'LIST-STATUS',
  'WITHIN',
  'LITERAL-',
  'ACL',
  'CONDSTORE',
];

/** XLIST came before SPECIAL-USE and has names of its own for the roles. It has none for Archive. */
const xlistRoles: Record<string, string> = {
  INBOX: '\\Inbox',
  Drafts: '\\Drafts',
  Sent: '\\Sent',
  Spam: '\\Spam',
  Trash: '\\Trash',
};

const xlist: Plugin = (server) => {
  server.once('pluginsLoaded', () => {
    const list = server.getCommandHandler('LIST');
    if (list) server.setCommandHandler('XLIST', list, server.getCommandOptions('LIST'));
  });
  server.outputHandlers.push((_connection, response, description, parsed, _data, folder) => {
    if (description !== 'LIST ITEM' || parsed?.command !== 'XLIST') return;
    response.command = 'XLIST';
    const role = xlistRoles[folder?.path];
    if (role) response.attributes[0].push({ type: 'ATOM', value: role });
  });
};

/** RFC 5032: SEARCH by age in seconds. */
const within: Plugin = (server) => {
  const seconds = (value: string) => {
    if (/^[1-9]\d{0,9}$/.test(value)) return Number(value);
    throw Object.assign(new Error('Expected a number of seconds'), { imapResponse: 'BAD' });
  };
  const age = (message: { internaldate: string }) =>
    (server.now().getTime() - Date.parse(message.internaldate)) / 1000;
  server.searchHandlers.OLDER = Object.assign(
    (_: unknown, message: { internaldate: string }, _index: number, limit: number) =>
      age(message) >= limit,
    { argumentTypes: () => [seconds] },
  );
  server.searchHandlers.YOUNGER = Object.assign(
    (_: unknown, message: { internaldate: string }, _index: number, limit: number) =>
      age(message) <= limit,
    { argumentTypes: () => [seconds] },
  );
};

/** Announces the list above and no more, whatever the parts of the server add by themselves. */
const announce =
  (names: readonly string[]): Plugin =>
  (server: IMAPServer) => {
    server.once('pluginsLoaded', () => {
      server.capabilities = Object.fromEntries(names.map((name) => [name, () => true]));
    });
  };

function buildState(mail: readonly FakeMessage[], archive: boolean): FakeState {
  const holding = (path: string) => ({
    uidvalidity: 1,
    messages: oldestFirst(mail)
      .filter((message) => message.folders.includes(path))
      .map(({ raw, date, flags }) => ({ raw, internaldate: new Date(date), flags: [...flags] })),
  });
  const names = archive ? [...folders, 'Archive'] : folders;
  const storage: Record<string, StorageNamespace> = {
    INBOX: holding('INBOX'),
    '': { separator: '/', folders: Object.fromEntries(names.map((n) => [n, holding(n)])) },
  };
  return { storage };
}

/** A mail server on this computer that behaves like Zoho Mail. */
export async function startZohoFake(options: ZohoOptions): Promise<FakeServer> {
  const archive = options.archive ?? false;
  const mail = options.mail ?? zohoDemoMail(options.now(), archive);
  const state = options.state ?? buildState(mail, archive);
  const announced = capabilities.filter((name) => name !== 'IDLE' || options.idle !== false);
  const plugins = [
    'UNSELECT',
    'NAMESPACE',
    'MOVE',
    'ID',
    'AUTH=PLAIN',
    'SASL-IR',
    'AUTH=XOAUTH2',
    'UIDPLUS',
    'ESEARCH',
    'LIST-EXTENDED',
    'LIST-STATUS',
    'LITERAL-',
    'ACL',
    'CONDSTORE',
    xlist,
    within,
    announce(announced),
  ];
  const copiesTo = options.filesCopies === false ? undefined : 'Sent';
  const sending = { copiesTo, pipelining: false, writeReports: zohoReports };
  return (await startServer(zohoUser.address, plugins, state, options, sending)).fake;
}
