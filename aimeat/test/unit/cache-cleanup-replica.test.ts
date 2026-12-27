/**
 * @file cache-cleanup-replica.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The federation retention sweep reaches a replica stored under a FOREIGN principal.
 *
 *   A received replica is keyed `replica:<source>:<key>` under the SENDING node's principal, and no
 *   code path writes a foreign principal into the agents table. Until 2026-10-20 runCleanupCycle
 *   enumerated storage.listAgents() and read each local agent's memory, so it visited none of those
 *   rows: the 168 h TTL was declared and never applied (secaudit 2026-10,
 *   cache-cleanup.ts:runCleanupCycle:replica-under-sender-identity-never-expires).
 *
 *   The dummy storage here holds one aged replica under a principal of another node and no local
 *   agent at all, and its listAgents() throws: a sweep that still walks the agents table cannot pass.
 * @structure
 *   - the aged replica under a foreign principal is removed, and listAgents is never asked
 *   - a fresh replica of the same shape stays
 *   - the times apply per prefix: a replica takes 168 hours, expiring: the de-peering grace, a conflict copy 7 days
 *   - the sweep pages past the page size
 *   - a row dated ahead of this node's clock is brought to the present, then ages out
 * @usage cd aimeat && pnpm exec vitest run test/unit/cache-cleanup-replica.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-24 — A replica lives 168 hours and no more by the genesis cache TTL, so two set-ups age
 *     their rows by that time (approved by the developer on 2026-12-24); a row whose createdAt alone is ahead.
 *   v1.1.0 — 2026-10-27 — A row dated ahead of this node's clock is brought to the present (secaudit2026oct26).
 *   v1.0.0 — 2026-10-20 — Initial (secaudit 2026-10, replica retention).
 */

import { describe, it, expect } from 'vitest';
import { runCleanupCycle } from '../../src/services/federation-sync/cache-cleanup.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import type { MemoryMetaRow } from '../../src/storage/repositories/memory.repository.js';

const PEER = 'aimeat-peer-001';
const FOREIGN = `claude#alice@${PEER}`;

const config = { genesisMemoryCacheTtlHours: 168, depeeringGracePeriodHours: 72 } as AimeatConfig;

function hoursAgo(h: number): string {
  return new Date(Date.now() - h * 3_600_000).toISOString();
}

function row(ownerGaii: string, key: string, updatedAt: string): MemoryMetaRow {
  return {
    key, ownerGaii, visibility: 'public', tags: [`replica:${PEER}`], version: 1,
    flagCount: 0, byteSize: 8, ttlHours: null, createdAt: updatedAt, updatedAt,
  };
}

/**
 * A storage that answers the one cross-owner listing the sweep uses and records every delete. Its
 * listAgents throws, which is the point: the sweep must not reach for the agents table.
 */
function dummyStorage(rows: MemoryMetaRow[]): { storage: Storage; deleted: string[]; left: MemoryMetaRow[] } {
  const left = [...rows];
  const deleted: string[] = [];
  const storage = {
    listAgents: async () => { throw new Error('the cleanup cycle must not enumerate the agents table'); },
    listMemory: async () => { throw new Error('the cleanup cycle must not read one owner at a time'); },
    listAllMemoryMeta: async (opts?: { prefix?: string; limit?: number; offset?: number }) => {
      const match = left.filter(r => r.key.startsWith(opts?.prefix ?? ''));
      const from = opts?.offset ?? 0;
      const items = match.slice(from, from + (opts?.limit ?? match.length));
      return { items, total: match.length };
    },
    deleteMemory: async (ownerGaii: string, key: string) => {
      const at = left.findIndex(r => r.ownerGaii === ownerGaii && r.key === key);
      if (at < 0) return false;
      left.splice(at, 1);
      deleted.push(`${ownerGaii}|${key}`);
      return true;
    },
  } as unknown as Storage;
  return { storage, deleted, left };
}

