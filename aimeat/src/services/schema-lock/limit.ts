/**
 * @file src/services/schema-lock/limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many schema locks one account holds on its own records at most, and the refusal of a
 *   change that would go over it (rule 6 of services/schema-lock-rule.ts).
 *
 *   ASKED TWICE. accountLockLimitRefusal() asks before anything is written, for ALL the locks a change
 *   adds together: a cortex or a package brings many, and asking per lock compares each one with the
 *   same stored count. The store asks again when it writes (Storage.setAccountSchemas), in one step with
 *   the write, because two requests can both pass the first question at the last free place.
 *
 *   A change that leaves the account with no more locks than before is never refused.
 *
 *   AN ACCOUNT OVER THE LIMIT FROM BEFORE IT. Until 2026-12-25 nothing limited the locks of one account.
 *   The step that moves them to their accounts (move-to-accounts.ts) records, for an account it leaves with
 *   the limit or more, how many it holds: `schema-locks.kept` in the account's service namespace, which no
 *   principal writes and the account's erasure removes. That number is the account's own limit from then on,
 *   so a redeploy that removes all its locks and sets as many again fits (accountLockMax). It never grows
 *   by a lock the account sets (Jouni, 2026-12-25). A node whose id is one word keeps no such record.
 * @structure MAX_ACCOUNT_LOCKS · LockRow · SchemaLockLimitError · accountLockLimit() · accountLockMax() ·
 *   keepAccountLockCount() · accountLockLimitRefusal()
 * @usage
 *   const full = await accountLockLimitRefusal(storage, config.nodeId, account, [{ keyPattern, applyTo }]);
 * @version-history
 *   v1.2.0 — 2026-12-25 — The limit is 5000, not 500 (Jouni, 2026-12-25).
 *   v1.1.0 — 2026-12-25 — accountLockMax(): an account over the limit from before it keeps its number.
 *   v1.0.0 — 2026-12-25 — Initial; the limit and its message moved from services/schema-lock-rule.ts.
 */
import type { SchemaRecord, Storage } from '../../storage/interface.js';
import { isValidGHII } from '../../utils/gaii.js';
import { serviceRecords } from '../service-records.js';

/**
 * How many locks one account holds on its own records at most, unless it held more when its locks moved to
 * it (accountLockMax). Every write of the account compares its key with them all: 0.4 ms for 5000 locks,
 * 1.3 ms when a fifth of them are wildcards.
 */
export const MAX_ACCOUNT_LOCKS = 5000;

const KEPT_KEY = 'kept';
const keptCounts = (storage: Storage) => serviceRecords<{ held: number }>(storage, 'schema-locks.', {
  parse: v => (Number.isInteger((v as { held?: unknown } | null)?.held) ? v as { held: number } : null),
});

/** How many locks this account can hold: MAX_ACCOUNT_LOCKS, or the larger number it held at the move. */
export async function accountLockMax(storage: Storage, nodeId: string, account: string): Promise<number> {
  const ghii = `${account}@${nodeId}`;
  const kept = isValidGHII(ghii) ? await keptCounts(storage).get(ghii, KEPT_KEY) : null;
  return Math.max(MAX_ACCOUNT_LOCKS, kept?.held ?? 0);
}

/** The move's record for one account, written only when the account holds the limit or more. */
export async function keepAccountLockCount(storage: Storage, nodeId: string, account: string, held: number): Promise<void> {
  const ghii = `${account}@${nodeId}`;
  if (held < MAX_ACCOUNT_LOCKS || !isValidGHII(ghii)) return;
  await keptCounts(storage).update(ghii, KEPT_KEY, live => ({ held: Math.max(held, live?.held ?? 0) }));
}

export type LockRow = Pick<SchemaRecord, 'keyPattern' | 'applyTo'>;

/** One lock row's name inside a set. */
export const lockRowKey = (r: LockRow): string => `${r.applyTo} ${r.keyPattern}`;

export interface LockLimitRefusal { status: 413; code: 'QUOTA_EXCEEDED'; message: string; details: { limit: number } }

/** The refusal every code path gives at the limit, which is `max` for this account (accountLockMax). */
export function accountLockLimit(max: number): LockLimitRefusal {
  return {
    status: 413, code: 'QUOTA_EXCEEDED',
    message: `This account can hold ${max} structure locks, and this would take it over that. Remove some you no longer need, or lock a key family (such as "notes") in place of single keys.`,
    details: { limit: max },
  };
}

/** Thrown by a cortex activation when the store had no room left for its locks; nothing was written. */
export class SchemaLockLimitError extends Error {
  readonly refusal: LockLimitRefusal;
  constructor(max: number) {
    const refusal = accountLockLimit(max);
    super(refusal.message);
    this.refusal = refusal;
    this.name = 'SchemaLockLimitError';
  }
}

/** Whether `account` has room for `adds` once `leaves` are gone, or the refusal. Reads only. */
export async function accountLockLimitRefusal(
  storage: Storage, nodeId: string, account: string, adds: readonly LockRow[], leaves: readonly LockRow[] = [],
): Promise<LockLimitRefusal | null> {
  if (adds.length === 0) return null;
  const rows = new Set((await storage.listAccountSchemas(account)).map(lockRowKey));
  const before = rows.size;
  for (const r of leaves) rows.delete(lockRowKey(r));
  for (const r of adds) rows.add(lockRowKey(r));
  if (rows.size <= MAX_ACCOUNT_LOCKS || rows.size <= before) return null;
  const max = await accountLockMax(storage, nodeId, account);
  return rows.size > max ? accountLockLimit(max) : null;
}
