/**
 * @file src/services/schema-lock/limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many schema locks one account holds on its own records at most, and the refusal of a
 *   change that would go over it (rule 6 of services/schema-lock/rule.ts).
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
 *
 *   THE LOCKS UNDER `csm.` are node-wide, and those the account set count with its own, in number and in size
 *   (Jouni, 2026-12-28). Until then nothing limited them, and every memory write of the node chooses its lock
 *   out of all node-wide ones. Registering a CSM stores its lock without asking (services/csm/csm-service.ts).
 *
 *   THE SIZE of the account's locks has limits too, which are the node's settings (services/place/lock-room.ts).
 *   accountLockLimitRefusal() asks them when it is given the room and the size of each lock.
 * @structure MAX_ACCOUNT_LOCKS · LockRow · SchemaLockLimitError · accountLockLimit() · accountLockMax() ·
 *   keepAccountLockCount() · accountLockLimitRefusal()
 * @usage
 *   const full = await accountLockLimitRefusal(storage, config.nodeId, account, [{ keyPattern, applyTo }]);
 * @version-history
 *   v1.4.0 — 2026-12-28 — The account's locks under `csm.` count too (security review portion 87, F-1).
 *   v1.3.0 — 2026-12-26 — The size of the locks beside their number. The account's locks are read without
 *     their schemas; lockRowKey moved to storage/schema-lock-size.ts, LockLimitRefusal to
 *     services/place/lock-room.ts (security review portion 72, F-8b85baf2ef).
 *   v1.2.0 — 2026-12-25 — The limit is 5000, not 500 (Jouni, 2026-12-25).
 *   v1.1.0 — 2026-12-25 — accountLockMax(): an account over the limit from before it keeps its number.
 *   v1.0.0 — 2026-12-25 — Initial; the limit and its message moved from services/schema-lock/rule.ts.
 */
import type { SchemaRecord, Storage } from '../../storage/interface.js';
import { lockLimitHit, lockRowKey } from '../../storage/schema-lock-size.js';
import { isValidGHII } from '../../utils/gaii.js';
import { isOwnersLock } from '../component-memory/package-component-collisions.js';
import { lockRoomRefusal, type LockLimitRefusal, type LockRoom } from '../place/lock-room.js';
import { serviceRecords } from '../service-records.js';

/**
 * How many locks one account holds at most, on its own records and under `csm.` together, unless it held
 * more when its locks moved to it (accountLockMax). Every write of the account chooses its lock out of them all.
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

/** The refusal every code path gives at the limit, which is `max` for this account (accountLockMax). */
export function accountLockLimit(max: number): LockLimitRefusal {
  return {
    status: 413, code: 'QUOTA_EXCEEDED',
    message: `This account can hold ${max} structure locks, and this would take it over that. Remove some you no longer need, or lock a key family (such as "notes") in place of single keys.`,
    details: { limit: max },
  };
}

/**
 * Thrown when the store had no room left for the locks; nothing was written. A code path that does not catch
 * it answers with the refusal: the global error handler and the MCP tools read `status` and `answerCode`.
 */
export class SchemaLockLimitError extends Error {
  readonly status: number;
  readonly code: string;
  readonly answerCode: string;
  constructor(readonly refusal: LockLimitRefusal) {
    super(refusal.message);
    this.name = 'SchemaLockLimitError';
    this.status = refusal.status;
    this.code = this.answerCode = refusal.code;
  }
}

/**
 * Whether `account` has room for `adds` once `leaves` are gone, or the refusal. Reads only. Without `room`
 * only their number is asked.
 */
export async function accountLockLimitRefusal(
  storage: Storage, nodeId: string, account: string, adds: ReadonlyArray<LockRow & { bytes?: number }>, leaves: readonly LockRow[] = [],
  room?: LockRoom,
): Promise<LockLimitRefusal | null> {
  if (adds.length === 0) return null;
  const ghii = `${account}@${nodeId}`;
  const held = [
    ...await storage.listAccountSchemas(account, undefined, { heads: true }),
    // The node-wide ones this account set under `csm.` count with its own (account.ts lockCountsFor).
    ...(await storage.listSchemas('csm.', { heads: true })).filter(l => isOwnersLock(l.lockedBy, account, ghii)),
  ].map(l => ({ row: lockRowKey(l), bytes: l.bytes ?? 0 }));
  const gone = new Set(leaves.map(lockRowKey));
  const stay = held.filter(h => !gone.has(h.row));
  const after = new Set([...stay.map(h => h.row), ...adds.map(lockRowKey)]).size;
  if (after > MAX_ACCOUNT_LOCKS && after > held.length) {
    const max = await accountLockMax(storage, nodeId, account);
    if (after > max) return accountLockLimit(max);
  }
  if (!room) return null;
  const hit = lockLimitHit(stay, adds.map(a => ({ row: lockRowKey(a), bytes: a.bytes ?? 0 })), { totalBytes: room.totalBytes, lockBytes: room.lockBytes });
  return hit && lockRoomRefusal(hit, room, 'account');
}
