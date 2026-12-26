/**
 * @file src/storage/schema-lock-find.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The lock that governs a memory key, with its schema: the one findApplicableSchema of both
 *   storage providers. It runs on every memory write, so it picks the lock out of the cached lists, which
 *   hold no schema, and reads the schema of the picked one alone (storage/schema-lock-cache.ts). A write
 *   under no lock reads nothing once the lists are there, and one under a lock reads one row in a lifetime.
 * @structure findGoverningLock(store, memoryKey, account?)
 * @usage return findGoverningLock(this, memoryKey, account);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved out of the two providers; the schema is read once its lock governs
 *     (security review portion 72, F-7e4aeccbbb).
 */
import type { SchemaRecord } from './interface.js';
import type { SchemaRepository } from './repositories/schema.repository.js';
import {
  getCachedAccountLocks, getCachedLock, getCachedSchemaLocks, invalidateSchemaLockCache, lockCacheChanges,
  setCachedAccountLocks, setCachedLock, setCachedSchemaLocks,
} from './schema-lock-cache.js';
import { governingLock } from './schema-lock-match.js';

type LockStore = Pick<SchemaRepository, 'listSchemas' | 'listAccountSchemas' | 'getSchema'>;

export async function findGoverningLock(store: LockStore, memoryKey: string, account?: string): Promise<SchemaRecord | null> {
  // A lock that another process removed is in the list and no longer in the store: the lists are read
  // again, and what governs then is the answer.
  for (let attempt = 0; attempt < 2; attempt++) {
    let since = lockCacheChanges();
    let nodeWide = getCachedSchemaLocks();
    if (!nodeWide) { nodeWide = await store.listSchemas(undefined, { heads: true }); setCachedSchemaLocks(nodeWide, since); }
    let own = account ? getCachedAccountLocks(account) : [];
    if (account && !own) {
      since = lockCacheChanges();
      own = await store.listAccountSchemas(account, undefined, { heads: true });
      setCachedAccountLocks(account, own, since);
    }
    const head = governingLock([nodeWide, own ?? []], memoryKey);
    if (!head) return null;
    const held = getCachedLock(head);
    if (held) return held;
    since = lockCacheChanges();
    const lock = await store.getSchema(head.keyPattern, head.applyTo, head.account);
    if (lock) { setCachedLock(lock, since); return lock; }
    invalidateSchemaLockCache();
  }
  return null;
}
