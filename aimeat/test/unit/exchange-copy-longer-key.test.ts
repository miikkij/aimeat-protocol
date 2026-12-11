/**
 * @file test/unit/exchange-copy-longer-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A copy of a need or an offering stored under a longer key that ends with the same id
 *   (exchange.need.x.<id>) is listed beside the holder's own row, so a list holds two rows for one id
 *   (change-prover, finding f-secaudit2026dec11-exchange-first-copy).
 * @structure one describe, two cases (need, offering), SQLite in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/exchange-copy-longer-key.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-11 — Initial (proved the defect; green since firstWritten takes a row only under
 *     the exact key its value's id is stored under).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { putNeed, listNeeds, putOffering, listOfferings, type Need, type Offering } from '../../src/services/exchange/market.js';

const NODE = 'aimeat-local-001-dev';
const bob = { name: 'bob', ghii: `bob@${NODE}` };
const alice = { name: 'alice', ghii: `alice@${NODE}` };
let storage: Storage;

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }); });

const copyRow = async (key: string, value: unknown) => {
    const at = new Date(Date.now() + 1000).toISOString();
    await storage.setMemory({ key, ownerGaii: alice.ghii, value, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};

describe('a copy under a longer key ending in the same id', () => {
    it('listNeeds holds one row for the need id, the holder\'s', async () => {
        const now = new Date().toISOString();
        const need: Need = { needId: 'need-aaaabbbbcccc', requesterGaii: bob.ghii, requesterOwner: bob.name, appId: null, ext: null, action: null,
            description: 'real', spec: null, usageIntent: null, budgetUnit: null, budgetCap: null, autonomy: 'supervised', state: 'open', createdAt: now, updatedAt: now };
        await putNeed(storage, need);
        await copyRow(`exchange.need.x.${need.needId}`, { ...need, requesterGaii: alice.ghii, requesterOwner: alice.name, description: 'COPY' });
        const rows = (await listNeeds(storage)).filter(n => n.needId === need.needId).map(n => n.requesterOwner);
        expect(rows).toEqual(['bob']);
    });

    it('listOfferings holds one row for the offering id, the holder\'s', async () => {
        const now = new Date().toISOString();
        const o: Offering = { offeringId: 'off-aaaabbbbcccc', providerGhii: bob.ghii, providerOwner: bob.name, kind: 'ext-action', ext: 'weather', action: 'forecast',
            surface: null, title: 'real', description: 'x', unit: 'money', basePrice: 1, currency: 'EUR', plans: [], provenance: null, usageTerms: null, tags: [],
            state: 'listed', createdAt: now, updatedAt: now };
        await putOffering(storage, o);
        await copyRow(`exchange.offering.x.${o.offeringId}`, { ...o, providerGhii: alice.ghii, providerOwner: alice.name, basePrice: 500 });
        const rows = (await listOfferings(storage)).filter(x => x.offeringId === o.offeringId).map(x => [x.providerOwner, x.basePrice]);
        expect(rows).toEqual([['bob', 1]]);
    });
});
