import { SMTPServer, type SMTPServerSession } from 'smtp-server';

/** Where a server can do something that was not asked for. */
export type SmtpPoint =
  | 'greeting'
  | 'sign-in'
  | 'sender'
  | 'recipient'
  /** The answer to DATA, before any of the message. */
  | 'data'
  /** When the first part of the message has come in. The rest is not read before that. */
  | 'body'
  /** When all of the message has come in, before the answer. */
  | 'end';

export interface SmtpFault {
  at: SmtpPoint;
  /** Only for this recipient, and after `recipient` only for a message to it. */
  of?: string;
  /**
   * Closes the connection, says nothing for good, waits for `goOn`, or says this instead of yes:
   * `450 Later`.
   */
  does: 'drop' | 'silence' | 'wait' | `${4 | 5}${number} ${string}`;
  /** Only at `end`: the message is taken all the same. */
  accepts?: boolean;
}

/** A message that the server took. */
export interface TakenMail {
  from: string;
  to: string[];
  source: Buffer;
  /** What the mail program called itself. */
  client: string;
}

/**
 * Brings mail from one fake account to the others. Mail to anybody else goes nowhere, and of those
 * at `bounce.example` the post office knows that they do not exist.
 */
export class PostOffice {
  readonly #boxes = new Map<string, (source: Buffer) => void>();
  /** For accounts whose server is off. */
  readonly #held = new Map<string, Buffer[]>();

  /** Returns what closes the box again. Mail that comes after that waits for the next opening. */
  open(address: string, put: (source: Buffer) => void): () => void {
    const key = address.toLowerCase();
    this.#boxes.set(key, put);
    for (const source of this.#held.get(key) ?? []) put(source);
    this.#held.delete(key);
    return () => {
      this.#boxes.delete(key);
      this.#held.set(key, []);
    };
  }

  isUndeliverable(address: string): boolean {
    return address.toLowerCase().endsWith('@bounce.example');
  }

  deliver(address: string, source: Buffer): void {
    const key = address.toLowerCase();
    this.#boxes.get(key)?.(source);
    this.#held.get(key)?.push(source);
  }
}

export interface FakeSmtpOptions {
  user: string;
  password: string;
  host: string;
  /** A free port when left out. */
  port: number;
  /** Encrypts from the first byte or after STARTTLS. Without it the server cannot encrypt. */
  encryption?: { type: 'immediate' | 'starttls'; key: string; cert: string };
  /** Whether a mail program may send several commands without waiting for the answers. */
  pipelining: boolean;
  /** Called before the server says that it has taken the message. */
  onTaken(mail: TakenMail): void;
}

/** The part of a fake mail server that takes mail from its account's mail program. */
export class FakeSmtp {
  /** Every message it took, oldest first. */
  readonly taken: TakenMail[] = [];
  /** For tests that have to do something at a point, with the recipients until then. */
  onPoint: ((point: SmtpPoint, to: string[]) => void) | undefined;
  readonly #server: SMTPServer;
  readonly #sockets = new Set<{ remotePort?: number | undefined; destroy(): void }>();
  #waiting: (() => void)[] = [];
  #always: SmtpFault[] = [];
  #next: SmtpFault[][] = [];
  readonly #plans = new Map<string, SmtpFault[]>();
  #port = 0;

