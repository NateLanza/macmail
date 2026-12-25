import type { ImapFlow } from 'imapflow';
import type { MailServer, SignInProblem } from '../shared/settings.ts';
import type { Clock } from './clock.ts';
import { assertHostAllowed } from './safetyGate.ts';
import { assertEncrypted, BrokenOffError, deliver } from './sending/smtp.ts';
import type { AccountSettings } from './sync/accountSync.ts';
import {
  createConnection,
  describeFailure,
  isSignInRefusal,
  signIn,
  withoutEncryption,
} from './sync/connection.ts';

/** For one server, in milliseconds. Somebody is waiting in front of the window. */
const limit = 30_000;

const notInTime = 'The server did not answer in time.';

/** Signs in to both servers and changes nothing on them. Resolves with what went wrong. */
export async function findSignInProblems(
  account: AccountSettings,
  clock: Clock,
): Promise<SignInProblem[]> {
  const problems = await Promise.all([
    signInToRead(account, clock).then((result) => {
      if (!('client' in result)) return result;
      result.client.close();
      return undefined;
    }),
    signInToSend(account, clock),
  ]);
  return problems.filter((problem) => problem !== undefined);
}

/** The connection stays open when it works. */
export async function signInToRead(
  account: AccountSettings,
  clock: Clock,
): Promise<{ client: ImapFlow } | SignInProblem> {
  const server = 'incoming';
  const refusal = refuse(server, account);
  if (refusal) return refusal;
  let client: ImapFlow | undefined;
  let isLate = false;
  const timer = clock.after(limit, () => {
    isLate = true;
    client?.close();
  });
  try {
    client = createConnection(account);
    await signIn(client);
    return { client };
  } catch (error) {
    client?.close();
    if (isLate) return { server, kind: 'not-reached', message: notInTime };
    if (isSignInRefusal(error)) return wrongPassword(server);
    return unreached(server, describeFailure(error));
  } finally {
    timer.cancel();
  }
}

/** Undefined when it works. */
export async function signInToSend(
  { outgoing, user, password }: AccountSettings,
  clock: Clock,
): Promise<SignInProblem | undefined> {
  const server = 'outgoing';
  if (!outgoing) return unreached(server, 'There is no server for sending.');
  const refusal = refuse(server, outgoing);
  if (refusal) return refusal;
  const stopping = new AbortController();
  const timer = clock.after(limit, () => stopping.abort(new BrokenOffError(notInTime)));
  let isSignedIn = false;
  const outcome = await deliver({
    server: outgoing,
    user,
    password,
    from: '',
    to: [],
    source: new Uint8Array(),
    clock,
    signal: stopping.signal,
    onStage: (stage) => {
      if (stage !== 'addressing') return;
      // Only the sign-in is wanted, so this ends the attempt before the server hears of a message.
      isSignedIn = true;
      throw new BrokenOffError('The sign-in works.');
    },
    onHandOver: () => {
      throw new BrokenOffError('There is no message.');
    },
  });
  timer.cancel();
  if (isSignedIn) return undefined;
  if (outcome.result === 'no-sign-in') return wrongPassword(server);
  // The server's own words for a STARTTLS that it does not know. Nothing else is asked before it.
  const isUnknown = outcome.reached === 'connecting' && /^5\d\d\b/.test(outcome.words);
  const isWithout = outgoing.encryption === 'starttls' && isUnknown;
  return unreached(server, isWithout ? withoutEncryption : outcome.words);
}

/** What the code that connects would refuse too, but asked here to tell one reason from the other. */
function refuse(server: SignInProblem['server'], to: MailServer): SignInProblem | undefined {
  try {
    assertHostAllowed(to.host);
  } catch {
    const message = `This version of MacMail can only connect to its own demo servers, so it did not contact ${to.host}.`;
    return { server, kind: 'refused-by-version', message };
  }
  try {
    assertEncrypted(to);
  } catch {
    const message = 'MacMail gives a password to a server only with encryption.';
    return { server, kind: 'no-encryption', message };
  }
  return undefined;
}

const wrongPassword = (server: SignInProblem['server']): SignInProblem => ({
  server,
  kind: 'wrong-password',
  message: 'The server refused the address or the password.',
});

const unreached = (server: SignInProblem['server'], message: string): SignInProblem => ({
  server,
  kind: message === withoutEncryption ? 'no-encryption' : 'not-reached',
  message,
});
