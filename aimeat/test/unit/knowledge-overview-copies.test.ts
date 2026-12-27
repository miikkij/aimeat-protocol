/**
 * @file test/unit/knowledge-overview-copies.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's knowledge list (services/knowledge/overview.ts) shows, for a package key
 *   held in two namespaces, the copy the package's importer wrote: the copy the operator's delete and
 *   review act on (services/knowledge-record/package-copy.ts). On a real SQLite store whose bulk read returns
 *   the younger copy first, as a store may (security review 2026-12-13, coherence C6).
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (security review 2026-12-13, C6).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { buildKnowledgeOverview } from '../../src/services/knowledge/overview.js';

const N = 'n';
const OPERATOR = `alice@${N}`;
const BOB_AGENT = `claw#bob@${N}`;
const CAROL_AGENT = `kit#carol@${N}`;
const KEY = 'packages/p1/manifest';

const manifest = (name: string, author: string) => ({
  type: 'knowledge-package', name, version: '1.0.0', author, content_type: 'research', tags: [], language: 'en',
  synthesis: { level: 'original', description: 'x' }, sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 },
  entries: [{ key: 'e1', title: 'e1', visibility: 'private' }],
});
function rec(ownerGaii: string, value: unknown, createdAt: string): MemoryRecord {
  return { key: KEY, ownerGaii, value, visibility: 'owner', tags: ['knowledge-package'], ttlHours: null, version: 1, createdAt, updatedAt: createdAt };
}

describe('the operator\'s knowledge list picks the package by the first-copy rule', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N };
    const now = new Date().toISOString();
    for (const name of ['alice', 'bob', 'carol']) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: name === 'alice' ? ['owner', 'operator'] : ['owner'], createdAt: now });
    }
    for (const [name, owner, gaii] of [['claw', 'bob', BOB_AGENT], ['kit', 'carol', CAROL_AGENT]]) {
      await storage.createAgent({ name, owner, gaii, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now } as never);
    }
    await storage.setMemory(rec(BOB_AGENT, manifest('The package', 'bob'), '2026-12-01T10:00:00.000Z'));
    await storage.setMemory(rec(CAROL_AGENT, manifest('A younger copy', 'carol'), '2026-12-02T10:00:00.000Z'));
    // The store returns rows in no set order: here the younger copy comes first.
    const list = storage.listMemoryForOwners.bind(storage);
    storage.listMemoryForOwners = (async (owners: string[], opts: object) =>
      (await list(owners, opts as never)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))) as never;
  });
  afterEach(() => storage.close());

  it('lists the key once, as the copy the importer wrote, whatever order the store returns', async () => {
    const out = await buildKnowledgeOverview(config, storage, OPERATOR, readerFor({ storage, config }, { sub: 'alice', owner: 'alice', roles: ['owner', 'operator'] } as never));
    const rows = out.packages.filter(p => p.package_id === 'p1');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe('The package');
    expect(rows[0]!.author).toBe('bob');
  });
});
