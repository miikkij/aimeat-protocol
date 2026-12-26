/**
 * @file test/unit/discovery-closed-node-public.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On a node that shows its content to its signed-in accounts only, a write that asks for
 *   public is stored at 'members', and every reader of the public copy serves 'members' too
 *   (services/closed-node-level.ts publicLevelsServed, 2026-12-07). The directory's public scope looked
 *   for 'public' only, so a record or a template proposal published "for everybody" there was not found
 *   by another account (security review portion 70, coherence C3). On an open node 'members' stays out
 *   of the public scope.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/discovery-closed-node-public.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, coherence C3).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { readerFor } from '../../src/services/classification/reader.js';
import type { DiscoveryContext, DiscoverySource } from '../../src/services/discovery/types.js';
import { createMemorySource } from '../../src/services/discovery/internal/sources/memory-source.js';
import { createTemplatesSource } from '../../src/services/discovery/internal/sources/templates-source.js';

const NODE = 'aimeat-local-001-dev';
const BOB = `bob@${NODE}`;
let storage: Storage;
let base: AimeatConfig;

async function account(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
}
async function remember(key: string, value: unknown, visibility: string, tags: string[] = []): Promise<void> {
  const now = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii: BOB, value, visibility, tags, ttlHours: null, version: 1, createdAt: now, updatedAt: now } as MemoryRecord);
}

beforeAll(async () => {
  setThisNodeId(NODE);
  base = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await account('alice');
  await account('bob');
  // Bob published these "for everybody"; on a closed node they were stored at the signed-in level.
  await remember('notes.harbour-ferries', { title: 'Harbour ferry timetable', text: 'The ferries of the harbour leave at nine.' }, 'members');
  await remember('template.catalog.ferry-board.manifest', { id: 'ferry-board', title: 'Ferry board', description: 'Shows the harbour ferries', tags: ['travel'] }, 'members', ['template']);
});
afterAll(() => { setThisNodeId(null); });

function ctx(config: AimeatConfig, q?: string): DiscoveryContext {
  const auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
  return {
    caller: { ownerName: 'alice', sub: 'alice', gaii: `alice@${NODE}`, isOwnerSession: true, isApp: false, isEcosystem: false, scopes: [] },
    readerAuth: auth, scope: 'public', filters: { q, limit: 20 }, nodeId: NODE,
    reader: readerFor({ storage, config }, auth as never),
  } as unknown as DiscoveryContext;
}
const ids = async (src: DiscoverySource, c: DiscoveryContext) => (await src.enumerate(c)).map(h => src.toEntry(h, c).id);

describe('the public scope on a node that serves its content to signed-in accounts only', () => {
  const closed = () => ({ ...base, contentAccess: 'signed-in' } as AimeatConfig);
  const open = () => ({ ...base, contentAccess: 'open' } as AimeatConfig);

  it('finds a record published for everybody, with and without a query', async () => {
    const config = closed();
    const memory = createMemorySource(storage, config);
    expect(await ids(memory, ctx(config, 'harbour ferry timetable'))).toContain('notes.harbour-ferries');
    expect(await ids(memory, ctx(config))).toContain('notes.harbour-ferries');
  });

  it('finds a template proposal published for everybody', async () => {
    const config = closed();
    expect(await ids(createTemplatesSource(storage, config), ctx(config))).toEqual(['ferry-board']);
  });

  it('on an open node the same records stay out of the public scope', async () => {
    const config = open();
    const memory = createMemorySource(storage, config);
    expect(await ids(memory, ctx(config, 'harbour ferry timetable'))).not.toContain('notes.harbour-ferries');
    expect(await ids(memory, ctx(config))).not.toContain('notes.harbour-ferries');
    expect(await ids(createTemplatesSource(storage, config), ctx(config))).toEqual([]);
  });
});
