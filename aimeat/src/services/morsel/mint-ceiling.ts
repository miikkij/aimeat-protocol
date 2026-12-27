/**
 * @file src/services/morsel/mint-ceiling.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one daily ceiling on morsels the node adds from nothing: an operator's mint
 *   (POST /v1/admin/mint, services/morsel/morsel.ts mintMorsels) and a sold pacing pack
 *   (commerce/pacing-pack.ts) draw on the same AIMEAT_MAX_OPERATOR_MINT_PER_DAY. A pack is created
 *   inside the existing daily ceiling (decision "Buying pacing capacity with money", 2026-10-11).
 *
 *   WHAT IT REPLACED (feature-list audit 176). The mint counted only mint rows, so after a day of
 *   pack sales the operator could still mint the whole ceiling; and both counted over
 *   listAllTransactions, the newest 10 000 rows, so on a busy day the sum came out too low.
 * @structure DAILY_ADDED_TYPES · addWithinCeiling(storage, ceiling, amount, write) · addedToday(storage)
 * @usage const r = await addWithinCeiling(storage, config.maxOperatorMintPerDay, amount, () => credit()); if (!r.added) refuse();
 * @version-history
 *   v1.1.0 — 2026-12-22 — addWithinCeiling: the sum and the write are one act (security review portion 34, F-1cfb949def).
 *   v1.0.0 — 2026-10-15 — Initial (feature-list audit 176).
 */
import type { Storage } from '../../storage/interface.js';
import { takeLock } from '../ephemeral-claims.js';

/** The ledger types that add morsels from nothing and share the daily ceiling. */
export const DAILY_ADDED_TYPES = ['mint', 'pacing_pack'] as const;

/** How long one addition holds the ceiling when its process stopped, and how long the next one waits for it. */
const HOLD = { standMs: 15_000, waitMs: 20_000 };

/**
 * Add `amount` morsels inside the day's ceiling: `write` runs only when they fit, and no other addition of
 * the node is between the sum and the write. Two additions of the same moment each read the sum before
 * either had written, and both passed the ceiling (security review portion 34, F-1cfb949def).
 */
export async function addWithinCeiling<T>(
  storage: Storage, ceiling: number, amount: number, write: () => Promise<T>,
): Promise<{ added: true; today: number; value: T } | { added: false; today: number }> {
  const lock = await takeLock('morsel-daily-ceiling', 'node', HOLD);
  if (!lock) throw new Error('Other morsels are being added to balances right now, so these were not. Try again in a moment.');
  try {
    const today = await addedToday(storage);
    if (today + amount > ceiling) return { added: false, today };
    return { added: true, today, value: await write() };
  } finally {
    await lock.release();
  }
}

/** Morsels minted and sold since the start of the UTC day, summed by the database. */
export async function addedToday(storage: Storage): Promise<number> {
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  return storage.sumTransactionsSince(DAILY_ADDED_TYPES, dayStart.toISOString());
}
