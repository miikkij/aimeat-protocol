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
 * @structure MAX_ACCOUNT_LOCKS · LockRow · SchemaLockLimitError · accountLockLimit() · accountLockLimitRefusal()
 * @usage
 *   const full = await accountLockLimitRefusal(storage, account, [{ keyPattern, applyTo }]);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial; the limit and its message moved from services/schema-lock-rule.ts.
 */
import type { SchemaRecord, Storage } from '../../storage/interface.js';

/** How many locks one account holds on its own records at most. Every write of the account reads them all. */
export const MAX_ACCOUNT_LOCKS = 500;

export type LockRow = Pick<SchemaRecord, 'keyPattern' | 'applyTo'>;

/** One lock row's name inside a set. */
export const lockRowKey = (r: LockRow): string => `${r.applyTo} ${r.keyPattern}`;

export interface LockLimitRefusal { status: 413; code: 'QUOTA_EXCEEDED'; message: string; details: { limit: number } }

/** The refusal every code path gives at the limit. */
export function accountLockLimit(): LockLimitRefusal {
  return {
    status: 413, code: 'QUOTA_EXCEEDED',
    message: `This account can hold ${MAX_ACCOUNT_LOCKS} structure locks, and this would take it over that. Remove some you no longer need, or lock a key family (such as "notes") in place of single keys.`,
    details: { limit: MAX_ACCOUNT_LOCKS },
  };
}

/** Thrown by a cortex activation when the store had no room left for its locks; nothing was written. */
export class SchemaLockLimitError extends Error {
  readonly refusal = accountLockLimit();
  constructor() { super(accountLockLimit().message); this.name = 'SchemaLockLimitError'; }
}

/** Whether `account` has room for `adds` once `leaves` are gone, or the refusal. Reads only. */
export async function accountLockLimitRefusal(
  storage: Storage, account: string, adds: readonly LockRow[], leaves: readonly LockRow[] = [],
): Promise<LockLimitRefusal | null> {
  if (adds.length === 0) return null;
  const rows = new Set((await storage.listAccountSchemas(account)).map(lockRowKey));
  const before = rows.size;
  for (const r of leaves) rows.delete(lockRowKey(r));
  for (const r of adds) rows.add(lockRowKey(r));
  return rows.size > MAX_ACCOUNT_LOCKS && rows.size > before ? accountLockLimit() : null;
}