describe('the federation retention sweep', () => {
  it('removes an aged replica stored under a foreign principal, without asking the agents table', async () => {
    const { storage, deleted } = dummyStorage([
      row(FOREIGN, `replica:${PEER}:notes.a`, hoursAgo(169)),
    ]);

    const result = await runCleanupCycle(config, storage);

    expect(deleted).toEqual([`${FOREIGN}|replica:${PEER}:notes.a`]);
    expect(result.replicaRemoved).toBe(1);
    expect(result.ownersScanned).toBe(1);
    expect(result.rowsScanned).toBe(1);
  });

  it('leaves a replica that is still inside its TTL', async () => {
    const { storage, deleted } = dummyStorage([
      row(FOREIGN, `replica:${PEER}:notes.a`, hoursAgo(167)),
    ]);

    const result = await runCleanupCycle(config, storage);

    expect(deleted).toEqual([]);
    expect(result.replicaRemoved).toBe(0);
    expect(result.rowsScanned).toBe(1);
  });

  it('gives each prefix its own time: 168 hours for a replica, the de-peering grace, and seven days for a conflict copy', async () => {
    // The genesis cache TTL is short here, and none of these rows reads it.
    const spread = { genesisMemoryCacheTtlHours: 24, depeeringGracePeriodHours: 72 } as AimeatConfig;
    const { storage, deleted } = dummyStorage([
      // Past the 168 hours a replica lives (federation/replica-life.ts).
      row(FOREIGN, `replica:${PEER}:notes.x`, hoursAgo(169)),
      // Past the 72 h grace, under a foreign principal.
      row(FOREIGN, `expiring:${PEER}:notes.a`, hoursAgo(73)),
      // Inside the grace: stays, although the genesis cache TTL would have taken it.
      row(FOREIGN, `expiring:${PEER}:notes.b`, hoursAgo(71)),
      // A conflict copy kept beside a replica keeps its seven days, not the genesis cache TTL.
      row(FOREIGN, `replica:${PEER}:notes.c._conflict_1`, hoursAgo(100)),
      row(FOREIGN, `replica:${PEER}:notes.d._conflict_2`, hoursAgo(169)),
    ]);

    const result = await runCleanupCycle(spread, storage);

    expect(deleted.sort()).toEqual([
      `${FOREIGN}|expiring:${PEER}:notes.a`,
      `${FOREIGN}|replica:${PEER}:notes.d._conflict_2`,
      `${FOREIGN}|replica:${PEER}:notes.x`,
    ].sort());
    expect(result.replicaRemoved).toBe(1);
    expect(result.expiringRemoved).toBe(1);
    expect(result.conflictRemoved).toBe(1);
  });

  it('pages past the listing window, so a node holding more replicas than one page loses them all', async () => {
    // 1200 rows is more than two pages of 500, under three different foreign principals.
    const rows: MemoryMetaRow[] = [];
    for (let i = 0; i < 1200; i++) {
      rows.push(row(`a${i % 3}#bob@${PEER}`, `replica:${PEER}:bulk.${String(i).padStart(4, '0')}`, hoursAgo(200)));
    }
    const { storage, deleted, left } = dummyStorage(rows);

    const result = await runCleanupCycle(config, storage);

    expect(deleted.length).toBe(1200);
    expect(left.length).toBe(0);
    expect(result.replicaRemoved).toBe(1200);
    expect(result.ownersScanned).toBe(3);
  });

  it('brings a row dated ahead of this node\'s clock to the present, so it ages out instead of staying for ever', async () => {
    // A replica whose record time a peer set a year ahead (stored before 2026-10-27, secaudit2026oct26).
    const ahead = new Date(Date.now() + 365 * 24 * 3_600_000).toISOString();
    const { storage, deleted, left } = dummyStorage([
      row(FOREIGN, `replica:${PEER}:notes.future`, ahead),
      row(FOREIGN, `replica:${PEER}:notes.skewed`, new Date(Date.now() + 60_000).toISOString()),
    ]);
    const written: Array<{ key: string; updatedAt: string }> = [];
    Object.assign(storage, {
      getMemory: async (ownerGaii: string, key: string) => left.find(r => r.ownerGaii === ownerGaii && r.key === key) ?? null,
      setMemoryIfVersion: async (rec: MemoryMetaRow, expectedVersion: number) => {
        const at = left.findIndex(r => r.ownerGaii === rec.ownerGaii && r.key === rec.key);
        if (at < 0 || left[at].version !== expectedVersion) return null;
        written.push({ key: rec.key, updatedAt: rec.updatedAt });
        left[at] = { ...left[at], createdAt: rec.createdAt, updatedAt: rec.updatedAt };
        return rec;
      },
    });

    const result = await runCleanupCycle(config, storage);

    expect(deleted).toEqual([]);
    // Only the row past the clock skew allowance is rewritten; a minute ahead is a clock, not a claim.
    expect(written.map(w => w.key)).toEqual([`replica:${PEER}:notes.future`]);
    expect(new Date(written[0].updatedAt).getTime()).toBeLessThanOrEqual(Date.now());
    expect(result.futureClamped).toBe(1);

    // Once its times are this node's, the 168 hours of a replica take it like any other row: the two times
    // the first cycle wrote, 169 hours later.
    const brought = left.find(r => r.key === `replica:${PEER}:notes.future`)!;
    expect([brought.createdAt, brought.updatedAt]).toEqual([written[0].updatedAt, written[0].updatedAt]);
    Object.assign(brought, { createdAt: hoursAgo(169), updatedAt: hoursAgo(169) });
    const after = await runCleanupCycle(config, storage);
    expect(after.replicaRemoved).toBe(1);
    expect(deleted).toEqual([`${FOREIGN}|replica:${PEER}:notes.future`]);
  });

  it('brings a replica to the present when only its createdAt is ahead, and keeps the record\'s own time', async () => {
    const ahead = new Date(Date.now() + 365 * 24 * 3_600_000).toISOString();
    const changed = hoursAgo(200);
    const { storage, deleted, left } = dummyStorage([
      { ...row(FOREIGN, `replica:${PEER}:notes.born-ahead`, changed), createdAt: ahead },
      // Any other row is aged by its updatedAt alone, so its createdAt is left as it is.
      { ...row(FOREIGN, `expiring:${PEER}:notes.b`, hoursAgo(1)), createdAt: ahead },
    ]);
    Object.assign(storage, {
      getMemory: async (ownerGaii: string, key: string) => left.find(r => r.ownerGaii === ownerGaii && r.key === key) ?? null,
      setMemoryIfVersion: async (rec: MemoryMetaRow, expectedVersion: number) => {
        const at = left.findIndex(r => r.ownerGaii === rec.ownerGaii && r.key === rec.key);
        if (at < 0 || left[at].version !== expectedVersion) return null;
        left[at] = { ...left[at], version: rec.version, createdAt: rec.createdAt, updatedAt: rec.updatedAt };
        return rec;
      },
    });

    const first = await runCleanupCycle(config, storage);
    expect(first.futureClamped).toBe(1);
    expect(deleted).toEqual([]);
    const replica = left.find(r => r.key.endsWith('notes.born-ahead'))!;
    expect(Date.parse(replica.createdAt)).toBeLessThanOrEqual(Date.now());
    expect(replica.updatedAt).toBe(changed);

    replica.createdAt = hoursAgo(169);
    const after = await runCleanupCycle(config, storage);
    expect(after.replicaRemoved).toBe(1);
    expect(deleted).toEqual([`${FOREIGN}|replica:${PEER}:notes.born-ahead`]);
  });
});
