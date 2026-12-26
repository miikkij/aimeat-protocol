/**
 * @file src/storage/schema-lock-cache.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Process-level cache of the schema locks. `findApplicableSchema` runs on EVERY memory
 *   write (validateMemoryWrite), so it matches in memory and reads the database only after a change
 *   or a short lifetime.
 *
 *   TWO PARTS. The node-wide locks are one list. The locks of ordinary accounts are kept per account and
 *   read when that account's namespace is written, because a node may have tens of thousands of
 *   accounts and a write needs one account's locks. An account with no lock is kept as an empty list,
 *   so it costs one query in a lifetime too.
 *
 *   The lifetime is a safety net for another process on the same database; setSchema and deleteSchema
 *   drop what they changed at once.
 * @structure getCachedSchemaLocks() · setCachedSchemaLocks() · getCachedAccountLocks() ·
 *   setCachedAccountLocks() · invalidateSchemaLockCache(account?)
 * @usage
 *   let locks = getCachedSchemaLocks();
 *   if (!locks) { locks = await this.listSchemas(); setCachedSchemaLocks(locks); }
 * @version-history
 *   v1.2.0 — 2026-12-26 — The locks of all accounts together are bounded too: one account can hold 5000.
 *   v1.1.0 — 2026-12-25 — The locks of one account, kept per account (Core 6.6).
 *   v1.0.0 — 2026-07-15 — Initial: cache schema locks to keep findApplicableSchema off the DB per write.
 */
import type { SchemaRecord } from './interface.js';

let cached: SchemaRecord[] | null = null;
let loadedAtMs = 0;
const TTL_MS = 30_000;

/** The accounts held at most. A full map is emptied: the next write of each account reads its row again. */
const MAX_ACCOUNTS = 5_000;
/** The locks held at most over all accounts, by the same rule. */
export const MAX_CACHED_ACCOUNT_LOCKS = 50_000;
// process-local: a lock another process set or removed is met here after at most TTL_MS, as with the node-wide ones.
const byAccount = new Map<string, { locks: SchemaRecord[]; at: number }>();
// process-local: nothing breaks; it counts what this process holds in byAccount.
let accountLocksHeld = 0;

function dropAccount(account: string): void {
  accountLocksHeld -= byAccount.get(account)?.locks.length ?? 0;
  byAccount.delete(account);
}

function dropAllAccounts(): void {
  byAccount.clear();
  accountLocksHeld = 0;
}

/** The cached node-wide locks, or null if empty/expired (caller loads + {@link setCachedSchemaLocks}). */
export function getCachedSchemaLocks(): SchemaRecord[] | null {
  if (cached && Date.now() - loadedAtMs < TTL_MS) return cached;
  return null;
}

/** Populate the cache with the node-wide locks just loaded from storage. */
export function setCachedSchemaLocks(locks: SchemaRecord[]): void {
  cached = locks;
  loadedAtMs = Date.now();
}

/** The cached locks of one account, or null if not held or expired. */
export function getCachedAccountLocks(account: string): SchemaRecord[] | null {
  const held = byAccount.get(account);
  return held && Date.now() - held.at < TTL_MS ? held.locks : null;
}

/** Keep the locks of one account just loaded from storage. */
export function setCachedAccountLocks(account: string, locks: SchemaRecord[]): void {
  dropAccount(account);
  if (byAccount.size >= MAX_ACCOUNTS || accountLocksHeld + locks.length > MAX_CACHED_ACCOUNT_LOCKS) dropAllAccounts();
  byAccount.set(account, { locks, at: Date.now() });
  accountLocksHeld += locks.length;
}

/**
 * Drop what a write changed, so a new or removed lock takes effect at once: the locks of `account`, or
 * without one the node-wide list and every account's.
 */
export function invalidateSchemaLockCache(account?: string): void {
  if (account !== undefined) { dropAccount(account); return; }
  cached = null;
  dropAllAccounts();
}
