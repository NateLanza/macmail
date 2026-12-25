import { type LookupAddress, lookup } from 'node:dns';
import { type IncomingMessage, request as requestPlainly } from 'node:http';
import { request as requestSecurely } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';
import {
  type LoadedPicture,
  mostPictures,
  type PictureProblem,
  pictureAddress,
  pictureTypeOf,
} from '../shared/pictures.ts';
import type { Clock } from './clock.ts';
import { assertHostAllowed } from './safetyGate.ts';

export const pictureLimits = {
  /** In bytes, for one picture and for all of a message. */
  size: 10_000_000,
  sizeOfAll: 50_000_000,
  /** In milliseconds, for one picture with its redirects and for all of a message. */
  time: 15_000,
  timeOfAll: 60_000,
  atOnce: 6,
  redirects: 5,
} as const;

/** What is kept of the messages that were opened last, in characters. */
const mostKept = 150_000_000;

interface Options {
  clock: Clock;
  /**
   * Lets pictures come from a server on this computer, which the last rule below refuses. Only the
   * demo and the tests have such servers.
   */
  allowsThisComputer?: boolean;
  limits?: Partial<Record<keyof typeof pictureLimits, number>>;
  /** Only tests replace it. */
  resolve?: (host: string) => Promise<LookupAddress[]>;
}

class PictureError extends Error {
  readonly problem: PictureProblem;

  constructor(problem: PictureProblem) {
    super(problem);
    this.problem = problem;
  }
}

/**
 * Loads the pictures that a message shows from the internet. This is the only place in the app that
 * contacts a server which its user did not add, and each address passes three rules first, also
 * after a redirect: it begins with http or https, its host passes the safety gate, and what the
 * name leads to is on the internet, and not on this computer or in the user's own network. The
 * request says nothing about the user or the app.
 */
export class RemotePictures {
  readonly #options: Options;
  readonly #limits: Record<keyof typeof pictureLimits, number>;
  /** By message and address, the message that was opened last at the end. Only what has worked. */
  readonly #kept = new Map<number, Map<string, Promise<string>>>();
  readonly #sizes = new Map<number, number>();

  constructor(options: Options) {
    this.#options = options;
    this.#limits = { ...pictureLimits, ...options.limits };
  }

