/**
 * @file test/unit/usage-watch-findings-flush.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch's findings queue while a flush writes its day record. The write is held
 *   open here, as a PostgreSQL write is while it waits on the database, and the findings are read in
 *   that moment: the operator's list and one finding by its id both find it, and after the write the
 *   queue is empty and the store holds it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-watch-findings-flush.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — A flush that starts and finishes inside a read: the finding was in neither the
 *     store's answer nor the queue (e2e-usage-watch-export red on PostgreSQL in the nightly sweep).
 *   v1.0.0 — 2026-12-21 — Initial: the flush emptied the queue before it wrote, so a read during the
 *     write answered without the finding (e2e-usage-watch-steps red on PostgreSQL in the nightly sweep).
 */
import { describe, it, expect, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import {
  flushFindings, getFinding, listFindings, queueFinding, resetFindingsStoreForTest, startFindingsFlush, stopFindingsFlush, storeStatus,
} from '../../src/services/usage-watch/findings-store.js';
import type { WatchFinding } from '../../src/services/usage-watch-record/types.js';

const NODE = 'node-flush';
const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const finding: WatchFinding = {
  id: `uwf-${today}-aaaaaaaaaa`, rule: 'uw-cross-access-probing', kind: 1, title: 't', class: 'attack', severity: 'high',
  rule_class: 'attack', rule_severity: 'high', mode: 'live', group: {}, actor: `mallory@${NODE}`, actor_kind: 'owner',
  owner: `mallory@${NODE}`, source: '203.0.113.0/24', reason: 'r', params: { count: 9, window_s: 600, threshold: 8 }, count: 9,
  first_at: '', last_at: '', evidence: [], related: { actors: [], sources: [], basis: '' }, tags: {}, status: 'open',
};

afterAll(async () => {
  await stopFindingsFlush();
  resetFindingsStoreForTest();
});

describe('the findings queue while a flush writes', () => {
  it('a read during the write still finds the finding, and after the write the store holds it', async () => {
    const base = new SqliteStorage(':memory:') as unknown as Storage;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let writes = 0;
    const held = Object.assign(Object.create(base) as Storage, {
      createMemoryIfAbsent: async (...a: Parameters<Storage['createMemoryIfAbsent']>) => { writes++; await gate; return base.createMemoryIfAbsent(...a); },
      setMemoryIfVersion: async (...a: Parameters<Storage['setMemoryIfVersion']>) => { writes++; await gate; return base.setMemoryIfVersion(...a); },
    });
    startFindingsFlush(held, NODE, () => 30);
    queueFinding(finding);

    const flushing = flushFindings();
    for (let i = 0; i < 100 && writes === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(writes).toBeGreaterThan(0);

    // The write waits: the finding is read anyway.
    expect((await listFindings(held, NODE, 30)).items.map((f) => f.id)).toEqual([finding.id]);
    expect((await getFinding(held, NODE, finding.id))?.id).toBe(finding.id);

    release();
    await flushing;
    // Written: off the queue, and read from the store.
    expect(storeStatus().queued).toBe(0);
    expect((await listFindings(base, NODE, 30)).items.map((f) => f.id)).toEqual([finding.id]);
  });

  // The store answers from before the write, and the whole flush runs before that answer arrives.
  const flushedDuringRead = (base: Storage): Storage => {
    let first = true;
    return Object.assign(Object.create(base) as Storage, {
      getMemory: async (...a: Parameters<Storage['getMemory']>) => {
        const before = await base.getMemory(...a);
        if (first) { first = false; await flushFindings(); }
        return before;
      },
    });
  };

  it('a flush that finishes while the read waits on the store does not hide the finding', async () => {
    for (const read of [
      async (s: Storage) => (await listFindings(s, NODE, 30)).items.map((f) => f.id),
      async (s: Storage) => [(await getFinding(s, NODE, finding.id))?.id],
    ]) {
      const base = new SqliteStorage(':memory:') as unknown as Storage;
      startFindingsFlush(base, NODE, () => 30);
      queueFinding(finding);
      expect(await read(flushedDuringRead(base))).toEqual([finding.id]);
      expect(storeStatus().queued).toBe(0);
    }
  });

  it('a stored finding is not replaced by the same or an older version from the queue', async () => {
    const base = new SqliteStorage(':memory:') as unknown as Storage;
    startFindingsFlush(base, NODE, () => 30);
    queueFinding(finding);
    let first = true;
    // The day is read after the flush and after a newer version of the finding was written.
    const late = Object.assign(Object.create(base) as Storage, {
      getMemory: async (...a: Parameters<Storage['getMemory']>) => {
        if (first) { first = false; await flushFindings(); queueFinding({ ...finding, count: 12 }); await flushFindings(); }
        return base.getMemory(...a);
      },
    });
    expect((await listFindings(late, NODE, 30)).items.map((f) => f.count)).toEqual([12]);
  });
});
