/**
 * @file test/unit/directory-all-organisms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The people directory holds every listed organism of the node, not only the newest page of
 *   them, with 5,000 organisms; a private and an archived one stay out; the storage is asked a bounded
 *   number of times. The page of listOrganisms and getOrganismsByIds answer the same on both providers
 *   (security review U4-16).
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/directory-all-organisms.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/directory-all-organisms.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DirectoryService } from '../../src/services/catalogue/directory.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('directory-all-organisms');
const { names: providers, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const config = { nodeId: 'directory-test-node' } as AimeatConfig;
const LISTED = 5000;

function organism(id: string, over: Partial<OrganismRecord> = {}): OrganismRecord {
  const at = '2026-12-26T00:00:00.000Z';
  return {
    id, name: `Club ${id}`, description: 'A club', type: 'community', creatorGhii: 'alice', admins: ['alice'], members: ['alice'],
    agentGaiis: [], boardId: `org-${id}`, joinPolicy: 'open', visibility: 'public', interests: ['chess'], location: { city: 'Turku' },
    maxMembers: 0, moderationConfig: { flagsEnabled: true, autoHideThreshold: 3, appealsEnabled: true }, memoryNamespace: `organism.${id}`,
    createdAt: at, updatedAt: at, ...over,
  } as OrganismRecord;
}

describe('the directory of a node with 5,000 listed organisms', () => {
  it('holds every one of them, leaves out the private and the archived, and reads them in a bounded number of calls', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage & { close(): void };
    try {
      for (let i = 0; i < LISTED; i++) await storage.createOrganism(organism(`club-${i}`, i === 0 ? { location: { city: 'Oulu' }, createdAt: '2020-01-01T00:00:00.000Z' } : {}));
      await storage.createOrganism(organism('kept-private', { visibility: 'private' }));
      await storage.createOrganism(organism('put-away', { archived: true }));
      const directory = new DirectoryService(config, storage);
      const lists = vi.spyOn(storage, 'listOrganisms');
      const one = vi.spyOn(storage, 'getOrganism');
      const many = vi.spyOn(storage, 'getOrganismsByIds');

      await directory.rebuildIndex();
      expect(directory.getStats().totalOrganisms).toBe(LISTED);
      expect(lists.mock.calls.length).toBeLessThanOrEqual(12);

      const all = await directory.search({ type: 'organisms', perPage: 100, page: 50 });
      expect(all.total).toBe(LISTED);
      expect(all.entries).toHaveLength(100);
      expect(one).not.toHaveBeenCalled();
      expect(many.mock.calls.length).toBeLessThanOrEqual(12);
      // The oldest one is found, and an organism nobody may list is not.
      expect((await directory.search({ city: 'Oulu' })).entries.map(e => e.organismId)).toEqual(['club-0']);
      expect((await directory.search({ type: 'organisms', interest: 'chess' })).total).toBe(LISTED);

      // A change after the rebuild is seen at once, also in an organism outside the newest page.
      await storage.updateOrganism('club-0', { visibility: 'private' });
      expect((await directory.search({ city: 'Oulu' })).total).toBe(0);
      expect(directory.getStats().totalOrganisms).toBe(LISTED - 1);
    } finally {
      storage.close();
    }
  }, 60_000);
});

describe.each(providers)('the pages of listOrganisms (%s)', (name) => {
  it('give each organism once when all were made at the same moment, and answer as the filtered list does', async () => {
    const storage = storageOf(name);
    const type = `club-${randomUUID().slice(0, 8)}`;
    const ids = Array.from({ length: 23 }, (_, i) => `${type}-${String(i).padStart(2, '0')}`);
    try {
      for (const [i, id] of ids.entries()) await storage.createOrganism(organism(id, { type: type as never, archived: i === 3, visibility: i === 4 ? 'private' : 'public' }));

      const seen: string[] = [];
      for (let page = 1; ; page++) {
        const part = await storage.listOrganisms({ type, page, perPage: 5 });
        seen.push(...part.map(o => o.id));
        if (part.length < 5) break;
      }
      expect(seen).toHaveLength(ids.length);
      expect([...new Set(seen)].sort()).toEqual(ids);
      // The same list with a member filter is cut from the rows in code: the same rows in the same order.
      expect((await storage.listOrganisms({ type, member: 'alice' })).map(o => o.id)).toEqual(seen);

      expect((await storage.listOrganisms({ type, perPage: 100, archived: 'only' })).map(o => o.id)).toEqual([ids[3]]);
      expect(await storage.listOrganisms({ type, perPage: 100, archived: 'exclude' })).toHaveLength(22);
      expect((await storage.listOrganisms({ type, perPage: 100, visibility: 'private' })).map(o => o.id)).toEqual([ids[4]]);
      // The defaults stay: a list without a size is one page of 20, and the largest size is every row.
      expect((await storage.listOrganisms({ type })).map(o => o.id)).toEqual(seen.slice(0, 20));
      expect(await storage.listOrganisms({ type, perPage: Number.MAX_SAFE_INTEGER })).toHaveLength(23);
      expect(await storage.listOrganisms({ type, page: 9, perPage: 5 })).toEqual([]);

      const some = await storage.getOrganismsByIds([ids[1], ids[3], `${type}-none`]);
      expect(some.map(o => o.id).sort()).toEqual([ids[1], ids[3]]);
      expect(some.find(o => o.id === ids[1])).toEqual(await storage.getOrganism(ids[1]));
      expect(await storage.getOrganismsByIds([])).toEqual([]);
    } finally {
      for (const id of ids) await storage.deleteOrganism(id);
    }
  });
});
