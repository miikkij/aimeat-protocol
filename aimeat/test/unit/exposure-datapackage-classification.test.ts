/**
 * @file test/unit/exposure-datapackage-classification.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The exposure report passes a data package and a named share of one through the
 *   caller's classification reader (finding F-f40e21b1e8). Both items carried no content address, so
 *   the reader never decided them: an agent the owner's label hides a package from still read its
 *   name, its descriptor address and, for a share, the party and the purpose. Now both carry the
 *   package's catalogue manifest, the address the library and catalogue listings ask about
 *   (datapackage/visible.ts): the agent's report counts them and does not list them, and the owner's
 *   report still lists both. Real SQLite, the node's own classification reader, a label the operator
 *   hides from AI.
 * @usage cd aimeat && pnpm exec vitest run test/unit/exposure-datapackage-classification.test.ts
 * @version-history
 *   2026-12-14 — Initial (F-f40e21b1e8): red on the code before the items carried an address (the
 *     agent's report listed the package and the share).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { buildExposureReport } from '../../src/services/exposure/exposure-report.js';
import { createExposureContext } from '../../src/services/classification/exposure-types.js';
import { readerFor, readerForAgent } from '../../src/services/classification/reader.js';
import { memoryTarget, setLabel, type LabelActor } from '../../src/services/classification/labels.js';
import { catalogueKeyRoot } from '../../src/services/datapackage/catalogue-facts.js';
import { packageId } from '../../src/services/datapackage-record/contract.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const N = 'node-x';
const ALICE = `alice@${N}`;
const AGENT = `claude#${ALICE}`;
const config = {
  classificationMode: 'all', nodeId: N, baseUrl: 'https://n.example', storageMaxFileSizeMb: 10,
  aiProvenance: false, aiLabelPublic: 'off', federationTimeoutMs: 1000, appOriginEnabled: false,
} as unknown as AimeatConfig;
const alice: LabelActor = { principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human' };
const PKG = packageId('alice', 'sales');
const MANIFEST = `${catalogueKeyRoot(PKG)}/manifest`;

describe('the exposure report and a classified data package', () => {
  let storage: SqliteStorage;
  const d = () => ({ storage, config });

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    await hideFromAiOnNode(storage, N);
    const at = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createAgent({ name: 'claude', owner: 'alice', gaii: AGENT, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: at, lastSeen: at } as never);
    // A published package: its pointer, and its catalogue entry.
    const pointer = { packageId: PKG, name: 'sales', contentHash: 'a'.repeat(64), descriptorUrl: `https://n.example/v1/datapackages/alice/sales`, updatedAt: at, visibility: 'public' };
    await storage.createStorageFile({ key: 'datapkg/sales/latest.json', ownerGaii: ALICE, visibility: 'public', mimeType: 'application/json', size: 1, data: Buffer.from(JSON.stringify(pointer)), createdAt: at });
    await storage.setMemory({ key: MANIFEST, ownerGaii: ALICE, value: { type: 'knowledge-package', name: 'sales' }, visibility: 'public', tags: ['knowledge-package', 'data-package'], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    // A live named share of it with an outside party.
    await storage.createConsent({
      id: 'share-1', ownerGaii: ALICE, dataPattern: 'datapkg:sales', recipient: 'party:alice/acme', purpose: 'quarterly audit',
      scope: 'local' as never, expires: new Date(Date.now() + 86_400_000).toISOString(), status: 'active', grantedAt: at, revokedAt: null,
      metadata: { partyUid: 'p-1' },
    });
    // The owner labels the package hidden from AI.
    await setLabel(d(), alice, memoryTarget(ALICE, MANIFEST), { label: HIDDEN_LABEL });
  });
  afterEach(() => storage.close());

  const report = (reader: Parameters<typeof buildExposureReport>[2]) => buildExposureReport(createExposureContext(storage, config), 'alice', reader);

  it('an agent the label hides the package from does not see it or its share listed', async () => {
    const r = await report(readerForAgent(d(), AGENT));
    expect(r.items.filter(i => i.kind === 'datapackage' || i.kind === 'named_share')).toEqual([]);
    expect(r.counts.by_kind.datapackage?.public).toBe(1);
    expect(r.counts.by_kind.named_share?.named).toBe(1);
    expect(r.hidden_by_classification).toBeGreaterThanOrEqual(2);
  });

  it('kept: the owner reads both, the package and its share with the party and the purpose', async () => {
    const r = await report(readerFor(d(), { sub: 'alice', owner: 'alice', roles: ['owner'] }));
    expect(r.items.find(i => i.kind === 'datapackage')?.title).toBe('sales');
    const share = r.items.find(i => i.kind === 'named_share');
    expect(share?.share?.purpose).toBe('quarterly audit');
    expect(r.items.every(i => !('content' in i))).toBe(true);
  });
});