  private constructor(options: FakeSmtpOptions) {
    const { user, password, encryption, pipelining } = options;
    this.#server = new SMTPServer({
      ...(encryption && { key: encryption.key, cert: encryption.cert }),
      secure: encryption?.type === 'immediate',
      hideSTARTTLS: encryption?.type !== 'starttls',
      disabledCommands: encryption?.type === 'starttls' ? [] : ['STARTTLS'],
      hidePIPELINING: !pipelining,
      name: 'mail.example',
      size: 40_000_000,
      allowInsecureAuth: true,
      greetingDelay: 0,
      // It would ask a name server.
      disableReverseLookup: true,
      logger: false,
      onConnect: (session, done) => {
        this.#plans.set(session.id, this.#next.shift() ?? this.#always);
        this.#refuseData(session);
        this.#pass('greeting', session, done);
      },
      onAuth: (auth, session, done) => {
        this.#pass('sign-in', session, (fault) => {
          const isRight = auth.username === user && auth.password === password;
          if (fault || isRight) done(fault, { user });
          else done(refusal('535 5.7.8 Username and password not accepted'));
        });
      },
      onMailFrom: (_, session, done) => this.#pass('sender', session, done),
      onRcptTo: ({ address }, session, done) => this.#pass('recipient', session, done, address),
      onData: (stream, session, done) => {
        const parts: Buffer[] = [];
        stream.once('readable', () => {
          this.#pass('body', session, (early) => {
            stream.on('data', (part: Buffer) => parts.push(part));
            stream.on('end', () => {
              const { mailFrom } = session.envelope;
              const to = addressesIn(session);
              const mail: TakenMail = {
                from: mailFrom ? mailFrom.address : '',
                to,
                source: Buffer.concat(parts),
                client: session.hostNameAppearsAs,
              };
              const fault = this.#fault('end', session, to);
              if (!early && (!fault || fault.accepts)) {
                this.taken.push(mail);
                options.onTaken(mail);
              }
              this.#pass('end', session, (late) => {
                // The mailbox is saved right after it has changed. This lets that go first.
                setImmediate(() => done(early ?? late ?? null, '2.0.0 OK'));
              });
            });
          });
        });
      },
      onClose: ({ id }) => this.#plans.delete(id),
    });
    // A mail program that goes away in the middle is what the tests are about.
    this.#server.on('error', () => {});
    this.#server.server.on('connection', (socket) => {
      this.#sockets.add(socket);
      socket.on('close', () => this.#sockets.delete(socket));
    });
  }

  static async start(options: FakeSmtpOptions): Promise<FakeSmtp> {
    const smtp = new FakeSmtp(options);
    await new Promise<void>((resolve, reject) => {
      const server = smtp.#server.server;
      server.once('error', reject);
      smtp.#server.listen(options.port, options.host, () => {
        server.off('error', reject);
        const address = server.address();
        if (address && typeof address === 'object') smtp.#port = address.port;
        resolve();
      });
    });
    return smtp;
  }

  get port(): number {
    return this.#port;
  }

  /** What goes wrong on the next connection. Called again, on the one after that. */
  failNext(...faults: SmtpFault[]): void {
    this.#next.push(faults);
  }

  /** What goes wrong on every connection that has no plan of its own. Nothing ends it. */
  failAlways(...faults: SmtpFault[]): void {
    this.#always = faults;
  }

  /** Ends the waiting of every connection that a fault has made wait. */
  goOn(): void {
    for (const goOn of this.#waiting.splice(0)) goOn();
  }

  async stop(): Promise<void> {
    const closed = new Promise<void>((resolve) => this.#server.close(() => resolve()));
    for (const socket of this.#sockets) socket.destroy();
    await closed;
  }

  #fault(at: SmtpPoint, { id }: SMTPServerSession, to: string[]): SmtpFault | undefined {
    const plan = this.#plans.get(id) ?? [];
    return plan.find((one) => one.at === at && (one.of === undefined || to.includes(one.of)));
  }

  #pass(
    at: SmtpPoint,
    session: SMTPServerSession,
    goOn: (error?: Error | null) => void,
    address?: string,
  ): void {
    const to = address ? [address] : addressesIn(session);
    this.onPoint?.(at, to);
    const fault = this.#fault(at, session, to);
    if (!fault) goOn(null);
    else if (fault.does === 'wait') this.#waiting.push(() => goOn(null));
    else if (fault.does === 'drop') {
      const isIts = ({ remotePort }: { remotePort?: number | undefined }) =>
        remotePort === session.remotePort;
      [...this.#sockets].find(isIts)?.destroy();
    } else if (fault.does !== 'silence') goOn(refusal(fault.does));
  }

  /** The library asks nobody before it answers DATA, so this answers in its place. */
  #refuseData(session: SMTPServerSession): void {
    const connection = [...this.#server.connections].find(({ id }) => id === session.id);
    if (!connection) return;
    const accept = connection.handler_DATA.bind(connection);
    connection.handler_DATA = (command, done) => {
      this.#pass('data', session, (error) => {
        if (!error) return accept(command, done);
        const { responseCode, message } = error as ReturnType<typeof refusal>;
        connection.send(responseCode, message);
        done();
      });
    };
  }
}

const addressesIn = ({ envelope }: SMTPServerSession) =>
  (envelope?.rcptTo ?? []).map(({ address }) => address);

function refusal(words: string): Error & { responseCode: number } {
  return Object.assign(new Error(words.slice(4)), { responseCode: Number(words.slice(0, 3)) });
}
