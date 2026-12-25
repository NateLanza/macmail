import { Readable } from 'node:stream';
import type { NodemailerError } from 'nodemailer';
import SMTPConnection, { type SMTPConnectionEnvelope } from 'nodemailer/lib/smtp-connection';
import type { AttemptRecipient, AttemptStage } from '../../shared/outbox.ts';
import type { Clock, Timer } from '../clock.ts';
import { assertHostAllowed, HostRefusedError } from '../safetyGate.ts';
import { describeFailure } from '../sync/connection.ts';

export interface OutgoingServer {
  host: string;
  port: number;
  /**
   * `immediate` is TLS from the first byte. With `starttls` nothing is sent unless the server
   * begins TLS when asked. `none` is only for a server on this computer.
   */
  encryption: 'immediate' | 'starttls' | 'none';
}

export interface Outcome {
  reached: AttemptStage;
  /**
   * - `accepted`: the server has it for those it took.
   * - `later`: this message did not get through now. The server does not have it.
   * - `refused`: this message will not get through as it is.
   * - `no-server`: the server could not be used at all, so no message can be sent.
   * - `no-sign-in`: the same, until the sign-in is changed.
   * - `unclear`: the server may have it.
   */
  result: 'accepted' | 'later' | 'refused' | 'no-server' | 'no-sign-in' | 'unclear';
  recipients: AttemptRecipient[];
  /** The server's words, or ours when it gave none. */
  words: string;
}

interface Delivery {
  server: OutgoingServer;
  user: string;
  password: string;
  from: string;
  to: readonly string[];
  source: Uint8Array;
  clock: Clock;
  /** Breaks the attempt off. Its reason is a `BrokenOffError`. */
  signal: AbortSignal;
  onStage(stage: AttemptStage): void;
  /**
   * Called when all but the end of the message has been given to the connection. The end follows
   * only when this returns, and without it no server takes the message.
   */
  onHandOver(recipients: AttemptRecipient[]): void;
}

/** Its message is shown to the user. */
export class BrokenOffError extends Error {}

/** Each in milliseconds: for connecting and for one answer, for a part of the body, and after it. */
const limits = { answer: 60_000, body: 2 * 60_000, verdict: 10 * 60_000, goodbye: 10_000 };

const pieceSize = 16 * 1024;

/** Far more than ours, which run on the engine's clock. A timer of Node cannot be much longer. */
const libraryLimit = 24 * 60 * 60_000;

/** Refuses to give a password and mail to a server on the network that does not encrypt. */
export function assertEncrypted({ host, encryption }: OutgoingServer): void {
  const isHere = /^(?:localhost|::1|127(?:\.\d{1,3}){3})$/i.test(host);
  if (encryption === 'none' && !isHere) {
    throw new HostRefusedError(`MacMail does not send mail through ${host} without encryption`);
  }
}

/**
 * The only place that makes an SMTP connection, so that none can miss the safety gate.
 * `onReply` is called for everything the server says.
 */
function createConnection(server: OutgoingServer, onReply: () => void): SMTPConnection {
  assertHostAllowed(server.host);
  assertEncrypted(server);
  // Its log holds addresses and what the server says, so it goes nowhere.
  const ignore = () => {};
  return new SMTPConnection({
    host: server.host,
    port: server.port,
    secure: server.encryption === 'immediate',
    requireTLS: server.encryption === 'starttls',
    ignoreTLS: server.encryption === 'none',
    // Otherwise it would tell the server the name of this computer.
    name: '[127.0.0.1]',
    connectionTimeout: libraryLimit,
    greetingTimeout: libraryLimit,
    socketTimeout: libraryLimit,
    dnsTimeout: libraryLimit,
    socketCloseTimeout: 0,
    transactionLog: true,
    logger: {
      trace: ignore,
      debug: ({ tnx }: { tnx?: string }) => {
        if (tnx === 'server') onReply();
      },
      info: ignore,
      warn: ignore,
      error: ignore,
      fatal: ignore,
    },
  });
}

/**
 * Tries once to give a message to a server. It never throws: whatever happens is an outcome.
 *
 * What makes it safe is the order at the end of the body. A server may take a message only after
 * a line with a single dot. The library writes that line when the stream it reads the message from
 * has ended, and that stream ends only after `onHandOver` has returned.
 */
