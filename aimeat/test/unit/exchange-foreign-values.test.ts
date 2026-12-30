/**
 * @file test/unit/exchange-foreign-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One EXCHANGE record of a wrong shape stops nobody else's list. The holder of an account may
 *   write a listing, a need or a bid of their own through the memory routes, and every browse reads the
 *   records of every account. Each record here goes through the memory write itself. The cast: alice's
 *   records are right, bob's are the wrong ones, carol buys.
 * @structure listings · needs · bids · contract prices · the start check · real text
 * @usage cd aimeat && pnpm exec vitest run test/unit/exchange-foreign-values.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V2-1, V2-2, V2-8, V2-9, V2-10).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import {
    agentWorkCoordinate, filterOfferings, getNeed, getOffering, listBids, listNeeds, listOfferings, matchOfferings, putBid, putNeed, putOffering, type Offering,
} from '../../src/services/exchange/market.js';
import { offeringToOdps, odpsToYaml } from '../../src/services/exchange/odps.js';
import { MARKET_LIMITS, MARKET_PRICE_MAX } from '../../src/services/exchange/market-limits.js';
import { browseOfferings } from '../../src/services/exchange-read/offering-read.js';
import { acceptContract } from '../../src/services/exchange/accept.js';
import { listAllEntitlements } from '../../src/services/metered/entitlements.js';
import { OFFERING_SOURCE_INCIDENT_TYPE, reportForgedOfferingsAtStart } from '../../src/services/exchange/offering-source-check.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { offerItem } from '../../src/services/reuse/internal/offers.js';
import { matchNews, type News } from '../../src/services/reuse/internal/match-news.js';

const NODE = 'unit-foreign-exchange';
setThisNodeId(NODE);
const ghii = (name: string) => `${name}@${NODE}`;
const at = '2026-12-01T10:00:00.000Z';
/** An object no template literal, join or String() can turn into text. */
const NOT_TEXT = { toString: 1 };

let storage: Storage;
let config: AimeatConfig;

/** A record as its account holder stores it: the memory write, with its own checks. */
async function stored(owner: string, key: string, value: unknown): Promise<void> {
    const out = await writeMemoryRecord({ storage, config }, { principal: ghii(owner), targetGaii: ghii(owner), roles: ['owner'], scopes: [] }, { key, value, visibility: 'public', pipeline: 'test' });
    expect(out.ok, JSON.stringify(out)).toBe(true);
}

const listing = (owner: string, id: unknown, over: Record<string, unknown> = {}): Offering => ({
    offeringId: id, providerGhii: ghii(owner), providerOwner: owner, kind: 'agent-work', ...agentWorkCoordinate(owner, 'helper', 'summarise'),
    surface: { kind: 'agent-work', ownerName: owner, agentName: 'helper', taskType: 'summarise' }, title: 'Summary', description: 'A summary of a text',
    unit: 'morsels', basePrice: 1, currency: null, plans: [], usageTerms: null, provenance: null, tags: ['summary'], state: 'listed', createdAt: at, updatedAt: at, ...over,
} as unknown as Offering);

beforeEach(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
});

