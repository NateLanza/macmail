import type { Socket } from 'node:net';
import imapkit, { type Control, type Plugin, type StorageNamespace } from 'imapkit';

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
  /** The mail to start with. The invented demo mail when left out. */
  mail?: readonly FakeMessage[];
  /** From an earlier `snapshot()`. It replaces `mail`. */
  state?: FakeState;
  /** False leaves out IDLE, so that new mail is found only by checking. */
  idle?: boolean;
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
  snapshot(): FakeState;
  stop(): Promise<void>;
}

const host = '127.0.0.1';

export async function startServer(
  user: string,
  plugins: (string | Plugin)[],
  state: FakeState,
  { now, port = 0, idle = true, onChanged }: FakeOptions,
): Promise<{ server: Server; fake: FakeServer }> {
  // Demo accounts are reachable from this computer only and hold invented mail.
  const password = 'demo';
  const server = imapkit({
    storage: state.storage,
    users: { [user]: { password } },
    plugins: idle ? ['IDLE', ...plugins] : plugins,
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
  return {
    server,
    fake: {
      host,
      port: openPort,
      user,
      password,
      control: server.control,
      script: server.script,
      snapshot: () => ({ storage: server.control.snapshot() }),
      stop: () => server.stop(),
    },
  };
}

export const oldestFirst = (mail: readonly FakeMessage[]) =>
  mail.toSorted((a, b) => a.date - b.date);
