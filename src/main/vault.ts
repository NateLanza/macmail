import { safeStorage } from 'electron';
import type { Vault } from './settingsFile.ts';

/** True only in builds for the whole-app tests. */
declare const TEST_HOOKS: boolean;

/** Its key is in the Keychain of the Mac, where only MacMail may read it. */
export const vault: Vault = {
  isAvailable: async () => {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
    // Linux without a keyring gives the same yes, but `basic_text` is a key that everybody knows.
    // Only tests, whose passwords are invented, may use it.
    const isPretence =
      process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text';
    return TEST_HOOKS || !isPretence;
  },
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (encrypted) => (await safeStorage.decryptStringAsync(encrypted)).result,
};
