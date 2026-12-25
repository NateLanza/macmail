import type { AccountKind } from '../../shared/settings.ts';
import type { Cache } from '../cache/cache.ts';
import type { Clock } from '../clock.ts';

interface Limit {
  bytes: number;
  /** How far back downloads count. */
  minutes: number;
}

const megabyte = 1_000_000;
const minute = 60_000;

/**
 * Well under what the providers allow, because an account that goes over is blocked for every mail
 * program its owner has.
 */
const limits: Record<AccountKind, Limit | undefined> = {
  gmail: { bytes: 1000 * megabyte, minutes: 24 * 60 },
  zoho: { bytes: 100 * megabyte, minutes: 15 },
  other: undefined,
};

/** Counts what an account downloads, in `cache.db`, so that a restart does not forget it. */
export class DownloadBudget {
  readonly #cache: Cache;
  readonly #clock: Clock;
  readonly #account: string;
  readonly #limit: Limit | undefined;

  constructor(cache: Cache, clock: Clock, account: string, kind: AccountKind) {
    this.#cache = cache;
    this.#clock = clock;
    this.#account = account;
    this.#limit = limits[kind];
  }

  count(bytes: number): void {
    if (!this.#limit || bytes <= 0) return;
    const now = this.#minute();
    this.#cache.addDownload(this.#account, now, bytes, now - this.#limit.minutes);
  }

  /** How long background downloads have to wait, in milliseconds. 0 when they can go on. */
  wait(): number {
    if (!this.#limit) return 0;
    const { bytes, minutes } = this.#limit;
    // A minute counts until its last moment is out of the period.
    const used = this.#cache.downloads(this.#account, this.#minute() - minutes);
    let total = used.reduce((sum, entry) => sum + entry.bytes, 0);
    for (const entry of used) {
      if (total < bytes) break;
      total -= entry.bytes;
      if (total < bytes) return (entry.minute + minutes + 1) * minute - this.#clock.now();
    }
    return 0;
  }

  #minute(): number {
    return Math.floor(this.#clock.now() / minute);
  }
}
