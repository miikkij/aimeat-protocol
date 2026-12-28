/**
 * @file src/storage/schema-lock-size.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How large a schema lock is, and whether new locks fit in the limits of the account or the
 *   organism that holds them. Pure, and shared by both storage providers and the services, so SQLite and
 *   PostgreSQL decide alike.
 *
 *   THE SIZE is the UTF-8 length of the schema and the semantic context as JSON.stringify writes them. The
 *   store keeps it beside the lock (`bytes`), because PostgreSQL's own text of a JSONB value is spaced
 *   differently, and because adding up the sizes must not read the schemas. A row from before the column
 *   has none, and the store measures its text.
 *
 *   A LIMIT NEVER TOUCHES WHAT IS THERE. Each one refuses only a change that goes over it and makes that
 *   number larger: a lock stored over a limit stays, governs, and can be set again, made smaller or removed.
 * @structure lockBytes(lock) · lockRowKey(row) · HeldLock · CsmLocksOf · LockLimits · LockLimitHit · lockLimitHit(held, adds, limits)
 * @usage
 *   const hit = lockLimitHit(held, records.map(r => ({ row: lockRowKey(r), bytes: lockBytes(r) })), limits);
 * @version-history
 *   v1.1.0 — 2026-12-28 — CsmLocksOf (security review portion 87, F-1).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-7e4aeccbbb and F-8b85baf2ef). lockRowKey
 *     moved from services/schema-lock/limit.ts.
 */
import type { SchemaRecord } from './interface.js';

/** The size of one lock, in bytes. */
export function lockBytes(lock: Pick<SchemaRecord, 'schemaJson' | 'semanticContext'>): number {
  const size = (v: unknown): number => (v ? Buffer.byteLength(JSON.stringify(v), 'utf8') : 0);
  return size(lock.schemaJson) + size(lock.semanticContext);
}

/** One lock row's name inside the locks of one account, or among the node-wide ones. */
export const lockRowKey = (r: Pick<SchemaRecord, 'keyPattern' | 'applyTo'>): string => `${r.applyTo} ${r.keyPattern}`;

export interface HeldLock { row: string; bytes: number }

/**
 * The node-wide locks under `csm.` that count with one account's own: `records` are the new ones, and the
 * stored ones are found by their holder, who is the account (`account`), the person (`ghii`) or one of
 * their agents (`<agent>#<ghii>`).
 */
export interface CsmLocksOf { account: string; ghii: string; records: readonly SchemaRecord[] }

/** What one account's own locks, or one organism's, may come to. A limit left out is not asked. */
export interface LockLimits {
  /** How many locks. */
  locks?: number;
  /** The size of all of them together. */
  totalBytes?: number;
  /** The size of one. */
  lockBytes?: number;
}

/** Which limit a change would go over. */
export type LockLimitHit = 'locks' | 'totalBytes' | 'lockBytes';

/** The limit that storing `adds` beside `held` would go over, or null. Of two on one row the later counts. */
export function lockLimitHit(held: readonly HeldLock[], adds: readonly HeldLock[], limits: LockLimits): LockLimitHit | null {
  const after = new Map(held.map(h => [h.row, h.bytes]));
  let before = 0;
  for (const bytes of after.values()) before += bytes;
  const rows = after.size;
  let total = before;
  for (const add of new Map(adds.map(a => [a.row, a])).values()) {
    const old = after.get(add.row) ?? 0;
    if (limits.lockBytes !== undefined && add.bytes > limits.lockBytes && add.bytes > old) return 'lockBytes';
    total += add.bytes - old;
    after.set(add.row, add.bytes);
  }
  if (limits.locks !== undefined && after.size > limits.locks && after.size > rows) return 'locks';
  if (limits.totalBytes !== undefined && total > limits.totalBytes && total > before) return 'totalBytes';
  return null;
}
