import type { CheckId, CheckResult } from './selfTest.ts';

/** Everything a window can ask the main process for. A window has no other access. */
export interface Bridge {
  version(): Promise<string>;
  runCheck(id: CheckId): Promise<CheckResult>;
  copyResults(): Promise<void>;
}

export const channels = {
  version: 'app:version',
  runCheck: 'self-test:run',
  copyResults: 'self-test:copy',
} as const;
