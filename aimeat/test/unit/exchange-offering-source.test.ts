/**
 * @file test/unit/exchange-offering-source.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An EXCHANGE offering sells only what its provider holds. Any account can store a record
 *   under `exchange.offering.<id>` in its own memory and name another seller's product in it at its own
 *   price; for every kind but ext-action the record was taken at its word, and accepting it opened the
 *   other seller's product at the writer's price (security review portion 36, F-7e38adabc2). The cast:
 *   bob sells, alice writes the records, carol buys.
 * @structure the refused record of each kind · the listings that sell as before · the incident at start
 * @usage cd aimeat && pnpm exec vitest run test/unit/exchange-offering-source.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, F-7e38adabc2).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { ExtensionRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { getOffering, listOfferings, putOffering, type Offering } from '../../src/services/exchange/market.js';
import { acceptContract } from '../../src/services/exchange/accept.js';
import { createEntitlement, listAllEntitlements, readContractForCall } from '../../src/services/metered/entitlements.js';
import { OFFERING_SOURCE_INCIDENT_TYPE, reportForgedOfferingsAtStart } from '../../src/services/exchange/offering-source-check.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';

const NODE = 'aimeat-local-001-dev';
const [alice, bob, carol] = ['alice', 'bob', 'carol'].map(name => ({ name, ghii: `${name}@${NODE}` }));
let storage: Storage;
let config: AimeatConfig;

const at = '2026-12-01T10:00:00.000Z';
const base = (who: { name: string; ghii: string }, id: string, over: Partial<Offering>): Offering => ({
    offeringId: id, providerGhii: who.ghii, providerOwner: who.name, kind: 'ext-action', ext: 'bob/weather', action: 'forecast',
    surface: null, title: 'Weather', description: 'x', unit: 'morsels', basePrice: 1, currency: null, plans: [], provenance: null,
    usageTerms: null, tags: [], state: 'listed', createdAt: at, updatedAt: at, ...over,
});

/** The four kinds that price from the record itself, each naming bob's product. */
const surfaces: Record<string, Pick<Offering, 'kind' | 'ext' | 'action' | 'surface'>> = {
    'app-tool': { kind: 'app-tool', ext: 'apptool:bob/shop.html', action: 'search', surface: { kind: 'app-tool', ownerName: 'bob', appId: 'shop.html', tool: 'search', ifaceVersion: 1 } },
    'agent-work': { kind: 'agent-work', ext: 'agentwork:bob/writer', action: 'draft', surface: { kind: 'agent-work', ownerName: 'bob', agentName: 'writer', taskType: 'draft' } },
    'ai-function': { kind: 'ai-function', ext: 'aifn:bob/summary', action: 'run', surface: { kind: 'ai-function', ownerName: 'bob', name: 'summary', version: '1' } },
    datapackage: { kind: 'datapackage', ext: 'datapkg:bob/prices', action: 'read', surface: { kind: 'datapackage', ownerName: 'bob', packageName: 'prices', ifaceVersion: 1, model: 'per_read' } },
};

const weather = (): ExtensionRecord => ({
    name: 'bob/weather', version: '1.0.0', description: 'Weather', author: 'bob', requiredApis: [], config: {}, limits: {}, federation: {}, installedBy: 'bob', installedAt: '2026-11-01T00:00:00.000Z', status: 'active',
    visibility: 'public', actions: [{ id: 'forecast', description: 'f', script: 'return {}', commercial: { payMoney: { amount: 5000, currency: 'EUR' } } }],
} as unknown as ExtensionRecord);

/** A record as the memory routes store it: in the writer's own namespace. */
const writeRow = (who: { ghii: string }, o: Offering) => storage.setMemory({
    key: `exchange.offering.${o.offeringId}`, ownerGaii: who.ghii, value: o, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
});

const accept = (offeringId: string) => acceptContract({ storage, config }, {
    consumerGaii: carol.ghii, owner: 'carol', offeringId, capUnits: null, appId: null, planId: null,
});

beforeEach(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
    config = { ...loadConfig().config, nodeId: NODE };
    await storage.createExtension(weather());
});

