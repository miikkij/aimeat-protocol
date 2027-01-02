/**
 * @file test/unit/pacing-apart-from-price.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A morsel amount is never stored in, or shown from, a field that holds a money amount (Core
 *   PACE-05). Each case reads the stored record itself, and then what the services make of it: the amount
 *   of a call is the same in both stored forms. Runs on SQLite, and on PostgreSQL where DATABASE_URL is set.
 * @structure what is written · the older form · the once-only step · the public listing of an app
 * @usage cd aimeat && pnpm exec vitest run test/unit/pacing-apart-from-price.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { appToolExt, buildAppAgentSurface } from '../../src/services/app/agent-surface.js';
import { getOffering, listOfferings, putOffering, type Offering } from '../../src/services/exchange/market.js';
import { PACING_FORM_KEY, storePacingApartOnce } from '../../src/services/exchange/pacing-form-once.js';
import {
    createEntitlement, entitlementKey, issueGrant, listGrantsByProvider, NS_ENTITLEMENT, NS_GRANT_PUBLIC, readContractForCall,
} from '../../src/services/metered/entitlements.js';
import { storedContract, storedOffering } from '../../src/services/metered/per-call-amount.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('pacing-apart-from-price');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const AT = '2026-12-01T10:00:00.000Z';

let storage: Storage;
let config: AimeatConfig;
let NODE = '', SELLER = '', BUYER = '';
type Fields = Record<string, unknown>;

const listing = (over: Partial<Offering> = {}): Offering => ({
    offeringId: `off-${randomUUID().slice(0, 8)}`, kind: 'ext-action', ext: 'weather', action: 'today', title: 'Weather', description: 'The weather of today',
    providerGhii: SELLER, providerOwner: 'alice', unit: 'morsels', basePrice: 5, currency: null, state: 'listed', tags: [], createdAt: AT, updatedAt: AT, ...over,
} as unknown as Offering);
const money = { unit: 'money', basePrice: 10_000, currency: 'EUR' } as const;
const contract = (over: Partial<Parameters<typeof createEntitlement>[1]> = {}) => createEntitlement(storage, {
    consumerGaii: BUYER, providerGhii: SELLER, ext: 'weather', action: 'today', unit: 'morsels', currency: null, pricePerCall: 5, capUnits: 100, tollMorsels: 0,
    rakePercent: 0, contractRef: 'offering:off-1', createdBy: 'bob', carrySpend: null, ...over,
});
const raw = async (owner: string, key: string): Promise<Fields> => (await storage.getMemory(owner, key))!.value as Fields;
/** The record as a node from before 2027-01-02 wrote it: the amount in the price field. */
const inOlderForm = async (owner: string, key: string, price: string, amount: number): Promise<void> => {
    const rec = (await storage.getMemory(owner, key))!;
    const value: Fields = { ...rec.value as Fields, [price]: amount };
    delete value.perCallMorsels;
    await storage.setMemory({ ...rec, value, version: rec.version + 1 });
};
const listingKey = (o: Offering): string => `exchange.offering.${o.offeringId}`;
const contractKey = (): string => entitlementKey(BUYER, 'weather', 'today');

