/** For tests with far more mail than anyone would deliver to a fake server. */
import { join } from 'node:path';
import { expect, type Page } from 'playwright/test';
import { Cache } from '../../src/engine/cache/cache.ts';
import { openCache } from '../../src/engine/cache/schema.ts';
import type { DemoAccount } from './app.ts';

/** Puts a folder of this size into the cache of the app, which is not running. */
export function writeBigInbox(userData: string, account: DemoAccount, count: number): void {
  const database = openCache(join(userData, 'demo', 'cache.db'));
  const cache = new Cache(database);
  const inbox = cache.folders(account).find(({ path }) => path === 'INBOX');
  if (!inbox?.state) throw new Error('There is no Inbox to fill');
  const newest = Date.now();
  const messages = Array.from({ length: count }, (_, index) => ({
    uid: index + 1,
    flags: index % 3 === 0 ? [] : ['\\Seen'],
    gmailId: account === 'demo-gmail' ? String(1_000_000 + index) : null,
    date: newest - (count - index) * 600_000,
    headers: {
      size: 2_000,
      hasAttachments: index % 5 === 0,
      subject: `Mail ${index + 1}`,
      from: [{ name: `Person ${index % 97}`, address: `person-${index % 97}@example.com` }],
      to: [{ name: 'Kim Example', address: 'kim@example.com' }],
      cc: [],
      bcc: [],
      replyTo: [],
      sentAt: null,
      messageId: `<big-${index}-${account}@example.com>`,
      inReplyTo: null,
      references: [],
    },
  }));
  const state = { ...inbox.state, uidNext: count + 1, total: count, unread: Math.ceil(count / 3) };
  cache.replaceFolder(account, inbox.id, messages, state);
  database.close();
}

/**
 * Looks at every frame which places in the list are in sight, and how long each has had no finished
 * row. The time between two frames counts too, so a window that hangs is noticed.
 */
export async function watchRows(window: Page, count: number): Promise<void> {
  await window.evaluate(`(() => {
    const list = document.getElementById('messages');
    const height = list.querySelector('.row').offsetHeight;
    const seen = { emptyFor: 0, frame: 0, frames: 0, places: 0 };
    globalThis.seen = seen;
    let emptySince = new Map();
    let last = performance.now();
    const look = () => {
      const now = performance.now();
      const { scrollTop, clientHeight } = list;
      const filled = new Set();
      for (const one of list.querySelectorAll('.row')) {
        if (one.querySelector('.subject')) filled.add(Number(one.getAttribute('aria-posinset')) - 1);
      }
      const still = new Map();
      const end = Math.min(${count}, Math.ceil((scrollTop + clientHeight) / height));
      for (let place = Math.floor(scrollTop / height); place < end; place += 1) {
        seen.places += 1;
        const since = emptySince.get(place) ?? last;
        if (emptySince.has(place)) seen.emptyFor = Math.max(seen.emptyFor, now - since);
        if (!filled.has(place)) still.set(place, since);
      }
      emptySince = still;
      seen.frame = Math.max(seen.frame, now - last);
      seen.frames += 1;
      last = now;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  })()`);
}

/** Says what was seen since the last time, and fails when a row was empty for too long. */
export async function reportEmptyRows(window: Page, what: string): Promise<void> {
  const seen = await window.evaluate<{ emptyFor: number; frame: number; frames: number }>(
    `(() => { const now = { ...seen }; Object.assign(seen, { emptyFor: 0, frame: 0, frames: 0 }); return now; })()`,
  );
  const place = await window.evaluate<number>(`document.getElementById('messages').scrollTop`);
  const text = `empty for ${Math.round(seen.emptyFor)} ms at most, longest frame ${Math.round(seen.frame)} ms`;
  console.log(`${what}: ${text}, ${seen.frames} frames, at ${place}`);
  expect(seen.frames).toBeGreaterThan(20);
  expect(seen.emptyFor).toBeLessThan(200);
}
