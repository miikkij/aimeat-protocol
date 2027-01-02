/**
 * @file memory-kept-workspaces-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write at `workspace` that names no workspace keeps the workspaces the record has at the moment
 *   it is written, not those it had when the write began: a workspace the owner took away in between stays away,
 *   as a write at `group` that names no group keeps the group the record has then. Real providers; the owner's
 *   change is made right after the write read the record.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-kept-workspaces-race.test.ts
 *   PostgreSQL too: set DATABASE_URL to the value in the worktree's own .env.test.postgres-kysely.
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial (change-prover, Core DATA-06).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { createMemoryDbService } from '../../src/services/db/index.js';
import { writeMemoryBatch } from '../../src/services/memory/batch-write.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';

requirePostgresWhenAsked('memory-kept-workspaces-race');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;
const providers = new Map<string, TestStorage>();
const config = { ...loadConfig().config, aiProvenance: false };
const quota = { maxKeysPerOwner: 2000, maxValueSizeBytes: 1_000_000, totalQuotaBytes: 50_000_000 };
const KEY = 'plan.notes';

beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const storage of providers.values()) await storage.close(); });

/** The real provider, where `change` lands once, right after the first read of the record. */
function changedAfterRead(storage: Storage, owner: string, change: () => Promise<unknown>): Storage {
  let done = false;
  const once = async (): Promise<void> => { if (!done) { done = true; await change(); } };
  return new Proxy(storage, {
    get(target, prop) {
      if (prop === 'getMemory') return async (gaii: string, key: string) => {
        const row = await target.getMemory(gaii, key);
        if (gaii === owner && key === KEY) await once();
        return row;
      };
      if (prop === 'getMemoryByKeys') return async (gaii: string, keys: string[]) => {
        const rows = await target.getMemoryByKeys!(gaii, keys);
        if (gaii === owner && keys.includes(KEY)) await once();
        return rows;
      };
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

describe.each(names)('%s: a write that names no audience keeps the one the record has when it is written', name => {
  const levels = [
    { level: 'group' as const, before: { groupId: 'group-a' }, after: { groupId: 'group-b' } },
    { level: 'workspace' as const, before: { workspaceRef: 'org-a/ws-a org-a/ws-b' }, after: { workspaceRef: 'org-a/ws-b' } },
  ];
  for (const surface of ['single', 'bulk'] as const) {
    it.each(levels)(`${surface} write at $level`, async ({ level, before, after }) => {
      const storage = providers.get(name)!;
      const owner = `alice${randomUUID().slice(0, 8)}@${config.nodeId}`;
      const now = new Date().toISOString();
      const row = (version: number, audience: Partial<MemoryRecord>): MemoryRecord => ({
        ownerGaii: owner, key: KEY, value: 'old', visibility: level, tags: [], version, ttlHours: null, createdAt: now, updatedAt: now, ...audience,
      });
      await storage.setMemory(row(1, before));
      // The owner takes the first audience away while the other write is under way.
      const raced = changedAfterRead(storage, owner, () => storage.setMemory(row(2, after)));
      const caller = { principal: owner, targetGaii: owner, scopes: ['memory:write'], roles: ['owner'] };
      try {
        if (surface === 'single') {
          await writeMemoryRecord({ storage: raced, config }, caller, { key: KEY, value: 'new', visibility: level, pipeline: 'test', gatePublic: true });
        } else {
          await writeMemoryBatch({ storage: raced, memoryDb: createMemoryDbService(raced, config), config }, caller,
            [{ key: KEY, value: 'new', visibility: level }], { quota }, 'bulk');
        }
        const saved = await storage.getMemory(owner, KEY);
        expect({ groupId: saved?.groupId, workspaceRef: saved?.workspaceRef }).toEqual({ groupId: undefined, workspaceRef: undefined, ...after });
      } finally { await storage.deleteMemory(owner, KEY); }
    });
  }
});
