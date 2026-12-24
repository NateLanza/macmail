import { isIPv4 } from 'node:net';

export class HostRefusedError extends Error {}

/**
 * Every connection to a mail server passes here first. Until the owner approves real accounts, the
 * only host allowed is this computer.
 *
 * It looks at the text of the host and at nothing else, so a refused host causes no DNS lookup.
 * Only the plain spellings of a local address pass: other spellings of an address (`2130706433`,
 * `0177.0.0.1`, `::ffff:127.0.0.1`) are read differently by different programs.
 */
export function assertHostAllowed(host: string): void {
  const isLocal =
    host.toLowerCase() === 'localhost' ||
    host === '::1' ||
    (isIPv4(host) && host.startsWith('127.'));
  if (!isLocal) {
    throw new HostRefusedError(
      `MacMail does not connect to real mail servers yet, so it did not contact ${host}`,
    );
  }
}