  /** Never asks for a picture of a message twice, unless it did not come. */
  async load(message: number, addresses: readonly string[]): Promise<LoadedPicture[]> {
    const { clock } = this.#options;
    const all = [...new Set(addresses)];
    const known = this.#kept.get(message) ?? new Map<string, Promise<string>>();
    this.#kept.delete(message);
    this.#kept.set(message, known);
    const end = new AbortController();
    const timer = clock.after(this.#limits.timeOfAll, () => end.abort());
    const waiting = all.slice(0, mostPictures);
    const results = new Map<string, LoadedPicture['result']>();
    const work = async () => {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
        results.set(next, await this.#loadOne(message, known, next, end.signal));
      }
    };
    await Promise.all(Array.from({ length: this.#limits.atOnce }, work));
    timer.cancel();
    this.#forgetOldest(message);
    return all.map((address) => ({
      address,
      result: results.get(address) ?? { problem: 'too-many' },
    }));
  }

  async #loadOne(
    message: number,
    known: Map<string, Promise<string>>,
    address: string,
    end: AbortSignal,
  ): Promise<LoadedPicture['result']> {
    try {
      const picture = known.get(address) ?? this.#fetch(message, address, end);
      known.set(address, picture);
      return { data: await picture };
    } catch (error) {
      known.delete(address);
      return { problem: error instanceof PictureError ? error.problem : 'failed' };
    }
  }

  #forgetOldest(newest: number): void {
    for (const id of this.#kept.keys()) {
      const all = [...this.#sizes.values()].reduce((sum, size) => sum + size, 0);
      if (all <= mostKept || id === newest) return;
      this.#kept.delete(id);
      this.#sizes.delete(id);
    }
  }

  async #fetch(message: number, address: string, end: AbortSignal): Promise<string> {
    const stop = new AbortController();
    const timer = this.#options.clock.after(this.#limits.time, () => stop.abort());
    const signal = AbortSignal.any([stop.signal, end]);
    const tooLate = new Promise<never>((_, reject) => {
      const giveUp = () => reject(new PictureError('too-slow'));
      if (signal.aborted) giveUp();
      else signal.addEventListener('abort', giveUp, { once: true });
    });
    try {
      const picture = await Promise.race([this.#follow(address, signal), tooLate]);
      const size = (this.#sizes.get(message) ?? 0) + picture.length;
      if (size * 0.75 > this.#limits.sizeOfAll) throw new PictureError('too-large');
      this.#sizes.set(message, size);
      return picture;
    } finally {
      timer.cancel();
    }
  }

  /** Goes from redirect to redirect, and checks each address as if it stood in the message. */
  async #follow(address: string, signal: AbortSignal): Promise<string> {
    let next = address;
    for (let redirects = 0; redirects <= this.#limits.redirects; redirects += 1) {
      const checked = pictureAddress(next);
      if (checked === undefined) throw new PictureError('refused-address');
      const url = new URL(checked);
      const host = url.hostname.replace(/^\[|\]$/g, '');
      try {
        assertHostAllowed(host);
      } catch {
        throw new PictureError('refused-by-version');
      }
      const addresses = await this.#resolve(host);
      if (signal.aborted) throw new PictureError('too-slow');
      const answer = await ask(url, host, addresses, signal);
      try {
        const { statusCode = 0, headers } = answer;
        if (statusCode === 200) return await this.#read(answer);
        const isRedirect = [301, 302, 303, 307, 308].includes(statusCode);
        if (!isRedirect || !headers.location) throw new PictureError('failed');
        if (!URL.canParse(headers.location, url.href)) throw new PictureError('refused-address');
        next = new URL(headers.location, url).href;
      } finally {
        answer.destroy();
      }
    }
    throw new PictureError('failed');
  }

  /** Where the name leads, if a message may load something from there. */
  async #resolve(host: string): Promise<LookupAddress[]> {
    const { allowsThisComputer = false, resolve = lookUp } = this.#options;
    const family = isIP(host);
    const addresses = family ? [{ address: host, family }] : await resolve(host);
    const isRight = ({ address }: LookupAddress) =>
      isOnInternet(address) || (allowsThisComputer && isLoopback(address));
    if (addresses.length === 0) throw new PictureError('failed');
    // One wrong address is enough, or a name could lead to a right one and to a wrong one.
    if (!addresses.every(isRight)) throw new PictureError('refused-address');
    return addresses;
  }

  async #read(answer: IncomingMessage): Promise<string> {
    const { size: most } = this.#limits;
    if (Number(answer.headers['content-length'] ?? 0) > most) throw new PictureError('too-large');
    const parts: Buffer[] = [];
    let size = 0;
    let type: string | undefined;
    for await (const part of answer as AsyncIterable<Buffer>) {
      parts.push(part);
      size += part.length;
      if (size > most) throw new PictureError('too-large');
      if (type === undefined && size >= enoughToTell) {
        type = pictureTypeOf(Buffer.concat(parts));
        if (type === undefined) throw new PictureError('not-a-picture');
      }
    }
    const content = Buffer.concat(parts);
    // By what it is, because the server can call it anything.
    type ??= pictureTypeOf(content);
    if (type === undefined) throw new PictureError('not-a-picture');
    return `data:${type};base64,${content.toString('base64')}`;
  }
}

/** So many bytes say what kind of file it is. */
const enoughToTell = 40;

const lookUp = (host: string) => promisify(lookup)(host, { all: true });

/** Connects to these addresses only, so that a name cannot lead elsewhere after it was checked. */
function ask(
  url: URL,
  host: string,
  addresses: LookupAddress[],
  signal: AbortSignal,
): Promise<IncomingMessage> {
  const isSecure = url.protocol === 'https:';
  const options = {
    method: 'GET',
    host,
    port: Number(url.port) || (isSecure ? 443 : 80),
    path: `${url.pathname}${url.search}`,
    headers: { host: url.host, accept: 'image/*' },
    // Nothing of a connection is used again, so no server can tell that two belong together.
    agent: false,
    autoSelectFamily: true,
    lookup: (_: string, __: object, answer: (error: null, all: LookupAddress[]) => void) =>
      answer(null, addresses),
    signal,
  };
  return new Promise((resolve, reject) => {
    const request = isSecure
      ? requestSecurely({ ...options, ...(isIP(host) ? {} : { servername: host }) }, resolve)
      : requestPlainly(options, resolve);
    request.on('error', reject);
    request.end();
  });
}

const blockList = (ranges: readonly [string, number][]) => {
  const list = new BlockList();
  for (const [address, bits] of ranges) {
    list.addSubnet(address, bits, address.includes(':') ? 'ipv6' : 'ipv4');
  }
  return list;
};

const loopback = blockList([
  ['127.0.0.0', 8],
  ['::1', 128],
]);

/** Addresses that are for this computer, a private network, one link, many at once, or nobody. */
const notOnInternet = blockList([
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
  // These two hold an IPv4 address, which could be any of those above.
  ['2001::', 23],
  ['2002::', 16],
  ['2001:db8::', 32],
]);

/** All addresses of the internet's sixth version are in this range so far. */
const givenOut = blockList([['2000::', 3]]);

const typeOf = (address: string) => (isIP(address) === 6 ? 'ipv6' : 'ipv4');

const isLoopback = (address: string) => loopback.check(address, typeOf(address));

export function isOnInternet(address: string): boolean {
  const type = typeOf(address);
  if (type === 'ipv6' && !givenOut.check(address, type)) return false;
  if (notOnInternet.check(address, type)) return false;
  const own = Object.values(networkInterfaces()).flatMap((all) => all ?? []);
  return !own.some((one) => one.address === address);
}
