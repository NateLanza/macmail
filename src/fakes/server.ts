import { randomUUID } from 'node:crypto';
import type { Socket } from 'node:net';
import imapkit, { type Control, type Plugin, type StorageNamespace } from 'imapkit';
import type { WriteReports } from './bounceReports.ts';
import { searchText } from './searchText.ts';
import { FakeSmtp, type FakeSmtpOptions, PostOffice, type TakenMail } from './smtp.ts';

export interface FakeMessage {
  /** Paths of the folders that hold it. Only the Gmail fake can have it in more than one. */
  folders: readonly string[];
  raw: string;
  date: number;
  flags: readonly string[];
}

/** Everything a fake needs to start again where it stopped. It survives JSON. */
export interface FakeState {
  storage: Record<string, StorageNamespace>;
  /** Gmail only. The last message ID given out, so that a deleted message's ID is not used again. */
  lastMessageId?: string;
}

export interface FakeOptions {
  now: () => number;
  /** A free port when left out. */
  port?: number;
  /** The same for the server that takes mail to send. */
  smtpPort?: number;
  /** Shared by accounts that can write to each other. */
  post?: PostOffice;
  smtpEncryption?: FakeSmtpOptions['encryption'];
  /** The mail to start with. The invented demo mail when left out. */
  mail?: readonly FakeMessage[];
  /** The address of the web server with the pictures of one message, which is left out without it. */
  pictures?: string;
  /** From an earlier `snapshot()`. It replaces `mail`. */
  state?: FakeState;
  /** False leaves out IDLE, so that new mail is found only by checking. */
  idle?: boolean;
  /** For tests: changes what a mail program puts into a folder, before it is there. */
  changesFiled?: (raw: string) => string;
  /** Called after every change to a message or a folder, whoever made it. */
  onChanged?: () => void;
}

type Server = ReturnType<typeof imapkit>;

export interface FakeServer {
  host: string;
  port: number;
  user: string;
  password: string;
  /** For tests: changes the mailbox the way another mail program would. */
  control: Control;
  /** For tests: rules that make the server misbehave. */
  script: Server['script'];
  /** The server that takes mail to send. It has the same host, user and password. */
  smtp: FakeSmtp;
  snapshot(): FakeState;
  stop(): Promise<void>;
}

/** How a provider treats the mail that its account sends. */
export interface Sending {
  /** The folder where it files a copy, unless it files none. */
  copiesTo?: string | undefined;
  /** Puts a Message-ID of its own in place of the one that came with the message. */
  replacesId?: boolean;
  pipelining?: boolean;
  /** What comes to the sender's Inbox when somebody does not exist. Nothing when left out. */
  writeReports?: WriteReports;
}

const host = '127.0.0.1';

const changeFiled =
  (change: (raw: string) => string): Plugin =>
  (server) => {
    server.once('pluginsLoaded', () => {
      const append = server.getCommandHandler('APPEND');
      if (!append) return;
      const changing: typeof append = (connection, command, ...rest) => {
        for (const part of command.attributes ?? []) {
          if (part?.type === 'LITERAL') part.value = change(String(part.value));
        }
        return append(connection, command, ...rest);
      };
      server.setCommandHandler('APPEND', changing, server.getCommandOptions('APPEND'));
    });
  };

export async function startServer(
  user: string,
  plugins: (string | Plugin)[],
  state: FakeState,
  options: FakeOptions,
  { copiesTo, replacesId = false, pipelining = true, writeReports }: Sending = {},
): Promise<{ server: Server; fake: FakeServer }> {
  const { now, port = 0, smtpPort = 0, idle = true, onChanged } = options;
  const { post = new PostOffice(), smtpEncryption } = options;
  // Demo accounts are reachable from this computer only and hold invented mail.
  const password = 'demo';
  const all = [...plugins, searchText];
  if (options.changesFiled) all.push(changeFiled(options.changesFiled));
  const server = imapkit({
    storage: state.storage,
    users: { [user]: { password } },
    plugins: idle ? ['IDLE', ...all] : all,
    now,
    journal: true,
    // The server says that something changed only when it keeps a list of the changes.
    ...(onChanged ? { changeLog: { max: 1 } } : {}),
    ...(state.lastMessageId ? { 'HIGHESTX-GM-MSGID': state.lastMessageId } : {}),
  });
  if (onChanged) server.on('change', onChanged);
  // Its answers are many small writes. Waiting to join them costs 40 ms for each command.
  server.server.on('connection', (socket: Socket) => socket.setNoDelay(true));
  const openPort = await server.start(port, host);
  const { control } = server;
  const closeBox = post.open(user, (raw) => {
    control.addMessage('INBOX', { raw, internaldate: new Date(now()) });
  });
  const onTaken = ({ to, source }: TakenMail) => {
    const raw = replacesId ? replaceId(source) : source;
    if (copiesTo !== undefined) {
      control.addMessage(copiesTo, { raw, flags: ['\\Seen'], internaldate: new Date(now()) });
    }
    for (const address of to) post.deliver(address, raw);
    const failed = to.filter((address) => post.isUndeliverable(address));
    if (failed.length === 0 || !writeReports) return;
    for (const report of writeReports({ user, now: now(), source: raw, failed })) {
      control.addMessage('INBOX', { raw: report, internaldate: new Date(now()) });
    }
  };
  const smtp = await FakeSmtp.start({
    ...{ user, password, host, port: smtpPort, pipelining, onTaken },
    ...(smtpEncryption && { encryption: smtpEncryption }),
  });
  return {
    server,
    fake: {
      host,
      port: openPort,
      user,
      password,
      control,
      script: server.script,
      smtp,
      snapshot: () => ({ storage: control.snapshot() }),
      stop: async () => {
        closeBox();
        await Promise.all([server.stop(), smtp.stop()]);
      },
    },
  };
}

/** What Gmail does with the ID of some mail programs. */
function replaceId(source: Buffer): Buffer {
  const text = source.toString('latin1');
  const replaced = text.replace(
    /^Message-ID: (.*)$/im,
    (_, id: string) =>
      `X-Google-Original-Message-ID: ${id}\r\nMessage-ID: <${randomUUID()}@mail.example>`,
  );
  return Buffer.from(replaced, 'latin1');
}

export const oldestFirst = (mail: readonly FakeMessage[]) =>
  mail.toSorted((a, b) => a.date - b.date);
