/**
 * Stands in for the windows for writing until they are there: it shows nothing and has nothing to
 * save. It keeps which drafts it was told to open, so that tests can ask.
 */
export const opened: number[] = [];

/** Shows a draft in a window for writing. */
export function open(draftId: number): void {
  opened.push(draftId);
}

/** Has every window for writing save what it holds. Resolves after the limit at the latest. */
export async function saveAll(_limitMs: number): Promise<void> {}