describe('a listing of a wrong shape', () => {
    /** Every list of the market, as the callers read it. */
    async function idsEverywhere(): Promise<Record<string, unknown[]>> {
        const ids = (rows: Array<{ offeringId?: unknown; offering_id?: unknown }>) => rows.map(o => o.offeringId ?? o.offering_id).sort();
        const all = await listOfferings(storage);
        return {
            list: ids(all),
            text: ids(await filterOfferings(storage, { text: 'summary' })),
            match: ids((await matchOfferings(storage, { text: 'summary' })) as never),
            browse: ids((await browseOfferings({ storage, config }, { reconcileFor: null })).offerings as never),
            search: ids((await browseOfferings({ storage, config }, { reconcileFor: null, q: 'summary' })).offerings as never),
            reuse: all.map(o => offerItem(config, o)).map((_, i) => all[i]!.offeringId).sort(),
        };
    }
    const everywhere = (ids: string[]) => ({ list: ids, text: ids, match: ids, browse: ids, search: ids, reuse: ids });

    it.each([
        ['an id that is an object', { offeringId: NOT_TEXT }], ['a price in words', { basePrice: 'x' }], ['a negative price', { basePrice: -5 }],
        ['a price over the limit', { basePrice: MARKET_PRICE_MAX + 1 }], ['an action that is a number', { action: 5 }], ['a kind that is an object', { kind: NOT_TEXT }],
        ['a surface that is a list', { surface: [1] }], ['a currency nobody sells in', { unit: 'money', currency: 'XYZ' }], ['an id that is half a character', { offeringId: 'off-\ud83d' }],
        ['a month of a package without its plan', { kind: 'datapackage', ext: 'datapkg:bob/two', action: 'read', unit: 'money', basePrice: 1000, currency: 'EUR', plans: undefined, surface: { kind: 'datapackage', ownerName: 'bob', packageName: 'two', ifaceVersion: 1, model: 'per_month' } }],
    ])('%s: it is no listing, and the others are listed', async (_what, over) => {
        await putOffering(storage, listing('alice', 'off-good'));
        await stored('bob', 'exchange.offering.off-bad', listing('bob', 'off-bad', over));
        expect(await idsEverywhere()).toEqual(everywhere(['off-good']));
        expect((await getOffering(storage, 'off-good'))?.title).toBe('Summary');
        expect(await getOffering(storage, 'off-bad')).toBeNull();
    });

    it.each([
        ['tags that are an object', { tags: { a: 1 } }], ['tags that are a number', { tags: 5 }], ['tags that hold null', { tags: [null, 5, 'summary'] }], ['plans that are a number', { plans: 5 }],
        ['plans that hold null', { plans: [null] }], ['a description that is an object', { description: NOT_TEXT }], ['usage terms in words', { usageTerms: 'all' }], ['a time that is an object', { updatedAt: NOT_TEXT, createdAt: 5 }],
    ])('%s: the field reads as absent, and the listing stays', async (_what, over) => {
        await putOffering(storage, listing('alice', 'off-good'));
        await stored('bob', 'exchange.offering.off-odd', listing('bob', 'off-odd', over));
        expect(await idsEverywhere()).toEqual(everywhere(['off-good', 'off-odd']));
    });

    it('its open data description is made without the ODPS and provenance fields of a wrong type, and with the right ones', async () => {
        const words = '我能吞下玻璃而不傷身體 أنا قادر 👩‍👩‍👧‍👦';
        await stored('bob', 'exchange.offering.off-odd', listing('bob', 'off-odd', {
            odps: { language: 5, valueProposition: words, categories: 'a', sla: 7, dataQuality: [null], dataHolder: { legalName: NOT_TEXT }, useCases: [null], license: 'x', laterField: { a: 1 } },
            provenance: { source: words, snapshotHash: 5, lineage: 'x' },
        }));
        const offering = (await getOffering(storage, 'off-odd'))!;
        expect(offering.odps).toEqual({ valueProposition: words, laterField: { a: 1 } });
        expect(offering.provenance).toEqual({ source: words });
        const doc = offeringToOdps({ offering, rakePercent: 0, baseUrl: 'https://node.test', nodeId: NODE });
        expect(JSON.stringify(doc)).toContain(words);
        expect(odpsToYaml(doc)).toContain('product:');
    });

    it('a title that is no text reads as an empty one, so the rest of the listing still sells', async () => {
        await stored('bob', 'exchange.offering.off-odd', listing('bob', 'off-odd', { title: NOT_TEXT }));
        expect((await listOfferings(storage)).map(o => [o.offeringId, o.title])).toEqual([['off-odd', '']]);
    });

    it('a listing from before the kinds, the plans and the terms stays as it was, and its unknown fields are kept', async () => {
        const old = { offeringId: 'off-old', providerGhii: ghii('alice'), providerOwner: 'alice', ext: 'weather', action: 'forecast', title: 'Weather', description: 'x', unit: 'morsels', basePrice: 0, currency: null, state: 'listed', createdAt: at, updatedAt: at, fromANewerNode: { a: 1 } };
        await stored('alice', 'exchange.offering.off-old', old);
        const read = await getOffering(storage, 'off-old');
        expect(read).toMatchObject({ offeringId: 'off-old', ext: 'weather', basePrice: 0, plans: [], usageTerms: null, tags: [], fromANewerNode: { a: 1 } });
        expect(read && 'kind' in read).toBe(false);
        expect((await storage.getMemory(ghii('alice'), 'exchange.offering.off-old'))?.value).toEqual(old);
    });

    it('text of any script reads back unchanged, and one that is too long is cut between characters', async () => {
        const title = '我能吞下玻璃而不傷身體 · أنا قادر على أكل الزجاج · 👩‍👩‍👧‍👦 𠜎𠜱';
        await stored('alice', 'exchange.offering.off-words', listing('alice', 'off-words', { title, description: '𠜎'.repeat(MARKET_LIMITS.description), tags: ['玻璃', '👩‍👩‍👧‍👦'] }));
        const o = (await getOffering(storage, 'off-words'))!;
        expect([o.title, o.tags]).toEqual([title, ['玻璃', '👩‍👩‍👧‍👦']]);
        expect(o.description.length).toBeLessThanOrEqual(MARKET_LIMITS.description);
        expect(o.description.replaceAll('𠜎', '')).toBe('');
        expect((await matchOfferings(storage, { text: '玻璃' })).length).toBe(1);
    });
});