export async function deliver(delivery: Delivery): Promise<Outcome> {
  const { server, user, password, from, to, source, clock, signal } = delivery;
  const envelope: Partial<SMTPConnectionEnvelope> = {
    from,
    to: [...to],
    size: source.byteLength,
  };
  let reached: AttemptStage = 'connecting';
  let isSignedIn = false;
  let isOver = false;
  let connection: SMTPConnection | undefined;
  let body: Readable | undefined;
  let limit: Timer | undefined;
  let fail: (error: unknown) => void = () => {};

  const allow = (milliseconds: number) => {
    limit?.cancel();
    const error = Object.assign(new Error(), { code: 'ETIMEDOUT' });
    limit = clock.after(milliseconds, () => fail(error));
  };
  const isHandedOver = () => reached === 'handed-over';
  const enter = (stage: AttemptStage) => {
    delivery.onStage(stage);
    reached = stage;
  };
  /** One request to the library. It also ends when the time is up or the connection breaks. */
  const step = (request: (done: (error?: Error | null) => void) => void) =>
    new Promise<void>((resolve, reject) => {
      fail = reject;
      if (signal.aborted) return reject(signal.reason);
      request((error) => (error ? reject(error) : resolve()));
    });

  function* pieces() {
    enter('body');
    for (let start = 0; start < source.byteLength; start += pieceSize) {
      // The library asks for the next piece when the one before was given to the system.
      allow(limits.body);
      yield source.subarray(start, start + pieceSize);
    }
    // After a failure nobody listens to the server any more, so it must not get the end.
    if (isOver) throw new Error('The attempt is over');
    delivery.onHandOver(readAnswers(envelope, to, password));
    reached = 'handed-over';
    allow(limits.verdict);
  }

  const onAbort = () => {
    fail(signal.reason);
    if (isOver) connection?.close();
  };
  signal.addEventListener('abort', onAbort);
  try {
    allow(limits.answer);
    const opened = createConnection(server, () => {
      if (reached !== 'body' && !isHandedOver()) allow(limits.answer);
    });
    connection = opened;
    opened.on('error', (error) => fail(error));
    // The error that says why, if there is one, arrives in the same moment and is worth more.
    opened.on('end', () => setImmediate(() => fail(new Error())));
    await step((done) => opened.connect(done));
    enter('signing-in');
    await step((done) => opened.login({ user, pass: password }, done));
    isSignedIn = true;
    enter('addressing');
    const stream = Readable.from(pieces(), { objectMode: false, highWaterMark: 0 });
    stream.on('error', () => {});
    body = stream;
    let words = '';
    await step((done) =>
      opened.send(envelope, stream, (error, info) => {
        words = info?.response ?? '';
        done(error);
      }),
    );
    // A yes to a message that was not finished means nothing.
    if (!isHandedOver()) throw new Error();
    isOver = true;
    sayGoodbye(opened, clock);
    const recipients = readAnswers(envelope, to, password);
    return { reached: 'answered', result: 'accepted', recipients, words: clean(words, delivery) };
  } catch (error) {
    isOver = true;
    connection?.close();
    body?.destroy();
    const result = judge(error, isSignedIn, isHandedOver());
    const isAnswered = isHandedOver() && result !== 'unclear';
    return {
      reached: isAnswered ? 'answered' : reached,
      result,
      recipients: readAnswers(envelope, to, password),
      words: describe(error, delivery),
    };
  } finally {
    limit?.cancel();
  }
}

/** The server need not answer, and the attempt does not wait for it. */
function sayGoodbye(connection: SMTPConnection, clock: Clock): void {
  const timer = clock.after(limits.goodbye, () => connection.close());
  connection.once('end', () => timer.cancel());
  connection.quit();
}

function judge(error: unknown, isSignedIn: boolean, isHandedOver: boolean): Outcome['result'] {
  const { code, responseCode = 0 } = error as NodemailerError;
  const isForNow = responseCode >= 400 && responseCode < 500;
  const isForGood = responseCode >= 500 && responseCode < 600;
  if (isHandedOver) return isForNow ? 'later' : isForGood ? 'refused' : 'unclear';
  if (!isSignedIn) {
    // Without a code the library found no way to sign in, such as with an empty password.
    const isRefusal = code === 'EAUTH' && !isForNow;
    return isRefusal ? 'no-sign-in' : 'no-server';
  }
  if (isForGood) return 'refused';
  // What the library itself does not send: an address or a size that the server does not take.
  const isOurs = code === 'EENVELOPE' || code === 'EMESSAGE';
  const isMistake = error instanceof TypeError || error instanceof RangeError;
  return !isForNow && (isOurs || isMistake) ? 'refused' : 'later';
}

/** What the server has said so far about each recipient. */
function readAnswers(
  envelope: Partial<SMTPConnectionEnvelope>,
  to: readonly string[],
  password: string,
): AttemptRecipient[] {
  const { accepted = [], rejectedErrors = [] } = envelope;
  // After it has refused the sender, its answers for the recipients say nothing about them.
  const isAsked = !('mailError' in envelope);
  return to.map((address) => {
    if (isAsked && accepted.includes(address)) return { address, answer: 'taken', words: null };
    const refusal = rejectedErrors.find(({ recipient }) => recipient === address);
    if (!isAsked || !refusal) return { address, answer: null, words: null };
    const isForGood = (refusal.responseCode ?? 0) >= 500 && refusal.responseCode !== 503;
    const words = clean(refusal.response ?? '', { password });
    return { address, answer: isForGood ? 'refused' : 'later', words };
  });
}

function describe(error: unknown, secrets: Pick<Delivery, 'user' | 'password'>): string {
  if (error instanceof BrokenOffError) return error.message;
  const { code, originalCode, response } = error as NodemailerError & { originalCode?: string };
  if (response) return clean(response, secrets);
  const cause = originalCode ?? code ?? '';
  if (cause === 'ERR_SQLITE_ERROR') return 'The outbox could not be saved on this Mac.';
  if (code === 'EMESSAGE') return 'The message is larger than the server takes.';
  if (code === 'EENVELOPE') return 'The server cannot send to one of the addresses.';
  if (code === 'EAUTH') return 'The server and MacMail have no way of signing in in common.';
  if (error instanceof HostRefusedError) return error.message;
  const tlsFailed = code === 'ETLS' || cause.includes('VERIFY');
  return describeFailure(Object.assign(error as Error, { code: cause, tlsFailed }));
}

/** A server can repeat what it was told, also the way the password was encoded for it. */
function clean(words: string, { user = '', password }: { user?: string; password: string }) {
  const base64 = (text: string) => Buffer.from(text).toString('base64');
  const secrets = [password, base64(password), base64(`\0${user}\0${password}`)];
  let cleaned = words;
  for (const secret of secrets) {
    if (secret !== '') cleaned = cleaned.replaceAll(secret, '•••');
  }
  return cleaned.slice(0, 2000);
}
