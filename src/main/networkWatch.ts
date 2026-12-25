// The object and not the function, so that the tests of the whole app can put another one there.
import os from 'node:os';

/** In milliseconds. */
const lookEvery = 2_000;

type Interfaces = ReturnType<typeof os.networkInterfaces>;

/** Such an address is there without a network too: `169.254.0.0/16` and `fe80::/10`. */
const isLinkLocal = (address: string) => /^169\.254\.|^fe[89ab][\da-f]:/i.test(address);

/** The addresses of this computer that lead out, each with the interface that has it. */
export const leadingOut = (interfaces: Interfaces): string[] =>
  Object.entries(interfaces).flatMap(([name, addresses = []]) =>
    addresses
      .filter(({ internal, address }) => !internal && !isLinkLocal(address))
      .map(({ address }) => `${name} ${address}`),
  );

/**
 * Calls when the computer has an address that it did not have at the last look, so that the
 * network has probably returned. A page hears that too, but on a Mac the app stays open without a
 * window. It asks nobody on the network.
 */
export function watchNetwork(
  onReturned: () => void,
  read: () => Interfaces = () => os.networkInterfaces(),
): void {
  let known: readonly string[] | undefined;
  const look = () => {
    let now: string[];
    try {
      now = leadingOut(read());
    } catch {
      // The system could not say it. The next look compares with what was known before.
      return;
    }
    const isNew = known !== undefined && now.some((one) => !known?.includes(one));
    known = now;
    if (isNew) onReturned();
  };
  look();
  // It alone keeps no process running.
  setInterval(look, lookEvery).unref();
}
