/**
 * @file test/helpers/unfinished-purchase.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The moment in a membership purchase when everything is written and nothing is committed yet: a
 *   test makes the purchase fail there, or lets somebody else change something at that moment. A purchase writes
 *   the subscription, the member's row and the free access in one transaction (services/app/member-approve.ts).
 * @structure watchPurchase
 * @usage const w = watchPurchase(shop.storage, { fails: true }); await expect(buy()).rejects.toThrow(); w.restore();
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43).
 */
import { vi } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';

export interface PurchaseWatch {
  /** Resolves when the member's row and what follows it are written, before the commit. */
  written: Promise<void>;
  /** Whether the moment came. */
  reached(): boolean;
  restore(): void;
}

/**
 * Watch the next purchase of `storage`. With `fails`, the database goes away at the moment. `look` reads what is
 * written so far, as a step of the purchase's own transaction. A change by somebody else is started by the test
 * with `written.then(…)`, and awaited after the purchase: it waits for the transaction, as in another request.
 */
export function watchPurchase(storage: Storage, opts: { fails: boolean; look?: () => Promise<void> }): PurchaseWatch {
  let rowSeen = false;
  let reached = false;
  let depth = 0;
  let tell = (): void => undefined;
  const written = new Promise<void>(r => { tell = r; });
  const real = {
    transaction: storage.transaction.bind(storage) as <T>(fn: () => Promise<T>) => Promise<T>,
    ver: storage.setMemoryIfVersion.bind(storage), create: storage.createMemoryIfAbsent.bind(storage),
  };
  const see = (r: { value: unknown }): void => {
    const v = r.value as { appId?: string; owner?: string; paid?: unknown } | null;
    if (v?.appId && v.owner && v.paid) rowSeen = true;
  };
  const spies = [
    vi.spyOn(storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => { const out = await real.ver(r, v); see(r); return out; }),
    vi.spyOn(storage, 'createMemoryIfAbsent').mockImplementation(async (r) => { const out = await real.create(r); see(r); return out; }),
    vi.spyOn(storage, 'transaction').mockImplementation((async (fn: () => Promise<unknown>) => real.transaction(async () => {
      depth++;
      try {
        const out = await fn();
        if (depth > 1 || !rowSeen || reached) return out;
        reached = true;
        await opts.look?.();
        tell();
        if (opts.fails) throw new Error('the database is away');
        return out;
      } finally { depth--; }
    })) as typeof storage.transaction),
  ];
  return { written, reached: () => reached, restore: () => { for (const s of spies) s.mockRestore(); } };
}
