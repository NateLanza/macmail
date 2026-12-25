import type { StorageNamespace } from 'imapkit';
import { gmailReports } from './bounceReports.ts';
import { gmailDemoMail, gmailUser } from './demoMail.ts';
import { allMail, gmailRules, spam, starred, trash } from './gmailRules.ts';
import { gmailThreads } from './gmailThreads.ts';
import {
  type FakeMessage,
  type FakeOptions,
  type FakeServer,
  type FakeState,
  oldestFirst,
  startServer,
} from './server.ts';

/** Folders under `[Gmail]`, with their special-use flags. */
const special: Record<string, string> = {
  'All Mail': '\\All',
  Drafts: '\\Drafts',
  Important: '\\Important',
  'Sent Mail': '\\Sent',
  Spam: '\\Junk',
  Starred: '\\Flagged',
  Trash: '\\Trash',
};

/** The ID before the first one. Real ones have 19 digits, more than a JavaScript number can hold. */
const firstMessageId = 1_800_000_000_000_000_000n;

function buildState(mail: readonly FakeMessage[]): FakeState {
  let id = firstMessageId;
  const messages = oldestFirst(mail).map((message) => {
    id += 1n;
    const folders = new Set(message.folders);
    if (!folders.has(trash) && !folders.has(spam)) {
      folders.add(allMail);
      if (message.flags.includes('\\Flagged')) folders.add(starred);
    }
    return { ...message, folders, id: id.toString() };
  });
  const holding = (path: string) => ({
    uidvalidity: 1,
    messages: messages
      .filter(({ folders }) => folders.has(path))
      .map(({ raw, date, flags, id }) => ({
        raw,
        internaldate: new Date(date),
        flags: [...flags],
        'X-GM-MSGID': id,
      })),
  });

  const labels = [...new Set(messages.flatMap(({ folders }) => [...folders]))].filter(
    (path) => path !== 'INBOX' && !path.startsWith('[Gmail]/'),
  );
  const system = Object.entries(special).map(([name, use]) => [
    name,
    { ...holding(`[Gmail]/${name}`), 'special-use': use },
  ]);
  const storage: Record<string, StorageNamespace> = {
    INBOX: holding('INBOX'),
    '': {
      separator: '/',
      folders: {
        ...Object.fromEntries(labels.map((path) => [path, holding(path)])),
        '[Gmail]': { flags: ['\\Noselect'], folders: Object.fromEntries(system) },
      },
    },
  };
  return { storage, lastMessageId: id.toString() };
}

export interface GmailOptions extends FakeOptions {
  /** Whether it puts its own Message-ID in place of the mail program's, and keeps the old one. */
  replacesId?: boolean;
}

/**
 * A mail server on this computer that behaves like Gmail. Labels a mail program could change with
 * X-GM-LABELS are not modelled: only copying, moving and deleting change them.
 */
export async function startGmailFake(options: GmailOptions): Promise<FakeServer> {
  const mail = options.mail ?? gmailDemoMail(options.now(), options.pictures);
  const state = options.state ?? buildState(mail);
  const plugins = [
    'UNSELECT',
    'NAMESPACE',
    'ID',
    'X-GM-EXT-1',
    'UIDPLUS',
    'ENABLE',
    'MOVE',
    'CONDSTORE',
    'ESEARCH',
    'LIST-EXTENDED',
    'LIST-STATUS',
    'LITERAL-',
    'SPECIAL-USE',
    'SASL-IR',
    'AUTH=PLAIN',
    gmailRules,
    gmailThreads,
  ];
  const { replacesId = false } = options;
  const sending = { copiesTo: '[Gmail]/Sent Mail', replacesId, writeReports: gmailReports };
  const { server, fake } = await startServer(gmailUser.address, plugins, state, options, sending);
  const ids = server.storeState('x-gm-ext-1', () => ({ highest: firstMessageId }));
  return {
    ...fake,
    snapshot: () => ({ ...fake.snapshot(), lastMessageId: ids.highest.toString() }),
  };
}
