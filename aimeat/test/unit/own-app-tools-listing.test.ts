/**
 * @file test/unit/own-app-tools-listing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two listings of an owner's own app tools (commerce/app-tool-catalog.ts
 *   listOwnCallableAppTools and listOwnerAppToolNames) come in key order whatever order the store
 *   returns the manifests in, and say how many tools they left out at their cap. The fake store
 *   returns the manifests newest write last, as PostgreSQL's heap does for a listMemory with no page
 *   options: before the change the listing followed that order and stopped at its cap without a
 *   count, so the owner's most recently republished app was the one that lost its tools.
 * @usage cd aimeat && pnpm exec vitest run test/unit/own-app-tools-listing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (incident get-v1-commerce-tools-include-own-cuts-an-owner-s-own-app-to).
 */
import { describe, it, expect } from 'vitest';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { listOwnCallableAppTools, listOwnerAppToolNames, ownPublicManifests, OWN_TOOLS_CAP } from '../../src/commerce/app-tool-catalog.js';

const NODE = 'aimeat-own-tools-test';
const ALICE = `alice@${NODE}`;
const config = { nodeId: NODE, baseUrl: 'http://node.test', contentAccess: 'open' } as unknown as AimeatConfig;

const manifest = (appId: string, count: number): MemoryRecord => ({
  key: `apps.${appId}.tools`, ownerGaii: ALICE, visibility: 'public', tags: [], ttlHours: null, version: 1,
  createdAt: '2026-12-14T00:00:00.000Z', updatedAt: '2026-12-14T00:00:00.000Z',
  value: { version: 1, tools: Array.from({ length: count }, (_, i) => ({ name: `t${i}`, description: `${appId} ${i}`, action_id: 'ext:x:run' })) },
} as MemoryRecord);

/** A store that answers listMemory in the order given: the last write last, as a heap scan does. */
function store(records: MemoryRecord[]): Storage {
  return {
    listMemory: async (owner: string, opts?: { prefix?: string; visibility?: string }) => records.filter(r =>
      r.ownerGaii === owner && r.key.startsWith(opts?.prefix ?? '') && (!opts?.visibility || r.visibility === opts.visibility)),
  } as unknown as Storage;
}

// lifecycle.html was written last, so the heap order puts it after zeta.html.
const RECORDS = [manifest('alpha.html', 3), manifest('zeta.html', 2), manifest('lifecycle.html', 4)];

describe('an owner\'s own tool listings', () => {
  it('read the manifests in key order, not in the order the store returns them', async () => {
    expect((await ownPublicManifests(store(RECORDS), ALICE, config)).map(m => m.appId))
      .toEqual(['alpha.html', 'lifecycle.html', 'zeta.html']);
  });

  it('listOwnCallableAppTools counts every tool and lists up to its cap, in key order', async () => {
    const all = await listOwnCallableAppTools(store(RECORDS), config, ALICE);
    expect(all.total).toBe(9);
    expect(all.tools.map(t => t.app)).toEqual([
      ...Array(3).fill(`alice/alpha.html`), ...Array(4).fill(`alice/lifecycle.html`), ...Array(2).fill(`alice/zeta.html`),
    ]);
    const cut = await listOwnCallableAppTools(store(RECORDS), config, ALICE, 5);
    expect(cut.tools).toHaveLength(5);
    expect(cut.total).toBe(9);
    expect(cut.tools.map(t => t.sku).at(-1)).toBe('app-tool:alice/lifecycle.html:t1');
  });

  it('listOwnerAppToolNames says how many tools it left out at its cap', async () => {
    const all = await listOwnerAppToolNames(store(RECORDS), ALICE, config);
    expect(all.leftOut).toBe(0);
    expect([...all.byApp.keys()]).toEqual(['alpha.html', 'lifecycle.html', 'zeta.html']);
    const cut = await listOwnerAppToolNames(store(RECORDS), ALICE, config, 5);
    expect(cut.leftOut).toBe(4);
    expect(cut.byApp.get('lifecycle.html')?.map(t => t.name)).toEqual(['t0', 't1']);
    expect(cut.byApp.has('zeta.html')).toBe(false);
  });

  it('the default cap holds more than the 500 tools the listings stopped at before', () => {
    expect(OWN_TOOLS_CAP).toBeGreaterThan(500);
  });
});
