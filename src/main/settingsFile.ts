import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CallError } from '../shared/callError.ts';
import { defaultPasting, type PastingChoices, pastingChoices } from '../shared/pasting.ts';
import {
  type AccountDetails,
  accountKinds,
  encryptions,
  type NewAccount,
  type OwnAccount,
  type Settings,
  type SettingsChange,
  settingLimits,
} from '../shared/settings.ts';

/** Encrypts passwords with a key that only this app on this Mac can use. */
export interface Vault {
  isAvailable(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  decrypt(encrypted: Buffer): Promise<string>;
}

export const defaultSettings: Readonly<Settings> = {
  showsDemo: true,
  checkEvery: 30,
  undoSending: 10,
  allowsDeletingForever: false,
  pasting: { ...defaultPasting },
};

const seconds = ({ least, most }: { least: number; most: number }) => z.int().min(least).max(most);

/** The same limits hold for what a window sends and for what the file says. */
export const settingSchemas = {
  showsDemo: z.boolean(),
  checkEvery: seconds(settingLimits.checkEvery),
  undoSending: seconds(settingLimits.undoSending),
  allowsDeletingForever: z.boolean(),
};

const server = z.strictObject({
  // No spaces and no signs that could make an address of it.
  host: z
    .string()
    .max(253)
    .regex(/^[\w.:-]+$/),
  port: z.int().min(1).max(65_535),
  encryption: z.enum(encryptions),
});

export const accountDetails = {
  name: z.string().trim().min(1).max(200),
  senderName: z.string().trim().max(200),
  incoming: server,
  outgoing: server,
};

export const newAccount: z.ZodType<NewAccount> = z.strictObject({
  kind: z.enum(accountKinds),
  address: z
    .string()
    .trim()
    .max(320)
    .regex(/^[^\s<>(),;:"\\[\]@]+@[^\s<>(),;:"\\[\]@]+$/),
  ...accountDetails,
});

type Kept = OwnAccount & {
  /** Encrypted, in base64. Empty when there is none that can be used. */
  password: string;
};

const keptAccount: z.ZodType<Kept> = z.object({
  id: z.string().min(1).max(200),
  kind: z.enum(accountKinds),
  address: z.string().min(1).max(320),
  ...accountDetails,
  password: z.string().catch(''),
});

/** One wrong value costs only itself. */
const keptSettings: z.ZodType<Settings> = z.object({
  showsDemo: settingSchemas.showsDemo.catch(defaultSettings.showsDemo),
  checkEvery: settingSchemas.checkEvery.catch(defaultSettings.checkEvery),
  undoSending: settingSchemas.undoSending.catch(defaultSettings.undoSending),
  allowsDeletingForever: settingSchemas.allowsDeletingForever.catch(
    defaultSettings.allowsDeletingForever,
  ),
  pasting: z.unknown().transform((value): PastingChoices => {
    const saved = Object.entries(typeof value === 'object' && value !== null ? value : {});
    return pastingChoices.parse(
      Object.fromEntries(saved.filter(([, isKept]) => typeof isKept === 'boolean')),
    );
  }),
});

const version = 1;

interface Contents {
  settings: Settings;
  accounts: readonly Kept[];
}

/**
 * `settings.json`: the settings, and the user's accounts with their encrypted passwords. What is in
 * memory changes only when the file has been written.
 */
export class SettingsFile {
  /** What the user has to be told about the file as it was found. */
  readonly problem: string | undefined;
  readonly #path: string;
  readonly #vault: Vault;
  #contents: Contents;
  /** The file as it was found holds something that would be lost if it were written now. */
  #isToBeKept = false;
  /** Nobody knows what is in the file, so it must not be written. */
  readonly #isUnreadable: boolean = false;

  constructor(directory: string, vault: Vault) {
    this.#path = join(directory, 'settings.json');
    this.#vault = vault;
    this.#contents = { settings: structuredClone(defaultSettings), accounts: [] };
    let text: string;
    try {
      text = readFileSync(this.#path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.#isUnreadable = true;
      this.problem =
        'MacMail could not read its settings, so it uses the usual ones. Changes to settings and accounts are not saved until it can.';
      return;
    }
    const { contents, isWhole } = readContents(text);
    this.#contents = contents;
    if (isWhole) return;
    this.#isToBeKept = true;
    const { length } = contents.accounts;
    const accounts = length === 1 ? '1 account' : `${length} accounts`;
    this.problem = `The file with MacMail's settings was damaged, or is from a newer version. MacMail uses what it could read of it, with ${accounts}. The old file is kept beside the new one, with “damaged” in its name.`;
    try {
      this.#write(contents);
    } catch {
      // The next change tries it again, and says so when that does not work either.
    }
  }

  get settings(): Settings {
    return this.#contents.settings;
  }

  get accounts(): OwnAccount[] {
    return this.#contents.accounts.map(({ password: _, ...account }) => account);
  }

  change({ pasting, ...others }: SettingsChange): void {
    const { settings, accounts } = this.#contents;
    this.#write({
      settings: { ...settings, ...others, pasting: { ...settings.pasting, ...pasting } },
      accounts,
    });
  }

