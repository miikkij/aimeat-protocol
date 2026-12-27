/**
 * @file test/unit/librarian-closed-node-public.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On a node that shows its content to its signed-in accounts only, a write that asks for
 *   public is stored at 'members' (services/closed-node-level.ts publicLevelsServed). The librarian's public
 *   scope searched 'public' alone, so another account did not find a record published "for everybody"
 *   there, as discovery did not before portion 70 C3 (security review U5, decision 8). On an open node
 *   'members' stays out of the public scope.
 * @usage cd aimeat && pnpm exec vitest run test/unit/librarian-closed-node-public.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U5, decision 8).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { librarianSearch } from '../../src/services/discovery/librarian.js';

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
async function remember(key: string, value: unknown, visibility: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii: BOB, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as MemoryRecord);
}

beforeAll(async () => {
  setThisNodeId(NODE);
  base = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await account('alice');
  await account('bob');
  // Bob published this "for everybody"; on a closed node it was stored at the signed-in level.
  await remember('notes.harbour-ferries', { title: 'Harbour ferry timetable', text: 'The ferries of the harbour leave at nine.' }, 'members');
  // Bob's private note stays out on every node.
  await remember('notes.harbour-private', { title: 'Harbour ferry plan', text: 'My own ferry plan for the harbour.' }, 'private');
});
afterAll(() => { setThisNodeId(null); });

/** alice searches the public scope, as GET /v1/librarian/search?scope=public does for her. */
async function aliceFinds(config: AimeatConfig, query: string): Promise<string[]> {
  const auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
  const { hits } = await librarianSearch(storage, config, {
    ownerName: 'alice', fanOutOwner: true, readsAll: true, viewerGaii: `alice@${NODE}`, query, scope: 'public',
    reader: readerFor({ storage, config }, auth as never),
  });
  return hits.map(h => h.key);
}

describe('the librarian public scope on a node that serves its content to signed-in accounts only', () => {
  it('finds a record published for everybody, and not a private one', async () => {
    const keys = await aliceFinds({ ...base, contentAccess: 'signed-in' } as AimeatConfig, 'harbour ferry');
    expect(keys).toContain('notes.harbour-ferries');
    expect(keys).not.toContain('notes.harbour-private');
  });

  it('on an open node the same record stays out of the public scope', async () => {
    const keys = await aliceFinds({ ...base, contentAccess: 'open' } as AimeatConfig, 'harbour ferry');
    expect(keys).not.toContain('notes.harbour-ferries');
    expect(keys).not.toContain('notes.harbour-private');
  });
});
