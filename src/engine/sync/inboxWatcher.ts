import type { ImapFlow } from 'imapflow';
import { ServerFaultError } from './connection.ts';

interface Listeners {
  /** The server reported something about the Inbox. */
  onNews(): void;
  /** The server did let us wait, which is known only when the waiting has ended. */
  onWaited(): void;
}

/**
 * Waits on the Inbox. Returns when the server does not offer that: the regular checks are enough
 * then. A refusal is a failure, because the library does not ask again on the same connection.
 */
export async function watchInbox(client: ImapFlow, { onNews, onWaited }: Listeners): Promise<void> {
  if (!client.capabilities.has('IDLE')) return;
  await client.mailboxOpen('INBOX', { readOnly: true });
  client.on('exists', onNews);
  client.on('expunge', onNews);
  client.on('flags', onNews);
  // For what changed since the last check, before this connection was listening.
  onNews();
  while (client.usable) {
    const { received } = client.stats();
    // It ends now and then, because a quiet connection has to say something to stay open. False
    // stands for a refusal, but also for a connection that was closed.
    if ((await client.idle()) === false && client.usable) {
      throw new ServerFaultError('The server refused a request.');
    }
    // A server that closes the connection instead of answering did not let us wait.
    if (client.stats().received > received) onWaited();
  }
  throw new ServerFaultError('The connection to the server was lost.');
}
