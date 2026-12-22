/**
 * @file test/unit/metered-parallel-calls.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Calls that run at the same time hold every limit of their contract, and none of them writes
 *   over what another wrote (security review portion 36: F-8158e52bc6, F-987ece5bd2, F-fba1bbb00d,
 *   F-f25a68e802, F-5e84c0855d, F-c7d30e7182). The metered decision checked the budget, a grant's
 *   ceiling, the rate window and the last calls of a block on the copy each call had read, and stored that
 *   whole copy afterwards. bob buys, sally sells; his agent and a hosted app call for him.
 * @structure limits under parallel calls · a running call beside a renewal, a revocation and a stopped
 *   opening · the agent's daily limit · the app's ceiling · the pacing of a failed call · another seller's
 *   contract · every row of the lists
 * @usage cd aimeat && pnpm exec vitest run test/unit/metered-parallel-calls.test.ts   (with DATABASE_URL set, on PostgreSQL as well)
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { authoriseMeteredCall, type MeteredCallArgs, type MeteredOutcome } from '../../src/services/metered/access.js';
import {
    createEntitlement, entitlementKey, issueGrant, listEntitlementsByConsumer, readContractForCall, readGrantForCall, revokeEntitlement,
    type MeteredEntitlement, type PricingSpec,
} from '../../src/services/metered/entitlements.js';
import { setPurchaseLimit, spentToday } from '../../src/commerce/agent-purchase-limit.js';
import { registerPaymentHandler, resetPaymentHandlers } from '../../src/commerce/payment-handlers.js';
import { testMoneyPaymentHandler } from '../../src/commerce/test-money-handler.js';
import { readLedger } from '../../src/commerce/test-money-ledger.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('metered-parallel-calls');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE = 'aimeat-local-001-dev';
/** New accounts for every test: the PostgreSQL half shares one database. */
let bob = '', sally = '', mallory = '', BUYER = '', SELLER = '', OTHER = '', AGENT = '', PARTY = '';
const config = {
    nodeId: NODE, baseUrl: 'https://node.test', burnRate: 0, marketplaceFeeMode: 'burn', pacingTollDefault: 0, extensionMaxDebitPerCall: 1000, commerceFeePercent: 0,
} as unknown as AimeatConfig;

/** Every storage call yields first, as a database call does, so calls interleave where the code awaits. */
function yielding(raw: Storage): Storage {
    return new Proxy(raw, {
        get(target, prop, receiver) {
            const v = Reflect.get(target, prop, receiver) as unknown;
            if (typeof v !== 'function' || prop === 'transaction') return typeof v === 'function' ? v.bind(target) : v;
            return async (...a: unknown[]) => { await new Promise(r => { setImmediate(r); }); return (v as (...x: unknown[]) => unknown).apply(target, a); };
        },
    });
}

let storage: Storage;
async function newPeople(raw: Storage): Promise<void> {
    const tag = randomUUID().slice(0, 8);
    [bob, sally, mallory] = [`bob${tag}`, `sally${tag}`, `mallory${tag}`];
    [BUYER, SELLER, OTHER] = [`${bob}@${NODE}`, `${sally}@${NODE}`, `${mallory}@${NODE}`];
    AGENT = `helper#${BUYER}`;
    PARTY = `party:${sally}/reader@${NODE}`;
    registerPaymentHandler(testMoneyPaymentHandler());
    const at = '2026-12-01T00:00:00Z';
    for (const name of [bob, sally, mallory]) {
        await raw.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
        await raw.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
        await raw.creditBalance(`${name}@${NODE}`, 1000);
    }
    storage = yielding(raw);
}
afterEach(() => { resetPaymentHandlers(); });

const contract = (over: Partial<Parameters<typeof createEntitlement>[1]> = {}): Promise<MeteredEntitlement> => createEntitlement(storage, {
    consumerGaii: BUYER, providerGhii: SELLER, ext: 'paidext', action: 'run', unit: 'money', currency: 'EUR', pricePerCall: 10,
    pricing: { model: 'per_call' }, capUnits: null, tollMorsels: 0, rakePercent: 0, contractRef: 'offering:off-1', createdBy: bob, ...over,
});
const stored = async (who = BUYER) => (await readContractForCall(storage, who, 'paidext', 'run'))!;
const call = (caller = BUYER, session?: MeteredCallArgs['session']): Promise<MeteredOutcome> => authoriseMeteredCall({
    config, storage, caller, session: session ?? null, product: { ext: 'paidext', action: 'run', label: 'paidext/run', providerOwner: sally },
});
const kinds = (outs: MeteredOutcome[]) => outs.reduce<Record<string, number>>((n, o) => ({ ...n, [o.kind]: (n[o.kind] ?? 0) + 1 }), {});
const booked = async () => (await readLedger(storage, config, { instrument: BUYER })).instruments.reduce((n, r) => n + r.charged - r.refunded, 0);
const together = (n: number, run: () => Promise<MeteredOutcome>) => Promise.all(Array.from({ length: n }, run));
const month = (over: Partial<Extract<PricingSpec, { model: 'subscription' }>> = {}): PricingSpec => ({
    model: 'subscription', periodSeconds: 2_592_000, periodPrice: 30, callsPerWindow: 100, windowSeconds: 3600,
    validUntil: '1970-01-01T00:00:00.000Z', windowStart: '1970-01-01T00:00:00.000Z', windowCount: 0, ...over,
});

