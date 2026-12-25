/**
 * @file test/unit/schema-lock-cache.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The process cache of account schema locks holds a bounded number of locks over all accounts.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { SchemaRecord } from '../../src/storage/interface.js';
import { getCachedAccountLocks, invalidateSchemaLockCache, MAX_CACHED_ACCOUNT_LOCKS, setCachedAccountLocks } from '../../src/storage/schema-lock-cache.js';

const locks = (n: number) => Array.from({ length: n }, (_, i) => ({ keyPattern: `k${i}` }) as SchemaRecord);
const HALF = MAX_CACHED_ACCOUNT_LOCKS / 2;

describe('schema lock cache of accounts', () => {
  beforeEach(() => invalidateSchemaLockCache());

  it('drops the held accounts when one more would pass the bound, and keeps the new one', () => {
    setCachedAccountLocks('alice', locks(HALF));
    setCachedAccountLocks('bob', locks(HALF));
    expect(getCachedAccountLocks('alice')).toHaveLength(HALF);
    setCachedAccountLocks('carol', locks(1));
    expect(getCachedAccountLocks('alice')).toBeNull();
    expect(getCachedAccountLocks('bob')).toBeNull();
    expect(getCachedAccountLocks('carol')).toHaveLength(1);
  });

  it('counts an account once when it is read again or dropped', () => {
    for (let i = 0; i < 5; i++) setCachedAccountLocks('alice', locks(HALF));
    for (let i = 0; i < 5; i++) { setCachedAccountLocks('bob', locks(HALF)); invalidateSchemaLockCache('bob'); }
    setCachedAccountLocks('bob', locks(HALF));
    expect(getCachedAccountLocks('alice')).toHaveLength(HALF);
    expect(getCachedAccountLocks('bob')).toHaveLength(HALF);
  });
});