describe('a need of a wrong shape', () => {
    const need = (owner: string, id: unknown, over: Record<string, unknown> = {}) => ({
        needId: id, requesterGaii: ghii(owner), requesterOwner: owner, appId: null, ext: null, action: null, description: 'Medicine shortages by week', spec: null,
        usageIntent: null, budgetUnit: null, budgetCap: null, autonomy: 'supervised', state: 'open', createdAt: at, updatedAt: at, ...over,
    }) as never;

    it.each([['an app that is a number', { appId: 5 }], ['a description that is a number', { description: 5 }], ['no description', { description: undefined }], ['a budget in words', { budgetCap: 'much' }], ['an interface that is a list', { spec: [1] }]])(
        '%s: the field reads as absent', async (_what, over) => {
            await putNeed(storage, need('alice', 'need-good'));
            await stored('bob', 'exchange.need.need-odd', need('bob', 'need-odd', over));
            const open = await listNeeds(storage, { openOnly: true });
            expect(open.map(n => n.needId).sort()).toEqual(['need-good', 'need-odd']);
            // What services/reuse/internal/notices.ts matches a new package with: each need's description.
            const news = { owner: 'dave', material: 'pkg:dave/one', terms: {}, text: { title: 'Medicine shortages', description: 'Shortages of medicine by week', keywords: [], body: '' }, mayHave: async () => true } as unknown as News;
            const hits = await matchNews(open.map(n => [n.description]), news);
            expect(hits[open.findIndex(n => n.needId === 'need-good')]).not.toBeNull();
        });

    it('an id that is an object: it is no need, and the others are listed', async () => {
        await putNeed(storage, need('alice', 'need-good'));
        await stored('bob', 'exchange.need.need-bad', need('bob', NOT_TEXT));
        expect((await listNeeds(storage, { openOnly: true })).map(n => n.needId)).toEqual(['need-good']);
    });

    it('a need with its interface reads back as it was asked', async () => {
        const spec = { requiredFields: ['名前', 'price'], format: 'json', inputSchema: { type: 'object' } };
        await putNeed(storage, need('alice', 'need-spec', { spec, appId: 'shop.html', budgetUnit: 'money', budgetCap: 5000 }));
        expect(await getNeed(storage, 'need-spec')).toMatchObject({ spec, appId: 'shop.html', budgetUnit: 'money', budgetCap: 5000 });
    });
});