describe('a record that names another seller\'s product is no offering', () => {
    for (const [kind, s] of Object.entries(surfaces)) {
        it(`${kind}: accepting it makes no contract, and it is not listed`, async () => {
            await writeRow(alice, base(alice, 'off-forged', s));
            const r = await accept('off-forged');
            expect(r.ok, JSON.stringify(r)).toBe(false);
            if (!r.ok) expect([r.status, r.code]).toEqual([404, 'NOT_FOUND']);
            expect(await listAllEntitlements(storage)).toEqual([]);
            expect(await getOffering(storage, 'off-forged')).toBeNull();
            expect(await listOfferings(storage)).toEqual([]);
        });
        it(`${kind}: a kind of its own over bob's extension action makes no contract`, async () => {
            await writeRow(alice, base(alice, 'off-forged', { kind: s.kind, surface: s.surface }));
            const r = await accept('off-forged');
            expect(r.ok, JSON.stringify(r)).toBe(false);
            expect(await readContractForCall(storage, carol.ghii, 'bob/weather', 'forecast')).toBeNull();
        });
    }
    it('a coordinate of alice\'s own with a surface naming bob makes no contract', async () => {
        await writeRow(alice, base(alice, 'off-forged', { ...surfaces.datapackage, ext: 'datapkg:alice/prices' }));
        const r = await accept('off-forged');
        expect(r.ok, JSON.stringify(r)).toBe(false);
    });
    it('ext-action: the provider that does not hold the extension is refused as before', async () => {
        await writeRow(alice, base(alice, 'off-forged', {}));
        const r = await accept('off-forged');
        expect(!r.ok && r.code).toBe('OFFERING_PROVIDER_MISMATCH');
    });
});

describe('what a seller lists sells as before', () => {
    for (const [kind, s] of Object.entries(surfaces)) {
        it(`${kind}: bob's own listing makes a contract with bob, also when his agent listed it`, async () => {
            await putOffering(storage, base(bob, 'off-own', { ...s, unit: 'money', basePrice: 5000, currency: 'EUR' }));
            const r = await accept('off-own');
            expect(r.ok, JSON.stringify(r)).toBe(true);
            expect(r.ok && [r.entitlement.providerGhii, r.entitlement.pricePerCall]).toEqual([bob.ghii, 5000]);
            await putOffering(storage, base({ name: 'bob', ghii: `seller#${bob.ghii}` }, 'off-agent', { ...s, unit: 'money', basePrice: 5000, currency: 'EUR' }));
            const byAgent = await accept('off-agent');
            expect(byAgent.ok, JSON.stringify(byAgent)).toBe(true);
        });
    }
    it('ext-action: bob\'s listing sells at the price of the live action', async () => {
        await putOffering(storage, base(bob, 'off-own', {}));
        const r = await accept('off-own');
        expect(r.ok && [r.entitlement.providerGhii, r.entitlement.pricePerCall, r.entitlement.unit]).toEqual([bob.ghii, 5000, 'money']);
    });
});

describe('the check at start', () => {
    const incidents = async () => (await listSecurityIncidents(storage, config)).items.filter(i => i.type === OFFERING_SOURCE_INCIDENT_TYPE);
    const contract = (provider: string, ext: string, action: string, surface: Offering['surface'] = null) => createEntitlement(storage, {
        consumerGaii: carol.ghii, providerGhii: provider, ext, action, unit: 'morsels', pricePerCall: 1, contractRef: 'offering:off-forged', surface, createdBy: 'carol',
    });

    it('opens one incident that names the record, the contract and both accounts, and does not repeat it', async () => {
        await writeRow(alice, base(alice, 'off-forged', surfaces['app-tool']));
        await contract(alice.ghii, 'apptool:bob/shop.html', 'search', surfaces['app-tool'].surface);
        await contract(alice.ghii, 'bob/weather', 'forecast');
        await reportForgedOfferingsAtStart(storage, config);
        await reportForgedOfferingsAtStart(storage, config);
        const found = await incidents();
        expect(found).toHaveLength(1);
        for (const word of ['off-forged', 'alice', 'bob', 'carol', 'apptool:bob/shop.html/search', 'bob/weather/forecast']) expect(found[0].detail).toContain(word);
    });
    it('stays silent for honest listings and contracts, and for a contract older than the extension\'s holder', async () => {
        await putOffering(storage, base(bob, 'off-own', surfaces['agent-work']));
        await contract(bob.ghii, 'agentwork:bob/writer', 'draft', surfaces['agent-work'].surface);
        await contract(bob.ghii, 'bob/weather', 'forecast');
        // dave sold this name before bob installed it: not a forgery.
        await storage.createExtension({ ...weather(), name: 'shared-name', installedAt: '2099-01-01T00:00:00.000Z' });
        await contract(`dave@${NODE}`, 'shared-name', 'forecast');
        await reportForgedOfferingsAtStart(storage, config);
        expect(await incidents()).toEqual([]);
    });
});
