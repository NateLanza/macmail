/** The checks MacMail runs on itself, in the order the window shows them. */
export const checkIds = ['system', 'signature', 'notification', 'keychain', 'disk'] as const;

export type CheckId = (typeof checkIds)[number];

/** `not-run` means the check gave no answer. It is never counted as a pass. */
export type CheckStatus = 'pass' | 'fail' | 'not-run';

export interface CheckResult {
  id: CheckId;
  status: CheckStatus;
  detail: string;
}

export const checkLabels: Record<CheckId, string> = {
  system: 'macOS version',
  signature: 'App signature',
  notification: 'Notifications',
  keychain: 'Keychain storage',
  disk: 'Safe writes to disk',
};

export const statusLabels: Record<CheckStatus, string> = {
  pass: 'Passed',
  fail: 'Failed',
  'not-run': 'Not run',
};

export function isCheckId(value: unknown): value is CheckId {
  return checkIds.some((id) => id === value);
}

/** The text that "Copy results" puts on the clipboard. */
export function formatReport(version: string, results: readonly CheckResult[]): string {
  const lines = results.map(
    (result) => `${checkLabels[result.id]}: ${statusLabels[result.status]}. ${result.detail}`,
  );
  return [version, ...lines].join('\n');
}