describe('a bid of a wrong shape', () => {
    const bid = (owner: string, id: unknown, over: Record<string, unknown> = {}) => ({
        bidId: id, needId: 'need-a', bidderGhii: ghii(owner), bidderOwner: owner, offeringId: null, ext: `${owner}/weather`, action: 'forecast', planId: null, note: '', state: 'open', createdAt: at, ...over,
    }) as never;
    it.each([['an id that is an object', { bidId: NOT_TEXT }], ['an action that is a number', { action: 5 }], ['a price in words', { price: 'cheap' }]])('%s: the other bids are listed', async (_what, over) => {
        await putBid(storage, bid('alice', 'bid-good', { price: { amount: 5000, currency: 'EUR', plan: { model: 'per_call' } } }));
        await stored('bob', 'exchange.bid.need-a.bid-bad', bid('bob', 'bid-bad', over));
        expect((await listBids(storage, 'need-a')).map(b => b.bidId)).toEqual(['bid-good']);
    });
    it('a bid from before the price was kept is listed without one', async () => {
        await putBid(storage, bid('alice', 'bid-old'));
        const [b] = await listBids(storage, 'need-a');
        expect(b && 'price' in b).toBe(false);
    });
});

describe('a contract is made only on a price this node sells at', () => {
    const money = { unit: 'money', basePrice: 5000, currency: 'EUR' };
    const accept = (planId: string | null) => acceptContract({ storage, config }, { consumerGaii: ghii('carol'), owner: 'carol', offeringId: 'off-1', capUnits: 1_000_000, appId: null, planId });
    const bundle = (blockPrice: unknown) => ({ ...money, plans: [{ id: 'p', model: 'bundle', blockSize: 10, blockPrice }] });

    it.each([
        ['a block price in words', bundle('five'), 'p'], ['a negative block price', bundle(-5_000_000), 'p'], ['a part of a micro-unit', bundle(0.4), 'p'], ['a block price over the limit', bundle(1e300), 'p'],
        ['a period in words', { ...money, plans: [{ id: 'p', model: 'subscription', periodSeconds: 'x', periodPrice: 5, callsPerWindow: 10, windowSeconds: 60 }] }, 'p'],
        ['a currency nobody sells in', { ...money, currency: 'XYZ' }, null], ['a currency that is an object', { ...money, currency: { a: 1 } }, null], ['a price over the limit', { ...money, basePrice: 1e300 }, null],
    ])('%s: no contract is made', async (_what, over, planId) => {
        await stored('bob', 'exchange.offering.off-1', listing('bob', 'off-1', over));
        const out = await accept(planId);
        expect(out.ok, JSON.stringify(out)).toBe(false);
        expect(await listAllEntitlements(storage)).toEqual([]);
    });

    it.each([['EUR'], ['USD']])('a listing in %s sells by the call and by the block', async (currency) => {
        await stored('bob', 'exchange.offering.off-1', listing('bob', 'off-1', { ...bundle(40_000), currency }));
        const block = await accept('p');
        expect(block.ok && [block.entitlement.currency, block.entitlement.pricing]).toEqual([currency, expect.objectContaining({ model: 'bundle', blockSize: 10, blockPrice: 40_000 })]);
        const call = await accept(null);
        expect(call.ok && [call.entitlement.unit, call.entitlement.pricePerCall]).toEqual(['money', 5000]);
    });
});

describe('the check for forged listings at start', () => {
    it('names the forged listing beside a record whose id is an object', async () => {
        // The id is wrong and so is the source: it named another account's product.
        await stored('bob', 'exchange.offering.aaa', listing('bob', NOT_TEXT, { ...agentWorkCoordinate('alice', 'helper', 'summarise') }));
        await stored('bob', 'exchange.offering.bbb', listing('bob', 'bbb', { ext: { a: 1 } }));
        await stored('bob', 'exchange.offering.ccc', listing('bob', 'ccc', { surface: 5 }));
        await stored('bob', 'exchange.offering.off-forged', listing('bob', 'off-forged', { ...agentWorkCoordinate('alice', 'helper', 'summarise') }));
        await reportForgedOfferingsAtStart(storage, config);
        const found = (await listSecurityIncidents(storage, config)).items.filter(i => i.type === OFFERING_SOURCE_INCIDENT_TYPE);
        expect(found).toHaveLength(1);
        expect(found[0]!.detail).toContain('off-forged');
        expect(found[0]!.detail).toContain('the listing aaa of bob');
    });
});
