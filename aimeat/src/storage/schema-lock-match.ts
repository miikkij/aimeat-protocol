/**
 * @file src/storage/schema-lock-match.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which schema lock governs a memory key, out of the locks that may: the node-wide ones and
 *   those of the account whose namespace the key is in. Pure, and shared by both storage providers'
 *   findApplicableSchema, so SQLite and PostgreSQL answer alike.
 *
 *   THE ORDER (Core 6.6): an exact lock on the key, then the matching wildcard lock with the most
 *   segments, then the longest plain prefix. Between two locks of equal rank the first in the list
 *   governs, and the caller puts the node-wide locks first.
 * @structure governingLock(locks, memoryKey)
 * @usage return governingLock([...nodeWide, ...ofTheAccount], memoryKey);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved from the two providers' findApplicableSchema, unchanged.
 */
import type { SchemaRecord } from './interface.js';
import { matchWildcardPattern } from './pattern-utils.js';

/** The lock that governs `memoryKey`, or null. */
export function governingLock(locks: readonly SchemaRecord[], memoryKey: string): SchemaRecord | null {
  // 1. An exact lock on the key.
  const exact = locks.find(l => l.applyTo === 'exact' && l.keyPattern === memoryKey);
  if (exact) return exact;

  // 2. The matching wildcard lock with the most segments (profile.*.interests).
  const prefixLocks = locks.filter(l => l.applyTo === 'prefix');
  let bestWildcard: SchemaRecord | null = null;
  let bestSegments = 0;
  for (const record of prefixLocks) {
    if (!record.keyPattern.includes('*')) continue;
    if (matchWildcardPattern(record.keyPattern, memoryKey)) {
      const segments = record.keyPattern.split('.').length;
      if (segments > bestSegments) { bestWildcard = record; bestSegments = segments; }
    }
  }
  if (bestWildcard) return bestWildcard;

  // 3. The longest plain prefix.
  const parts = memoryKey.split('.');
  for (let i = parts.length - 1; i >= 1; i--) {
    const prefix = parts.slice(0, i).join('.');
    const row = prefixLocks.find(l => l.keyPattern === prefix);
    if (row) return row;
  }
  return null;
}
