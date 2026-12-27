/**
 * @file test/unit/usage-watch-findings-overlap.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two flushes of the usage watch's findings queue that overlap (the timer's flush and the
 *   one updateFinding starts for a queued finding) count a finding the full day could not keep once.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-watch-findings-overlap.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (change-prover): a dropped finding counted twice when two flushes overlap.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import {
  flushFindings, listFindings, queueFinding, resetFindingsStoreForTest, startFindingsFlush, stopFindingsFlush, updateFinding,
  FINDINGS_PREFIX, MAX_PER_DAY,
} from '../../src/services/usage-watch/findings-store.js';
import { securityOwner } from '../../src/services/security-incident.js';
import type { WatchFinding } from '../../src/services/usage-watch-record/types.js';

const NODE = 'node-overlap';
const today = new Date().toISOString().slice(0, 10);
const compact = today.replace(/-/g, '');
const mk = (n: number): WatchFinding => ({
  id: `uwf-${compact}-${n.toString(36).padStart(10, 'a')}`, rule: 'uw-cross-access-probing', kind: 1, title: 't', class: 'attack', severity: 'high',
  rule_class: 'attack', rule_severity: 'high', mode: 'live', group: {}, actor: `mallory@${NODE}`, actor_kind: 'owner',
  owner: `mallory@${NODE}`, source: '203.0.113.0/24', reason: 'r', params: { count: 9, window_s: 600, threshold: 8 }, count: 9,
  first_at: '', last_at: '', evidence: [], related: { actors: [], sources: [], basis: '' }, tags: {}, status: 'open',
});

afterAll(async () => {
  await stopFindingsFlush();
  resetFindingsStoreForTest();
});

describe('two flushes that overlap', () => {
  it('count one finding the full day drops once', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const now = new Date().toISOString();
    const full = Array.from({ length: MAX_PER_DAY }, (_, i) => mk(i + 1));
    await storage.setMemory({
      key: `${FINDINGS_PREFIX}${today}`, ownerGaii: securityOwner(NODE), value: { findings: full, dropped: 0 } as unknown as Record<string, unknown>,
      visibility: 'owner', tags: ['security'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    startFindingsFlush(storage, NODE, () => 30);
    const extra = mk(99_999);
    queueFinding(extra);

    // The timer's flush, and an operator's decision on the queued finding that flushes first.
    await Promise.all([
      flushFindings(),
      updateFinding(storage, NODE, 30, extra.id, (f) => ({ ...f, status: 'dismissed' })),
    ]);

    expect((await listFindings(storage, NODE, 30)).dropped).toBe(1);
  });
});
