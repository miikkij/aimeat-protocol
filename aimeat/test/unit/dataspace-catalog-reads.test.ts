/**
 * @file test/unit/dataspace-catalog-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one data space catalogue request reads (security review portion 48, F-1e5a14980a): one
 *   dataset reads the listings of its own owner, the participant's parties are one query for the whole
 *   node, and a catalogue page builds the offers of that page only. The pages together still show every
 *   dataset once, and a listing under another account's id is offered to nobody.
 * @version-history
 *   2026-12-23 — Initial (security review portion 48).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { invalidateDatasetFacts } from '../../src/services/datapackage/catalogue-facts.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { catalogPage, datasetFor } from '../../src/services/dataspace/catalog.js';
import { datasetIdOf } from '../../src/services/dataspace-record/contract.js';
import { ensureParticipantParty, participantParties } from '../../src/services/dataspace/internal/participant.js';

const NODE = 'unit-dspcat-001';
const WHO = { id: 'did:web:buyer.example', method: 'dcp' as const };
let raw: Storage;
let storage: Storage;
let config: AimeatConfig;
let calls: Array<{ fn: string; args: unknown[] }>;
const deps = () => ({ storage, config });

const listing = (owner: string, pkg: string, id = `off-${owner}-${pkg}`): Offering => ({
    offeringId: id, providerGhii: `${owner}@${NODE}`, providerOwner: owner, kind: 'datapackage', ext: `datapkg:${owner}/${pkg}`, action: 'read',
    surface: { kind: 'datapackage', ownerName: owner, packageName: pkg, ifaceVersion: 1, model: 'per_read' },
    title: pkg, description: 'A table', unit: 'money', basePrice: 1000, currency: 'EUR', plans: [], state: 'listed',
} as unknown as Offering);

async function publish(owner: string, name: string, visibility: 'public' | 'private'): Promise<void> {
    const ghii = `${owner}@${NODE}`;
    const out = await publishPackage({ storage: raw, config }, ghii, {
        name, changes: 'First.', visibility, resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
    } as Parameters<typeof publishPackage>[2], { gaii: ghii, kind: 'manual' });
    expect(out.ok, JSON.stringify(out)).toBe(true);
}

beforeEach(() => {
    raw = new SqliteStorage(':memory:') as unknown as Storage;
    calls = [];
    storage = new Proxy(raw, {
        get(target, prop, receiver) {
            const v = Reflect.get(target, prop, receiver) as unknown;
            if (typeof v !== 'function') return v;
            return (...args: unknown[]) => { calls.push({ fn: String(prop), args }); return (v as (...a: unknown[]) => unknown).apply(target, args); };
        },
    });
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', dataspaceEnabled: true };
    invalidateDatasetFacts();
});

/** The reads that go over every account's listings. */
const wideListingReads = () => calls.filter(c => c.fn === 'listAllMemory' && (c.args[0] as { prefix?: string })?.prefix === 'exchange.offering.');

describe('one dataset', () => {
    it('is built from its own owner\'s listings, not from every listing of the node', async () => {
        await publish('alice', 'paid', 'private');
        await putOffering(raw, listing('alice', 'paid'));
        for (let i = 0; i < 20; i++) await putOffering(raw, listing('bob', `other-${i}`));
        const ds = await datasetFor(deps(), WHO, datasetIdOf('alice', 'paid'));
        expect(ds?.offers.map(o => o.ref)).toEqual(['off-alice-paid']);
        expect(wideListingReads()).toHaveLength(0);
    });

    it('a listing stored under an id another account wrote first is not offered', async () => {
        await publish('bob', 'copy', 'private');
        await putOffering(raw, listing('alice', 'paid', 'off-shared'));
        await new Promise(r => setTimeout(r, 5));
        await putOffering(raw, listing('bob', 'copy', 'off-shared'));
        expect(await datasetFor(deps(), WHO, datasetIdOf('bob', 'copy'))).toBeNull();
    });
});

describe('the parties of a participant', () => {
    it('are one query, however many accounts keep parties', async () => {
        for (let i = 0; i < 30; i++) await ensureParticipantParty(raw, `owner${i}@${NODE}`, i === 7 ? WHO.id : 'did:web:else.example', 'dsp:x');
        const found = await participantParties(storage, WHO.id);
        expect(found.map(f => f.ownerGhii)).toEqual([`owner7@${NODE}`]);
        expect(calls.length).toBeLessThanOrEqual(2);
    });
});

describe('a catalogue page', () => {
    it('builds the offers of its own page, and the pages together hold every dataset once', async () => {
        const names = Array.from({ length: 9 }, (_, i) => `table-${i}`);
        for (const n of names) await publish('alice', n, 'public');
        invalidateDatasetFacts();
        const all = (await catalogPage(deps(), WHO, 0, 100)).datasets;
        expect(all).toHaveLength(9);
        calls = [];
        const first = await catalogPage(deps(), WHO, 0, 4);
        const mentioned = new Set(JSON.stringify(calls.filter(c => c.fn !== 'getMemoryByKeysAnyOwner').map(c => c.args)).match(/table-\d/g) ?? []);
        expect(first.datasets).toHaveLength(4);
        expect(mentioned.size, 'only the packages of the page, and the one that says there is a next page, are read').toBeLessThanOrEqual(5);
        const seen = first.datasets.map(d => d.id);
        let next = first.next;
        while (next !== undefined) {
            const page = await catalogPage(deps(), WHO, next, 4);
            seen.push(...page.datasets.map(d => d.id));
            next = page.next;
        }
        expect(new Set(seen).size).toBe(9);
        expect(seen).toHaveLength(9);
        expect(new Set(seen)).toEqual(new Set(all.map(d => d.id)));
    });

    it('a package that is gone leaves no hole: the page is filled from the next one, and there is no empty last page', async () => {
        for (let i = 0; i < 5; i++) await publish('alice', `table-${i}`, 'public');
        await putOffering(raw, listing('alice', 'aaa-gone'));
        invalidateDatasetFacts();
        const page = await catalogPage(deps(), WHO, 0, 5);
        expect(page.datasets.map(d => d.name)).toEqual(['table-0', 'table-1', 'table-2', 'table-3', 'table-4']);
        expect(page.next).toBeUndefined();
        expect((await catalogPage(deps(), WHO, 500, 5)).datasets).toEqual([]);
    });
});