describe.each(names)('on %s', (backend) => {
    beforeEach(() => {
        storage = storageOf(backend);
        NODE = `node-${randomUUID().slice(0, 8)}`;
        config = { nodeId: NODE, baseUrl: 'https://node.test', pacingTollDefault: 0, commerceFeePercent: 0, marketplaceFeeMode: 'burn' } as unknown as AimeatConfig;
        [SELLER, BUYER] = [`alice@${NODE}`, `bob@${NODE}`];
    });

    describe('what is written', () => {
        it('a free listing has price 0 and its pacing in a field of its own, and is read as before', async () => {
            const o = listing();
            await putOffering(storage, o);
            expect(await raw(SELLER, listingKey(o))).toMatchObject({ unit: 'morsels', basePrice: 0, perCallMorsels: 5 });
            expect((await getOffering(storage, o.offeringId))?.basePrice).toBe(5);
            expect(await getOffering(storage, o.offeringId)).not.toHaveProperty('perCallMorsels');
        });

        it('a listing for money is stored with its price and nothing beside it', async () => {
            const o = listing(money);
            await putOffering(storage, o);
            const stored = await raw(SELLER, listingKey(o));
            expect(stored).toMatchObject({ unit: 'money', basePrice: 10_000, currency: 'EUR' });
            expect(stored).not.toHaveProperty('perCallMorsels');
        });

        it('a contract on pacing the same, and one for money keeps its price', async () => {
            await contract();
            expect(await raw(NS_ENTITLEMENT, contractKey())).toMatchObject({ pricePerCall: 0, perCallMorsels: 5 });
            expect((await readContractForCall(storage, BUYER, 'weather', 'today'))?.pricePerCall).toBe(5);
            await contract({ unit: 'money', currency: 'EUR', pricePerCall: 300 });
            const stored = await raw(NS_ENTITLEMENT, contractKey());
            expect(stored).toMatchObject({ unit: 'money', pricePerCall: 300 });
            expect(stored).not.toHaveProperty('perCallMorsels');
        });
    });

    describe('the older form, and a node of the release before that writes beside this one', () => {
        it('an amount in the price field is read as it was', async () => {
            const o = listing();
            await putOffering(storage, o);
            await inOlderForm(SELLER, listingKey(o), 'basePrice', 8);
            expect((await getOffering(storage, o.offeringId))?.basePrice).toBe(8);
            await contract();
            await inOlderForm(NS_ENTITLEMENT, contractKey(), 'pricePerCall', 9);
            expect((await readContractForCall(storage, BUYER, 'weather', 'today'))?.pricePerCall).toBe(9);
        });

        it('with both fields set, the price field is the newer: the older node wrote it last', async () => {
            await contract();
            const rec = (await storage.getMemory(NS_ENTITLEMENT, contractKey()))!;
            await storage.setMemory({ ...rec, value: { ...rec.value as Fields, pricePerCall: 12 }, version: rec.version + 1 });
            expect((await readContractForCall(storage, BUYER, 'weather', 'today'))?.pricePerCall).toBe(12);
        });
    });

    describe('the once-only step', () => {
        it('moves listings, contracts and grants out of the price field, leaves money and the time of change, and runs once', async () => {
            const [free, paid] = [listing(), listing({ ...money, action: 'week' })];
            for (const o of [free, paid]) await putOffering(storage, o);
            await inOlderForm(SELLER, listingKey(free), 'basePrice', 5);
            await contract();
            await inOlderForm(NS_ENTITLEMENT, contractKey(), 'pricePerCall', 6);
            await issueGrant(storage, {
                consumerGaii: `carol@${NODE}`, providerGhii: SELLER, ext: 'weather', action: 'today', unit: 'morsels', currency: null,
                listPricePerCall: 5, grantedBy: 'alice', reason: null,
            } as unknown as Parameters<typeof issueGrant>[1]);
            const grantRec = (await storage.listMemory(NS_GRANT_PUBLIC, { prefix: 'entgrant.' })).find(r => (r.value as Fields).providerGhii === SELLER)!;
            expect((grantRec.value as Fields).grant).toMatchObject({ listPricePerCall: 0, listPerCallMorsels: 5 });
            await storage.setMemory({ ...grantRec, value: { ...grantRec.value as Fields, grant: { ...(grantRec.value as { grant: Fields }).grant, listPricePerCall: 5 } }, version: grantRec.version + 1 });
            const before = { free: (await storage.getMemory(SELLER, listingKey(free)))!, paid: (await storage.getMemory(SELLER, listingKey(paid)))! };

            const done = await storePacingApartOnce(storage, config);
            expect(done!.moved).toBeGreaterThanOrEqual(3);
            const after = (await storage.getMemory(SELLER, listingKey(free)))!;
            expect(after.value).toMatchObject({ basePrice: 0, perCallMorsels: 5 });
            expect([after.updatedAt, after.visibility, after.tags]).toEqual([before.free.updatedAt, before.free.visibility, before.free.tags]);
            expect(await storage.getMemory(SELLER, listingKey(paid))).toEqual(before.paid);
            expect(await raw(NS_ENTITLEMENT, contractKey())).toMatchObject({ pricePerCall: 0, perCallMorsels: 6 });
            expect((await storage.getMemory(NS_GRANT_PUBLIC, grantRec.key))!.value).toMatchObject({ grant: { listPricePerCall: 0, listPerCallMorsels: 5 } });

            // What the services read is the same as before the step.
            expect((await getOffering(storage, free.offeringId))?.basePrice).toBe(5);
            expect((await readContractForCall(storage, BUYER, 'weather', 'today'))?.pricePerCall).toBe(6);
            expect((await listGrantsByProvider(storage, SELLER)).map(g => g.grant?.listPricePerCall)).toEqual([5]);

            expect(await storePacingApartOnce(storage, config)).toBeNull();
            expect(await storage.getMemory(`system@${NODE}`, PACING_FORM_KEY)).not.toBeNull();
        });

        it('a listing of a wrong shape does not stop it', async () => {
            const o = listing();
            await putOffering(storage, o);
            await inOlderForm(SELLER, listingKey(o), 'basePrice', 5);
            for (const [i, value] of [null, 'text', [], { unit: 'morsels' }, { unit: 'morsels', basePrice: 'five' }].entries()) {
                await storage.setMemory({ key: `exchange.offering.odd-${i}-${NODE}`, ownerGaii: BUYER, value, visibility: 'public', tags: [], version: 1, createdAt: AT, updatedAt: AT, flagCount: 0 } as never);
            }
            expect(await storePacingApartOnce(storage, config)).not.toBeNull();
            expect(await raw(SELLER, listingKey(o))).toMatchObject({ basePrice: 0, perCallMorsels: 5 });
            expect(await raw(BUYER, `exchange.offering.odd-4-${NODE}`)).toEqual({ unit: 'morsels', basePrice: 'five' });
        });
    });

    it("an app's public description: a free listing states toll_morsels and no price field, one for money its price", async () => {
        const ext = appToolExt('alice', 'sky.html');
        const surface = (tool: string) => ({ kind: 'app-tool', ownerName: 'alice', appId: 'sky.html', tool });
        await putOffering(storage, listing({ kind: 'app-tool', ext, action: 'look', surface: surface('look') } as unknown as Partial<Offering>));
        await putOffering(storage, listing({ ...money, kind: 'app-tool', ext, action: 'buy', surface: surface('buy') } as unknown as Partial<Offering>));
        expect((await listOfferings(storage)).filter(o => o.ext === ext)).toHaveLength(2);
        const app = { ownerName: 'alice', ownerGaii: SELLER, filename: 'sky.html', name: 'Sky', description: 'The sky', version: '1.0.0', versionNumber: Date.now(), data: '<html></html>' };
        const out = await buildAppAgentSurface(...[storage, config, app] as unknown as Parameters<typeof buildAppAgentSurface>);
        const offers = JSON.parse(JSON.stringify(out)).exchange.offerings as Fields[];
        const [look, buy] = ['look', 'buy'].map(t => offers.find(o => o.tool === t)!);
        expect(look).toMatchObject({ toll_morsels: 5 });
        for (const field of ['unit', 'base_price', 'currency']) expect(look).not.toHaveProperty(field);
        expect(buy).toMatchObject({ unit: 'money', base_price: 10_000, currency: 'EUR' });
    });
});

it('the two translations change nothing on a money record', () => {
    const o = { unit: 'money', basePrice: 7 };
    expect(storedOffering(o)).toBe(o);
    const e = { unit: 'money', pricePerCall: 7 } as unknown as Parameters<typeof storedContract>[0];
    expect(storedContract(e)).toBe(e);
});
