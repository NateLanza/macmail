import { ImapFlow, type ImapFlowError } from 'imapflow';
import { product } from '../../shared/product.ts';
import { assertHostAllowed, HostRefusedError } from '../safetyGate.ts';
import { assertEncrypted, type OutgoingServer } from '../sending/smtp.ts';

/** The server did something it should not. The message is ours, so it can be shown. */
export class ServerFaultError extends Error {}

/** The server did not do what was asked, and said so in no error of its own. */
export class NotDoneError extends Error {}

/** A server for reading mail is described like one for sending, and encryption means the same. */
export interface ServerSettings extends OutgoingServer {
  user: string;
  password: string;
}

/** The last failure the library reported on each connection. */
const reported = new WeakMap<ImapFlow, unknown>();

/**
 * The only place that makes an IMAP connection, so that none can miss the safety gate. Nothing is
 * contacted until `signIn`. The library takes a connection for dead after `silenceLimit`
 * milliseconds without traffic, unless it is idling: then it says something to keep it open.
 */
export function createConnection(server: ServerSettings, silenceLimit = 90_000): ImapFlow {
  assertHostAllowed(server.host);
  assertEncrypted(server);
  // Its log holds addresses, subjects and folder names, so it goes nowhere. But for a command that
  // changes something, only the log tells a refusal from a lost connection.
  const ignore = () => {};
  const logger = {
    debug: ignore,
    info: ignore,
    warn: ({ err }: { err?: unknown }) => {
      if (err) reported.set(client, err);
    },
    error: ignore,
    fatal: ignore,
    isLevelEnabled: (level: string) => level === 'warn',
  };
  const client: ImapFlow = new ImapFlow({
    host: server.host,
    port: server.port,
    secure: server.encryption === 'immediate',
    // When it is left out, the library signs in without encryption if the server offers none.
    doSTARTTLS: server.encryption === 'starttls',
    // What the ID command says. The library leaves out what is empty, and would otherwise tell its
    // own name and version, and the system and its version.
    clientInfo: { name: product.name, version: '', vendor: '', 'support-url': '', os: '' },
    auth: { user: server.user, pass: server.password },
    logger,
    disableAutoIdle: true,
    socketTimeout: silenceLimit,
  });
  // An event without a listener would end the process.
  client.on('error', () => {});
  return client;
}

export async function signIn(client: ImapFlow): Promise<void> {
  await client.connect();
  // imapflow leaves CHANGEDSINCE out, without a word, unless ENABLE CONDSTORE has succeeded. A
  // server can have CONDSTORE and not ENABLE (Zoho): there the first use turns it on (RFC 7162).
  if (client.capabilities.has('CONDSTORE')) client.enabled.add('CONDSTORE');
}

/** Codes that go with a refusal that passes: RFC 5530, and what Gmail says about its limits. */
const passing = ['UNAVAILABLE', 'INUSE', 'LIMIT', 'SERVERBUG', 'THROTTLED', 'OVERQUOTA'];

/** Gmail gives no code with these, also when it refuses a sign-in for them. */
const passingTexts = /too many simultaneous connections|exceeded command or bandwidth limits/i;

/**
 * Runs a command of the library that answers `false` when it failed, for whatever reason, and
 * throws that reason instead.
 */
export async function ask<T>(
  client: ImapFlow,
  command: () => Promise<T | false | undefined>,
): Promise<T> {
  reported.delete(client);
  const result = await command();
  if (result) return result;
  const reason = reported.get(client);
  if (reason) throw reason;
  assertConnected(client);
  // The library itself knew that the folder does not take this, such as a flag it cannot keep.
  throw new NotDoneError();
}

/**
 * To be called before an empty answer is believed. When the server has said goodbye, the library
 * goes on for a moment as if nothing were wrong, and finds nothing.
 */
export function assertConnected(client: ImapFlow): void {
  if (!isConnected(client)) throw new ServerFaultError('The connection to the server was lost.');
}

export const isConnected = (client: ImapFlow) => client.usable && client.byeReason === undefined;

/**
 * Whether this refusal of a message that was to go into a folder means that there is no room for
 * it. Everywhere else the same code can stand for a limit that passes, as it does at Gmail.
 */
export function isMailboxFull(error: unknown): boolean {
  const { code, serverResponseCode, responseText = '' } = error as ImapFlowError;
  return (
    serverResponseCode === 'OVERQUOTA' && code !== 'ETHROTTLE' && !passingTexts.test(responseText)
  );
}

/** The server wants to be left alone for a while. */
export function isBusy(error: unknown): boolean {
  const { code, serverResponseCode = '', responseText = '' } = error as ImapFlowError;
  return (
    code === 'ETHROTTLE' || passing.includes(serverResponseCode) || passingTexts.test(responseText)
  );
}

export function isSignInRefusal(error: unknown): boolean {
  return (error as ImapFlowError).authenticationFailed === true && !isBusy(error);
}

/** The server said no to this one request. The connection still works. */
export function isRefusal(error: unknown): boolean {
  if (error instanceof NotDoneError) return true;
  const { responseStatus } = error as ImapFlowError;
  return (responseStatus === 'NO' || responseStatus === 'BAD') && !isBusy(error);
}

/** The server does not encrypt, or not in the way that was asked for. The password was not sent. */
export const withoutEncryption = 'The server offers no encryption of this kind.';

/** In both libraries, a certificate that is not accepted has a code of its own instead. */
const isWithoutEncryption = ({ code, tlsFailed }: ImapFlowError): boolean =>
  code === 'ETLS' || code?.startsWith('ERR_SSL_') === true || (tlsFailed === true && !code);

/**
 * Why the work on a connection failed, in our own words. The text of the error itself is never shown or
 * logged, because it can repeat what the server or the command said.
 */
export function describeFailure(error: unknown): string {
  if (error instanceof HostRefusedError || error instanceof ServerFaultError) return error.message;
  const { code = '', tlsFailed } = error as ImapFlowError;
  if (isBusy(error)) return 'The server is busy.';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'The server could not be found.';
  if (code === 'ECONNREFUSED') return 'The server refused the connection.';
  if (code.includes('TIMEOUT') || code === 'ETIMEDOUT') return 'The server did not answer in time.';
  if (['ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN'].includes(code)) return 'There is no network.';
  if (isWithoutEncryption(error as ImapFlowError)) return withoutEncryption;
  if (tlsFailed || code.startsWith('ERR_TLS') || code.includes('CERT')) {
    return 'The server could not prove who it is, so nothing was sent to it.';
  }
  if (isRefusal(error)) return 'The server refused a request.';
  if (code === 'ERR_SQLITE_ERROR') return 'The downloaded mail could not be saved on this Mac.';
  // No failure of a connection is one of these, so it must not look like one.
  if (error instanceof TypeError || error instanceof RangeError) return 'MacMail made a mistake.';
  return 'The connection to the server was lost.';
}
