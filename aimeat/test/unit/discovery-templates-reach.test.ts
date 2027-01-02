/**
 * @file test/unit/discovery-templates-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who finds the owner's app template proposals in the directory. They are kept under the
 *   owner's own identity and are private by default, and GET /v1/appdev/templates lists them only on
 *   memory:read. The templates source listed them on the own scope for every caller with an owner
 *   name: an ecosystem app and an agent or app grant without memory:read read their titles and notes
 *   (security review portion 70, F-a4689db21f). It now decides as the route and the memory source do.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/discovery-templates-reach.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, F-a4689db21f).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { DiscoveryContext } from '../../src/services/discovery/types.js';
import { createTemplatesSource } from '../../src/services/discovery/internal/sources/templates-source.js';
import { readerFor, type ReaderAuth } from '../../src/services/classification/reader.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const NODE = 'aimeat-local-001-dev';
const ALICE = `alice@${NODE}`;
const config = { nodeId: NODE } as unknown as AimeatConfig;
let storage: Storage;

const caller = (over: Partial<DiscoveryContext['caller']>): DiscoveryContext['caller'] => ({
  ownerName: 'alice', sub: ALICE, gaii: ALICE, isOwnerSession: false, isApp: false, isEcosystem: false, scopes: [], ...over,
});
const ctx = (c: DiscoveryContext['caller'], q?: string): DiscoveryContext => ({
  caller: c, scope: 'own', filters: q ? { q } : {}, nodeId: NODE,
  reader: readerFor({ storage, config }, { sub: c.sub, owner: 'alice', roles: [c.isOwnerSession ? 'owner' : 'agent'] } as ReaderAuth),
} as unknown as DiscoveryContext);
const found = async (c: DiscoveryContext['caller'], q?: string): Promise<string[]> => {
  const src = createTemplatesSource(storage, config);
  const cx = ctx(c, q);
  return (await src.enumerate(cx)).map(h => src.toEntry(h, cx).id);
};

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  await storage.setMemory({
    key: 'template.catalog.dunning-board.manifest', ownerGaii: ALICE, visibility: 'private', tags: ['template'],
    value: { id: 'dunning-board', title: 'Dunning board', description: 'Collects overdue invoices of the firm', reuseNotes: 'private notes', tags: ['finance'] },
    ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  } as MemoryRecord);
});

describe('the templates source on the own scope', () => {
  it('the owner in person finds their proposal, with and without a query', async () => {
    expect(await found(caller({ isOwnerSession: true, scopes: ['*'] }))).toEqual(['dunning-board']);
    expect(await found(caller({ isOwnerSession: true, scopes: ['*'] }), 'overdue invoices')).toEqual(['dunning-board']);
  });

  it('an agent and an app grant holding memory:read find it, as GET /v1/appdev/templates lists it', async () => {
    expect(await found(caller({ gaii: `claude#alice@${NODE}`, sub: `claude#alice@${NODE}`, scopes: ['memory:read'] }))).toEqual(['dunning-board']);
    expect(await found(caller({ isApp: true, scopes: ['memory:read'] }))).toEqual(['dunning-board']);
  });

  it('an agent without memory:read finds nothing', async () => {
    expect(await found(caller({ gaii: `claude#alice@${NODE}`, sub: `claude#alice@${NODE}`, scopes: ['apps:read'] }))).toEqual([]);
  });

  it('an app grant without memory:read finds nothing', async () => {
    expect(await found(caller({ isApp: true, scopes: ['apps:read'] }))).toEqual([]);
  });

  it('an ecosystem app finds nothing, even with memory:read', async () => {
    expect(await found(caller({ isEcosystem: true, gaii: `eco:drum-news#alice@${NODE}`, sub: `eco:drum-news#alice@${NODE}`, scopes: ['memory:read'] }))).toEqual([]);
  });

  it('a proposal whose classification hides it from AI is no hit for an agent, and stays one for the owner', async () => {
    const own = new SqliteStorage(':memory:') as unknown as Storage;
    const cfg = { nodeId: NODE, classificationMode: 'all' } as unknown as AimeatConfig;
    await hideFromAiOnNode(own, NODE);
    const key = 'template.catalog.dunning-board.manifest';
    await own.setMemory((await storage.getMemory(ALICE, key))!);
    const t = memoryTarget(ALICE, key);
    await own.putContentLabel({
      kind: t.kind, scope: t.scope, key: t.key, id: `${t.scope}|${t.key}`, ownerGaii: null, label: HIDDEN_LABEL, source: 'human', locked: true,
      suggestion: null, justification: null, humanSaid: null, history: [], setBy: ALICE, updatedAt: '2027-01-02T00:00:00Z',
    });
    const ids = async (c: DiscoveryContext['caller'], auth: ReaderAuth) => {
      const cx = { ...ctx(c), reader: readerFor({ storage: own, config: cfg }, auth) } as DiscoveryContext;
      const src = createTemplatesSource(own, cfg);
      return (await src.enumerate(cx)).map(h => src.toEntry(h, cx).id);
    };
    const agent = `claude#${ALICE}`;
    expect(await ids(caller({ gaii: agent, sub: agent, scopes: ['memory:read'] }), { sub: agent, owner: 'alice', roles: ['agent'] })).toEqual([]);
    expect(await ids(caller({ isOwnerSession: true, scopes: ['*'] }), { sub: 'alice', owner: 'alice', roles: ['owner'] })).toEqual(['dunning-board']);
  });

  it('the refused callers leave the proposal in place for the owner', async () => {
    await found(caller({ isEcosystem: true, scopes: ['memory:read'] }));
    expect((await storage.getMemory(ALICE, 'template.catalog.dunning-board.manifest'))?.value).toMatchObject({ title: 'Dunning board' });
  });
});
