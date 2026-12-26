/**
 * @file src/storage/schema-lock-cache.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Process-level cache of the schema locks. `findApplicableSchema` runs on EVERY memory
 *   write (validateMemoryWrite), so it matches in memory and reads the database only after a change
 *   or a short lifetime.
 *
 *   THREE PARTS. The node-wide locks are one list. The locks of ordinary accounts are kept per account and
 *   read when that account's namespace is written, because a node may have tens of thousands of
 *   accounts and a write needs one account's locks. An account with no lock is kept as an empty list,
 *   so it costs one query in a lifetime too. Both lists hold the locks WITHOUT their schemas: a schema is
 *   read when its lock governs a key, and the read ones are the third part, bounded by their size. Until
 *   2026-12-26 the lists held every schema, and one account's few large locks took more memory than the
 *   process has at the next write of anybody.
 *
 *   The lifetime is a safety net for another process on the same database; setSchema and deleteSchema
 *   drop what they changed at once. A read that a change overtook is not kept (lockCacheChanges).
 * @structure lockCacheChanges() · getCachedSchemaLocks() · setCachedSchemaLocks() · getCachedAccountLocks() ·
 *   setCachedAccountLocks() · getCachedLock() · setCachedLock() · invalidateSchemaLockCache(account?)
 * @usage storage/schema-lock-find.ts, which both providers call.
 * @version-history
 *   v1.3.0 — 2026-12-26 — The lists hold no schema; a schema is kept once its lock governed a key, in a
 *     bounded number of bytes (security review portion 72, F-7e4aeccbbb and F-8b85baf2ef).
 *   v1.2.0 — 2026-12-26 — The locks of all accounts together are bounded too: one account can hold 5000.
 *   v1.1.0 — 2026-12-25 — The locks of one account, kept per account (Core 6.6).
 *   v1.0.0 — 2026-07-15 — Initial: cache schema locks to keep findApplicableSchema off the DB per write.
 */
import type { SchemaLockHead, SchemaRecord } from './interface.js';
import { lockBytes } from './schema-lock-size.js';

let cached: SchemaLockHead[] | null = null;
let loadedAtMs = 0;
const TTL_MS = 30_000;

/** The accounts held at most. A full map is emptied: the next write of each account reads its row again. */
const MAX_ACCOUNTS = 5_000;
/** The locks held at most over all accounts, by the same rule. */
export const MAX_CACHED_ACCOUNT_LOCKS = 50_000;
// process-local: a lock another process set or removed is met here after at most TTL_MS, as with the node-wide ones.
const byAccount = new Map<string, { locks: SchemaLockHead[]; at: number }>();
// process-local: nothing breaks; it counts what this process holds in byAccount.
let accountLocksHeld = 0;

/**
 * The size of the schemas held at most, by the same rule. 8 MB is some thousands of ordinary schemas (2 kB
 * each), and a parsed schema takes up to about twenty times its text, so at most some 160 MB of memory.
 */
export const MAX_CACHED_SCHEMA_BYTES = 8 * 1024 * 1024;
// process-local: as with the lists, another process's change is met here after at most TTL_MS.
const governed = new Map<string, { lock: SchemaRecord; bytes: number; at: number }>();
// process-local: nothing breaks; it counts what this process holds in governed.
let schemaBytesHeld = 0;

// process-local: it orders this process's own reads and writes, and TTL_MS covers the other processes.
let changes = 0;

/**
 * How many times a lock changed. Read it before reading the store and hand it to the setter: what was read
 * before a change, and arrives after it, is not kept.
 */
export function lockCacheChanges(): number {
  return changes;
}

const overtaken = (since: number | undefined): boolean => since !== undefined && since !== changes;

function dropAccount(account: string): void {
  accountLocksHeld -= byAccount.get(account)?.locks.length ?? 0;
  byAccount.delete(account);
}

function dropAllAccounts(): void {
  byAccount.clear();
  accountLocksHeld = 0;
}

function dropSchemas(): void {
  governed.clear();
  schemaBytesHeld = 0;
}

/** The cached node-wide locks, or null if empty/expired (caller loads + {@link setCachedSchemaLocks}). */
export function getCachedSchemaLocks(): SchemaLockHead[] | null {
  if (cached && Date.now() - loadedAtMs < TTL_MS) return cached;
  return null;
}

/** Populate the cache with the node-wide locks just loaded from storage. */
export function setCachedSchemaLocks(locks: SchemaLockHead[], since?: number): void {
  if (overtaken(since)) return;
  cached = locks;
  loadedAtMs = Date.now();
}

/** The cached locks of one account, or null if not held or expired. */
export function getCachedAccountLocks(account: string): SchemaLockHead[] | null {
  const held = byAccount.get(account);
  return held && Date.now() - held.at < TTL_MS ? held.locks : null;
}

/** Keep the locks of one account just loaded from storage. */
export function setCachedAccountLocks(account: string, locks: SchemaLockHead[], since?: number): void {
  if (overtaken(since)) return;
  dropAccount(account);
  if (byAccount.size >= MAX_ACCOUNTS || accountLocksHeld + locks.length > MAX_CACHED_ACCOUNT_LOCKS) dropAllAccounts();
  byAccount.set(account, { locks, at: Date.now() });
  accountLocksHeld += locks.length;
}

const schemaKey = (l: Pick<SchemaLockHead, 'account' | 'applyTo' | 'keyPattern'>): string => `${l.account ?? ''} ${l.applyTo} ${l.keyPattern}`;

/** The whole lock behind a list's row, or null if not held or expired. */
export function getCachedLock(head: SchemaLockHead): SchemaRecord | null {
  const held = governed.get(schemaKey(head));
  return held && Date.now() - held.at < TTL_MS ? held.lock : null;
}

/** Keep one whole lock just loaded from storage. One larger than all that is held is read each time. */
export function setCachedLock(lock: SchemaRecord, since?: number): void {
  if (overtaken(since)) return;
  const key = schemaKey(lock);
  const bytes = lockBytes(lock);
  schemaBytesHeld -= governed.get(key)?.bytes ?? 0;
  governed.delete(key);
  if (bytes > MAX_CACHED_SCHEMA_BYTES) return;
  if (schemaBytesHeld + bytes > MAX_CACHED_SCHEMA_BYTES) dropSchemas();
  governed.set(key, { lock, bytes, at: Date.now() });
  schemaBytesHeld += bytes;
}

/**
 * Drop what a write changed, so a new or removed lock takes effect at once: the locks of `account`, or
 * without one the node-wide list and every account's. The schemas go with either.
 */
export function invalidateSchemaLockCache(account?: string): void {
  changes++;
  dropSchemas();
  if (account !== undefined) { dropAccount(account); return; }
  cached = null;
  dropAllAccounts();
}
