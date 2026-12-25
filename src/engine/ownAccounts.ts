import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { CallError } from '../shared/callError.ts';
import type { AccountSetup } from '../shared/engineCalls.ts';
import type { Account } from '../shared/mail.ts';
import type { NewAccount } from '../shared/settings.ts';
import type { Clock } from './clock.ts';
import { type AccountSettings, MailEngine } from './mailEngine.ts';
import { addressKey } from './sending/compose.ts';

interface Options {
  /** Everything that is kept for these accounts is in it, and nothing else. */
  directory: string;
  accounts: readonly AccountSetup[];
  clock?: Clock;
  /** Called with the engine before its first event. */
  onEngine?: (engine: MailEngine) => void;
}

/** The accounts of the user. The demo has the same methods, as far as a window needs them. */
export class OwnAccounts {
  readonly engine: MailEngine;
  /** In the order in which they were added. */
  readonly #accounts = new Map<string, AccountSetup>();
  /** The end of what was asked for last. An account cannot stop and start twice at a time. */
  #last: Promise<void> = Promise.resolve();

  constructor({ directory, accounts, clock, onEngine }: Options) {
    mkdirSync(directory, { recursive: true });
    this.engine = new MailEngine({
      cachePath: join(directory, 'cache.db'),
      ...(clock ? { clock } : {}),
    });
    onEngine?.(this.engine);
    for (const account of accounts) this.#start(account);
  }

  accounts(): Account[] {
    return [...this.#accounts.values()].map(({ id, name, address, otherAddresses = [] }) => ({
      id,
      name,
      address,
      aliases: [address, ...otherAddresses.map((one) => one.address)].map(addressKey),
      status: this.engine.status(id) ?? { state: 'connecting' },
    }));
  }

  /** Adds an account. One that is there connects anew when more than its name is different. */
  save(account: AccountSetup): Promise<void> {
    return this.#inOrder(() => this.#save(account));
  }

  /** Deletes its mail and drafts here. Refused while something of it is nowhere else. */
  remove(id: string): Promise<void> {
    return this.#inOrder(() => this.#remove(id));
  }

  stop(): Promise<void> {
    return this.engine.stop();
  }

  #inOrder(work: () => Promise<void>): Promise<void> {
    const done = this.#last.then(work);
    this.#last = done.catch(() => {});
    return done;
  }

  async #save(account: AccountSetup): Promise<void> {
    const before = this.#accounts.get(account.id);
    if (before && sameServers(before, account)) {
      this.#accounts.set(account.id, account);
      this.engine.outbox.drafts.saveAddresses(account.id, addressesOf(account));
      // The server can have changed its mind about the same password.
      this.engine.signInAgain(account.id);
      return;
    }
    await this.engine.stopAccount(account.id);
    this.#start(account);
  }

  async #remove(id: string): Promise<void> {
    const account = this.#accounts.get(id);
    if (!account) return;
    this.#assertNothingIsOnlyHere(id);
    await this.engine.stopAccount(id);
    try {
      // One can have come in while the account was stopping.
      this.#assertNothingIsOnlyHere(id);
    } catch (error) {
      this.#start(account);
      throw error;
    }
    this.#accounts.delete(id);
    this.engine.forgetAccount(id);
  }

  #start(account: AccountSetup): void {
    this.#accounts.set(account.id, account);
    this.engine.startAccount(toSettings(account, account.id));
  }

  #assertNothingIsOnlyHere(id: string): void {
    const { outbox } = this.engine;
    const isIts = ({ account }: { account: string }) => account === id;
    const unsent = outbox.list().filter(isIts).length;
    if (unsent > 0) {
      const messages = unsent === 1 ? '1 message' : `${unsent} messages`;
      throw new CallError(
        'unsent-messages',
        `The account was not removed, because the Outbox still has ${messages} of it.`,
      );
    }
    const drafts = outbox.drafts.uncopied(id);
    if (drafts > 0) {
      const are = drafts === 1 ? '1 draft of it is' : `${drafts} drafts of it are`;
      throw new CallError(
        'uncopied-drafts',
        `The account was not removed, because ${are} only on this Mac so far. MacMail copies drafts to the server when it can be reached.`,
      );
    }
  }
}

/** The address is the name for the sign-in, and one password is for both servers. */
export function toSettings(
  account: NewAccount & { password: string },
  id: string,
): AccountSettings {
  const { kind, address, password, incoming, outgoing } = account;
  const addresses = addressesOf(account);
  return { id, kind, ...incoming, user: address, password, outgoing, addresses };
}

/** Who a message is from. The name of the account is for the user alone. */
const addressesOf = ({ senderName, address, otherAddresses = [] }: NewAccount) => [
  { name: senderName, address },
  ...otherAddresses,
];

const sameServers = (a: AccountSetup, b: AccountSetup) => {
  const servers = (one: AccountSetup) => {
    const { addresses, ...rest } = toSettings(one, one.id);
    return JSON.stringify(rest);
  };
  return servers(a) === servers(b);
};
