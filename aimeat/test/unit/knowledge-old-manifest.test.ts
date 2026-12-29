/**
 * @file knowledge-old-manifest.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A knowledge package stored before its pacing amount was renamed holds
 *   `sharing.morsel_price`. Node 5.0.0 refuses that name in a write, and the stored package must stay
 *   its owner's to change: an entry is closed, the package comes back from the bin, and it moves with
 *   its account. A manifest a client sends with the old name is still refused.
 * @usage pnpm exec vitest run test/unit/knowledge-old-manifest.test.ts
 * @version-history
 *   2026-12-29 — Initial (node 5.0.0).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setKnowledgeEntryVisibility } from '../../src/services/knowledge/sharing.js';
import { deleteMemoryRecord, restoreMemoryRecord } from '../../src/services/memory-bin/bin.js';
import { movedRecordRefusal } from '../../src/services/identity/internal/moved-record.js';
import { legacyPacingWriteRefusal } from '../../src/services/morsel/legacy-pacing-write.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const MANIFEST = 'packages/old/manifest';
const stamp = '2026-09-01T12:00:00.000Z';
const config = { ...loadConfig().config, nodeId: NODE };
const oldManifest = () => ({
  type: 'knowledge-package', name: 'Old', version: '1.0.0', author: 'alice', content_type: 'research', tags: [], language: 'en',
  synthesis: { level: 'original', description: 'Old' }, references: [], links: [],
  entries: [{ key: 'one', title: 'One', visibility: 'public' }],
  sharing: { catalog_listed: true, allow_clone: true, morsel_price: 3 },
});

describe('a package manifest stored with sharing.morsel_price', () => {
  let storage: SqliteStorage;
  const put = (key: string, value: unknown) => storage.setMemory({
    key, ownerGaii: ALICE, value, visibility: 'public', tags: ['knowledge-package'], ttlHours: null, version: 1, createdAt: stamp, updatedAt: stamp,
  });
  const sharingNow = async () => ((await storage.getMemory(ALICE, MANIFEST))?.value as { sharing?: unknown } | undefined)?.sharing;

  beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:');
    await put(MANIFEST, oldManifest());
    await put('packages/old/one', { text: 'open' });
  });
  afterEach(() => { storage.close(); });

  it('a public entry is made private, and the manifest is stored under the new name', async () => {
    const record = (await storage.getMemory(ALICE, MANIFEST))!;
    expect(await setKnowledgeEntryVisibility({ storage, config }, { record, ownerGaii: ALICE }, 'old', 'one', 'private')).toBe(true);
    expect((await storage.getMemory(ALICE, 'packages/old/one'))?.visibility).toBe('private');
    expect(await sharingNow()).toEqual({ catalog_listed: true, allow_clone: true, toll_morsels: 3 });
  });

  it('the package comes back from the bin', async () => {
    const req = { caller: ALICE, ownerName: 'alice', key: MANIFEST, ownerScope: true, roles: ['owner'] };
    expect((await deleteMemoryRecord({ storage, config }, req)).ok).toBe(true);
    expect(await restoreMemoryRecord({ storage, config }, req)).toMatchObject({ ok: true });
    expect(await sharingNow()).toMatchObject({ morsel_price: 3 });
  });

  it('the package moves with its account from another home', async () => {
    const rec = { key: MANIFEST, value: oldManifest(), visibility: 'private', tags: ['knowledge-package'] };
    expect(await movedRecordRefusal({ storage, config }, ALICE, rec as unknown as Parameters<typeof movedRecordRefusal>[2])).toBeNull();
  });

  it('a manifest a client writes with the old name is refused', () => {
    expect(legacyPacingWriteRefusal(MANIFEST, oldManifest())?.code).toBe('MORSEL_PRICE_REMOVED');
  });
});
