/** In bytes, as it is sent. Files take about a third more there than on the disk. */
export const mostBytes = 25_000_000;

/** What the headers and the borders between the parts may take. */
const around = 2_000;

/** Base64 makes 4 letters of 3 bytes, in lines of 76 letters with a line break. */
const inBase64 = (bytes: number) => Math.ceil((Math.ceil(bytes / 3) * 4 * 78) / 76);

/** How large a message becomes, a little more rather than less. `letters` is its HTML and text. */
export function sizeWhenSent(files: readonly { size: number }[], letters: number): number {
  const ofFiles = files.reduce((sum, { size }) => sum + inBase64(size) + around / 4, 0);
  return Math.ceil(ofFiles + letters * 1.1 + around);
}

/** The largest file that the window for writing takes in at all, so that it stays usable. */
export const largestFile = 100_000_000;
