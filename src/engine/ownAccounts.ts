import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { CallError } from '../shared/callError.ts';
import type { AccountSetup } from '../shared/engineCalls.ts';
import type { Account } from '../shared/mail.ts';
import type { NewAccount } from '../shared/settings.ts';
import type { Clock } from './clock.ts';
import { type AccountSettings, MailEngine } from './mailEngine.ts';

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
    return [...this.#accounts.values()].map(({ id, name, address }) => ({
      id,
      name,
      address,
      status: this.engine.status(id) ?? { state: 'connecting' },
    }));
  }

  /** Adds an account. One that is there connects anew when more than its name is different. */
  save(account: AccountSetup): Promise<void> {
    return this.#inOrder(() => this.#save(account));
  }

  /** Deletes its mail here. Refused while the outbox has messages of it. */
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
    this.#assertNothingUnsent(id);
    await this.engine.stopAccount(id);
    try {
      // One can have come in while the account was stopping.
      this.#assertNothingUnsent(id);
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

  #assertNothingUnsent(id: string): void {
    const count = this.engine.outbox.list().filter(({ account }) => account === id).length;
    if (count === 0) return;
    const messages = count === 1 ? '1 message' : `${count} messages`;
    throw new CallError(
      'unsent-messages',
      `The account was not removed, because the Outbox still has ${messages} of it.`,
    );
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

/** Who a message is from: the address, with the name that the user has given the account. */
const addressesOf = ({ name, address }: NewAccount) => [{ name, address }];

const sameServers = (a: AccountSetup, b: AccountSetup) => {
  const servers = (one: AccountSetup) => {
    const { addresses, ...rest } = toSettings(one, one.id);
    return JSON.stringify(rest);
  };
  return servers(a) === servers(b);
};
