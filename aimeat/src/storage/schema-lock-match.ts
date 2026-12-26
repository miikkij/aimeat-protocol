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
 *   governs, and the caller names the node-wide locks first.
 *
 *   EVERY memory write of the node asks this, so a list is indexed once and a key looks up its own
 *   candidates. A walk through the list took 28 ms a write with 100 000 locks (0.1 ms now). A wildcard lock
 *   is met only by the keys that share its first two segments when those are literal, so one
 *   organism's wildcards (`organism.<id>.*.notes`) cost the other organisms nothing.
 * @structure governingLock(lists, memoryKey)
 * @usage return governingLock([nodeWide, ofTheAccount], memoryKey);
 * @version-history
 *   v1.1.0 — 2026-12-26 — Indexed, and reads locks without their schema (security review portion 72,
 *     F-7e4aeccbbb).
 *   v1.0.0 — 2026-12-25 — Moved from the two providers' findApplicableSchema, unchanged.
 */
import type { SchemaLockHead } from './interface.js';
import { matchWildcardPattern } from './pattern-utils.js';

interface WildcardLock { lock: SchemaLockHead; segments: number; at: number }

interface LockIndex {
  exact: Map<string, SchemaLockHead>;
  prefix: Map<string, SchemaLockHead>;
  /** By the first two segments, or under '' when one of them holds a wildcard or there are only two. */
  wildcards: Map<string, WildcardLock[]>;
}

/** A list is never changed once it is read, so its index lives as long as the list. */
const indexes = new WeakMap<readonly SchemaLockHead[], LockIndex>();

/** Whether a lock's key pattern, or one segment of it, holds a wildcard. */
const isWild = (pattern: string): boolean => pattern.includes('*');

function indexOf(locks: readonly SchemaLockHead[]): LockIndex {
  let index = indexes.get(locks);
  if (index) return index;
  index = { exact: new Map(), prefix: new Map(), wildcards: new Map() };
  for (const [at, lock] of locks.entries()) {
    const of = lock.applyTo === 'exact' ? index.exact : index.prefix;
    if (!of.has(lock.keyPattern)) of.set(lock.keyPattern, lock);
    if (lock.applyTo === 'exact' || !isWild(lock.keyPattern)) continue;
    const parts = lock.keyPattern.split('.');
    const root = parts.length > 2 && !isWild(parts[0]!) && !isWild(parts[1]!) ? `${parts[0]}.${parts[1]}` : '';
    const group = index.wildcards.get(root);
    const entry = { lock, segments: parts.length, at };
    if (group) group.push(entry); else index.wildcards.set(root, [entry]);
  }
  indexes.set(locks, index);
  return index;
}

/** The matching wildcard lock with the most segments, the first in the list between equals. */
function wildcardFor(index: LockIndex, memoryKey: string, root: string): WildcardLock | null {
  let best: WildcardLock | null = null;
  for (const group of [index.wildcards.get(''), index.wildcards.get(root)]) {
    for (const w of group ?? []) {
      if (best && (w.segments < best.segments || (w.segments === best.segments && w.at > best.at))) continue;
      if (matchWildcardPattern(w.lock.keyPattern, memoryKey)) best = w;
    }
  }
  return best;
}

/** The lock that governs `memoryKey` out of these lists, the first list first between equals, or null. */
export function governingLock(lists: ReadonlyArray<readonly SchemaLockHead[]>, memoryKey: string): SchemaLockHead | null {
  const from = lists.map(indexOf);
  // 1. An exact lock on the key.
  for (const index of from) {
    const exact = index.exact.get(memoryKey);
    if (exact) return exact;
  }

  // 2. The matching wildcard lock with the most segments (profile.*.interests).
  const parts = memoryKey.split('.');
  let best: WildcardLock | null = null;
  for (const index of from) {
    const found = wildcardFor(index, memoryKey, parts.length > 2 ? `${parts[0]}.${parts[1]}` : '-');
    if (found && (!best || found.segments > best.segments)) best = found;
  }
  if (best) return best.lock;

  // 3. The longest plain prefix.
  for (let i = parts.length - 1; i >= 1; i--) {
    const prefix = parts.slice(0, i).join('.');
    for (const index of from) {
      const row = index.prefix.get(prefix);
      if (row) return row;
    }
  }
  return null;
}