describe.each(names)('on %s', (backend) => {
beforeEach(() => newPeople(storageOf(backend)));

describe('calls at the same moment', () => {
    it('a budget for three calls lets three of twelve through, and books exactly those', async () => {
        await contract({ capUnits: 30 });
        const outs = await together(12, () => call());
        expect(kinds(outs).settled).toBe(3);
        expect((await stored()).budget).toEqual({ capUnits: 30, spentUnits: 30, calls: 3 });
        expect(await booked()).toBe(30);
    });
    it('every call of an uncapped contract is on its meter', async () => {
        await contract();
        expect(kinds(await together(15, () => call()))).toEqual({ settled: 15 });
        expect((await stored()).budget).toMatchObject({ spentUnits: 150, calls: 15 });
        expect(await booked()).toBe(150);
    });
    it('a month is paid once, and its rate window holds', async () => {
        await contract({ pricing: month({ callsPerWindow: 5 }) });
        const outs = await together(12, () => call());
        expect(kinds(outs)).toEqual({ settled: 5, refused_rate: 7 });
        expect(await booked()).toBe(30);
    });
    it('a month whose payment cannot move lets nobody in', async () => {
        await contract({ pricing: month(), currency: 'XXX' });
        const outs = await together(6, () => call());
        expect(kinds(outs)).toEqual({ settlement_failed: 6 });
        expect((await stored()).budget).toMatchObject({ spentUnits: 0, calls: 0 });
    });
    it('an outside party reads no more than the block it paid for', async () => {
        await contract({ consumerGaii: PARTY, pricing: { model: 'bundle', blockSize: 3, blockPrice: 30, callsRemaining: 3 } });
        expect(kinds(await together(8, () => call(PARTY)))).toEqual({ settled: 3, prepaid_ended: 5 });
    });
    it('a grant carries no more than its ceiling', async () => {
        await issueGrant(storage, { consumerGaii: BUYER, providerGhii: SELLER, ext: 'paidext', action: 'run', unit: 'money', currency: 'EUR', listPricePerCall: 10, capCarriedUnits: 40, grantedBy: sally });
        const outs = await together(10, () => call());
        expect(kinds(outs)).toEqual({ settled: 4, refused_grant_cap: 6 });
        expect((await readGrantForCall(storage, BUYER, 'paidext', 'run'))!.grant!.carriedUnits).toBe(40);
    });
});

/** Hold the next debit of the test rail's charge until released: a call in the middle of its settlement. */
function heldCharge(): { reached: Promise<void>; release: () => void } {
    const handler = testMoneyPaymentHandler();
    let reach!: () => void, release!: () => void;
    const reached = new Promise<void>(r => { reach = r; });
    const go = new Promise<void>(r => { release = r; });
    let first = true;
    resetPaymentHandlers();
    registerPaymentHandler({ ...handler, async collect(ctx, a) { if (first) { first = false; reach(); await go; } return handler.collect(ctx, a); } });
    return { reached, release };
}

describe('a call in the middle of its payment', () => {
    it('does not write over reads the buyer paid for meanwhile', async () => {
        await contract({ capUnits: 1000 });
        const gate = heldCharge();
        const running = call();
        await gate.reached;
        await contract({ capUnits: 5000, contractRef: 'offering:renewed', carrySpend: await stored() });
        gate.release();
        expect((await running).kind).toBe('settled');
        const c = await stored();
        expect([c.contractRef, c.budget.capUnits, c.budget.spentUnits, c.budget.calls]).toEqual(['offering:renewed', 5000, 10, 1]);
    });
    it('does not bring back a contract that was revoked meanwhile', async () => {
        await contract();
        const gate = heldCharge();
        const running = call();
        await gate.reached;
        await revokeEntitlement(storage, BUYER, 'paidext', 'run');
        gate.release();
        const out = await running;
        expect((await stored()).state).toBe('revoked');
        if (out.kind === 'settled') await out.refund();
        expect((await stored()).state, 'nor does its refund').toBe('revoked');
        expect((await call()).kind).toBe('inactive');
    });
    it('a month whose payment stopped with its process is not open: the next call pays for it', async () => {
        await contract({ pricing: month() });
        const c = await stored();
        const long = new Date(Date.now() - 600_000).toISOString();
        await storage.setMemory({
            ...(await storage.getMemory('metered-entitlement', entitlementKey(BUYER, 'paidext', 'run')))!,
            value: {
                ...c, budget: { ...c.budget, spentUnits: 30, calls: 1 }, pricing: month({ validUntil: '2099-01-01T00:00:00.000Z' }),
                term: { id: 't1', calls: 1, opening: { at: long, charge: 30, before: month() } },
            },
        });
        const out = await call();
        expect(out).toMatchObject({ kind: 'settled', charged: 30 });
        expect((await stored()).budget.spentUnits).toBe(30);
    });
});

describe('two paid renewals of one party at the same moment', () => {
    it('add both, beside a read that runs meanwhile (F-8982a083ee)', async () => {
        const block = (calls: number): PricingSpec => ({ model: 'bundle', blockSize: 10, blockPrice: 100, callsRemaining: calls });
        await contract({ consumerGaii: PARTY, pricing: block(5) });
        const held = await stored(PARTY);
        // As services/exchange/party-buy.ts writes it: topped up from what the contract holds when it is written.
        const renew = () => contract({ consumerGaii: PARTY, pricing: live => block((live?.model === 'bundle' ? live.callsRemaining : 0) + 10), carrySpend: held });
        const [, , read] = await Promise.all([renew(), renew(), call(PARTY)]);
        expect(read.kind).toBe('settled');
        expect((await stored(PARTY)).pricing).toMatchObject({ callsRemaining: 24 });
    });
});

describe('an agent\'s money through a contract', () => {
    const asAgent = { roles: ['agent'], scopes: ['exchange:invoke'] };
    it('without a daily limit it uses the contract its owner accepted in person, as before', async () => {
        await contract({ capUnits: 10 });
        const outs = [await call(AGENT, asAgent), await call(AGENT, asAgent)];
        expect(outs.map(o => o.kind), 'within the cap the owner set').toEqual(['settled', 'inactive']);
        const first = outs[0];
        if (first?.kind === 'settled') await first.refund();
        expect(await spentToday(storage, BUYER)).toEqual({});
    });
    it('without a daily limit it spends none through a contract it accepted itself, and nothing is counted', async () => {
        await contract({ consumerGaii: AGENT });
        const before = await stored();
        const out = await call(AGENT, asAgent);
        expect(out).toMatchObject({ kind: 'refused_product', refusal: { statusCode: 403, code: 'PURCHASE_LIMIT_NOT_SET' } });
        expect((await stored()).budget).toEqual(before.budget);
        expect(await booked()).toBe(0);
    });
    it('spends within the limit, also at the same moment, and a failed call gives its amount back', async () => {
        await contract();
        await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', 25);
        const outs = await together(6, () => call(AGENT, asAgent));
        expect(outs.filter(o => o.kind === 'settled')).toHaveLength(2);
        expect(outs.filter(o => o.kind === 'refused_product' && o.refusal.code === 'PURCHASE_LIMIT_REACHED')).toHaveLength(4);
        expect((await spentToday(storage, BUYER))[AGENT]).toEqual({ EUR: 20 });
        const one = outs.find(o => o.kind === 'settled');
        if (one?.kind === 'settled') await one.refund();
        expect((await spentToday(storage, BUYER))[AGENT]).toEqual({ EUR: 10 });
        expect((await stored()).budget).toMatchObject({ spentUnits: 10, calls: 1 });
        expect((await call(AGENT, asAgent)).kind).toBe('settled');
    });
    it('work the provider delivers settles against the limit of the agent that ordered it', async () => {
        await contract({ consumerGaii: AGENT });
        expect(await call(AGENT)).toMatchObject({ kind: 'refused_product' });
    });
    it('the owner\'s own calls, calls inside a paid month and a morsel contract ask no limit', async () => {
        await contract({ pricing: month() });
        expect((await call()).kind, 'the owner pays for the month').toBe('settled');
        expect(await call(AGENT, asAgent), 'the agent calls inside it').toMatchObject({ kind: 'settled', charged: 0 });
        await contract({ unit: 'morsels', currency: null, pricePerCall: 5 });
        expect(await call(AGENT, asAgent)).toMatchObject({ kind: 'settled', charged: 5 });
    });
});

describe('a hosted app\'s ceiling', () => {
    const asApp = { roles: ['app'], scopes: ['contract:spend'], appGrantId: '' };
    const spent = async () => (await storage.getAppGrant(asApp.appGrantId))!.spentMorsels;
    beforeEach(() => { asApp.appGrantId = randomUUID(); });
    const grant = (cap: number | null) => storage.createAppGrant({
        grantId: asApp.appGrantId, app: `${bob}/shop.html`, appName: 'Shop', appOrigin: 'https://shop.test', owner: bob, gaii: BUYER, scopes: ['contract:spend'],
        spendCapMorsels: cap, spentMorsels: 0, refreshTokenHash: null, revoked: false, createdAt: '2026-12-01T00:00:00Z', lastUsedAt: null,
    } as never);
    it('counts the pacing and the price, and holds for calls at the same moment', async () => {
        await grant(20);
        await contract({ unit: 'morsels', currency: null, pricePerCall: 2, tollMorsels: 5 });
        const outs = await together(8, () => call(`eco:shop#${BUYER}`, asApp));
        expect(kinds(outs)).toEqual({ settled: 2, app_cap_reached: 6 });
        expect(await spent()).toBe(14);
        expect(Number((await storage.getGHII(BUYER))!.morselBalance)).toBe(986);
        const one = outs.find(o => o.kind === 'settled');
        if (one?.kind === 'settled') await one.refund();
        expect(await spent(), 'a failed call gives it back').toBe(7);
    });
    it('without a ceiling the spend is counted, and a call the provider carries counts nothing', async () => {
        await grant(null);
        await contract({ unit: 'morsels', currency: null, pricePerCall: 2, tollMorsels: 5 });
        expect(kinds(await together(3, () => call(`eco:shop#${BUYER}`, asApp)))).toEqual({ settled: 3 });
        expect(await spent()).toBe(21);
        await issueGrant(storage, { consumerGaii: BUYER, providerGhii: SELLER, ext: 'paidext', action: 'run', unit: 'morsels', listPricePerCall: 2, tollMorsels: 5, grantedBy: sally });
        expect((await call(`eco:shop#${BUYER}`, asApp)).kind).toBe('settled');
        expect(await spent()).toBe(21);
    });
});

describe('what a failed call took', () => {
    it('comes back whole: the pacing beside the price too', async () => {
        await contract({ unit: 'morsels', currency: null, pricePerCall: 2, tollMorsels: 5 });
        const out = await call();
        expect(Number((await storage.getGHII(BUYER))!.morselBalance)).toBe(993);
        if (out.kind === 'settled') await out.refund();
        expect(await Promise.all([BUYER, SELLER].map(async g => Number((await storage.getGHII(g))!.morselBalance)))).toEqual([1000, 1000]);
    });
});

describe('a contract with another seller than the one whose product is called', () => {
    it('is no right, and a grant of another seller gives way to the contract the caller bought', async () => {
        await contract({ providerGhii: OTHER, pricePerCall: 1 });
        expect((await call()).kind).toBe('no_right');
        expect(await booked()).toBe(0);
        await contract();
        await issueGrant(storage, { consumerGaii: BUYER, providerGhii: OTHER, ext: 'paidext', action: 'run', unit: 'money', listPricePerCall: 1, capCarriedUnits: 0, grantedBy: mallory });
        expect(await call()).toMatchObject({ kind: 'settled', charged: 10 });
    });
    it('a contract the seller\'s own agent listed is the seller\'s', async () => {
        await contract({ providerGhii: `clerk#${SELLER}` });
        expect((await call()).kind).toBe('settled');
    });
});

describe('the lists of contracts', () => {
    // On SQLite only: the pages are read by one helper for both, and 5200 rows take a minute to write on PostgreSQL.
    it.runIf(backend === 'sqlite')('hold every contract of an account on a node with more than 5000', async () => {
        const at = new Date().toISOString();
        const raw = storageOf(backend);
        const base = await contract();
        const keys = Array.from({ length: 5200 }, (_, i) => `entitlement.${bob}.${String(i).padStart(8, '0')}`);
        try {
            await raw.transaction(async () => {
                for (const [i, key] of keys.entries()) {
                    await raw.setMemory({
                        key, ownerGaii: 'metered-entitlement', value: { ...base, entitlementId: `e${i}`, action: `a${i}` },
                        visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
                    });
                }
            });
            expect(await listEntitlementsByConsumer(raw, BUYER)).toHaveLength(5201);
        } finally {
            await raw.transaction(async () => { for (const key of keys) await raw.deleteMemory('metered-entitlement', key); });
        }
    }, 180_000);
});
});