  has(address: string): boolean {
    const key = address.toLowerCase();
    return this.#contents.accounts.some((one) => one.address.toLowerCase() === key);
  }

  /** The app then shows the user's own accounts. Returns the account's id. */
  async addAccount(account: NewAccount, password: string): Promise<string> {
    const id = randomUUID();
    const encrypted = await this.#encrypt(password);
    // Another one can have been added while this one waited for the Keychain.
    if (this.has(account.address)) throw alreadyThere();
    const { settings, accounts } = this.#contents;
    this.#write({
      settings: { ...settings, showsDemo: false },
      accounts: [...accounts, { id, ...account, password: encrypted }],
    });
    return id;
  }

  /** Without a password, the one that is there stays. */
  async changeAccount(id: string, details: AccountDetails, password: string | null): Promise<void> {
    const encrypted = password === null ? undefined : await this.#encrypt(password);
    const { settings, accounts } = this.#contents;
    this.#write({
      settings,
      accounts: accounts.map((one) =>
        one.id === id
          ? { ...one, ...details, ...(encrypted === undefined ? {} : { password: encrypted }) }
          : one,
      ),
    });
  }

  removeAccount(id: string): void {
    const { settings, accounts } = this.#contents;
    this.#write({ settings, accounts: accounts.filter((one) => one.id !== id) });
  }

  /** Empty when it cannot be read. The encrypted text stays, because the Keychain may only be shut. */
  async password(id: string): Promise<string> {
    const kept = this.#contents.accounts.find((one) => one.id === id)?.password;
    if (!kept) return '';
    try {
      await this.assertSafe();
      return await this.#vault.decrypt(Buffer.from(kept, 'base64'));
    } catch {
      return '';
    }
  }

  /** Throws when no password can be kept. */
  async assertSafe(): Promise<void> {
    if (!(await this.#vault.isAvailable())) throw notSafe();
  }

  async #encrypt(password: string): Promise<string> {
    await this.assertSafe();
    try {
      return (await this.#vault.encrypt(password)).toString('base64');
    } catch {
      throw notSafe();
    }
  }

  /** Whole or not at all: whatever happens on the way, the file is the old one or the new one. */
  #write(contents: Contents): void {
    try {
      if (this.#isUnreadable) throw new Error('It could not be read');
      const unfinished = `${this.#path}.new`;
      mkdirSync(join(this.#path, '..'), { recursive: true });
      if (this.#isToBeKept) {
        const date = new Date().toISOString().replaceAll(':', '-');
        const kept = `${this.#path.slice(0, -'.json'.length)}-damaged-${date}.json`;
        copyFileSync(this.#path, kept, constants.COPYFILE_EXCL);
        flush(kept, 'r+');
        this.#isToBeKept = false;
      }
      const file = openSync(unfinished, 'w', 0o600);
      try {
        writeFileSync(file, `${JSON.stringify({ version, ...contents }, null, 2)}\n`);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      renameSync(unfinished, this.#path);
    } catch {
      throw new CallError('settings-not-saved', 'The settings could not be saved on this Mac.');
    }
    this.#contents = contents;
  }
}

function flush(path: string, mode: string): void {
  const file = openSync(path, mode);
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

/** `isWhole` is false when there is something in the text that this version does not understand. */
function readContents(text: string): { contents: Contents; isWhole: boolean } {
  let found: { version?: unknown; settings?: unknown; accounts?: unknown } = {};
  let isWhole = true;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) throw new Error('Not an object');
    found = value;
  } catch {
    isWhole = false;
  }
  const settings = keptSettings.safeParse(found.settings);
  if (!settings.success || found.version !== version) isWhole = false;
  const accounts: Kept[] = [];
  if (!Array.isArray(found.accounts)) isWhole = false;
  for (const one of Array.isArray(found.accounts) ? found.accounts : []) {
    const account = keptAccount.safeParse(one);
    const isNew = account.success && !accounts.some(({ id }) => id === account.data.id);
    if (isNew) accounts.push(account.data);
    else isWhole = false;
  }
  return {
    contents: {
      settings: settings.success ? settings.data : structuredClone(defaultSettings),
      accounts,
    },
    isWhole,
  };
}

const notSafe = () =>
  new CallError(
    'no-secure-storage',
    'The password was not saved, because MacMail cannot encrypt it on this computer. On a Mac, allow MacMail to use the Keychain.',
  );

export const alreadyThere = () =>
  new CallError('account-exists', 'There is an account with this address already.');
