/**
 * @file test/unit/exchange-party-buy-stopped.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An outside buyer's purchase (services/exchange/party-buy.ts) that something interrupts: the
 *   process stops during the completion, many other openings follow, the listing changes, or the party cannot be
 *   made. In process on an in-memory SQLite store with a counting payment rail registered as `test.money`. A
 *   stopped process is a completion that never goes on past one step while its claim gets old; what its open
 *   transaction had written is gone, as the database does when the process ends.
 *
 *   Properties: a payment is delivered once, whatever step the process stopped at, and is never collected twice;
 *   a completion that still runs is not taken over; an expired opening with a card page stays in the record; a
 *   name in use and a full provider are refused before anybody pays; the contract holds the price that was paid;
 *   a renewal on another plan says what it ends, before the payment and after it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/exchange-party-buy-stopped.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, F-690bee88d5, F-5945c2e8a0, F-c8c22f27bb,
 *     coherence C4 and remark 13).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

/** The step the first completion stops at: it never answers. Null: nothing stops. */
let stopAfter: 'collect' | 'party' | 'contract' | 'share' | null = null;
let arrived: () => void = () => {};
/** The process stopped inside the delivery's transaction: the database takes that back, and nothing after it runs. */
let gone = false;
const waitsForEver = async (): Promise<void> => { arrived(); await new Promise<never>(() => {}); };
const stops = async (step: NonNullable<typeof stopAfter>): Promise<void> => {
    if (stopAfter !== step) return;
    stopAfter = null;
    if (step === 'collect') return waitsForEver();
    gone = true;
    throw new Error('the process stopped');
};
vi.mock('../../src/services/parties/store.js', async (orig) => {
    const real = await orig<typeof import('../../src/services/parties/store.js')>();
    return { ...real, insertParty: async (...a: Parameters<typeof real.insertParty>) => { const r = await real.insertParty(...a); await stops('party'); return r; } };
});
vi.mock('../../src/services/metered/entitlements.js', async (orig) => {
    const real = await orig<typeof import('../../src/services/metered/entitlements.js')>();
    return { ...real, createEntitlement: async (...a: Parameters<typeof real.createEntitlement>) => { const r = await real.createEntitlement(...a); await stops('contract'); return r; } };
});
vi.mock('../../src/services/consent/write.js', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    // The package does not exist in this store, so the share is written in the shape the party share check gives it.
    grantConsent: async (deps: { storage: Storage }, caller: { ownerGaii: string }, asked: { recipient: string; dataPattern: string; purpose: string }) => {
        const { parsePartyRef } = await import('../../src/services/parties/contract.js');
        const { findParty } = await import('../../src/services/parties/store.js');
        const party = await findParty(deps.storage, caller.ownerGaii, parsePartyRef(asked.recipient)!.name);
        const value = await deps.storage.createConsent({
            id: randomUUID(), ownerGaii: caller.ownerGaii, dataPattern: asked.dataPattern, recipient: asked.recipient, purpose: asked.purpose,
            scope: 'local', expires: null, status: 'active', grantedAt: new Date().toISOString(), revokedAt: null,
            metadata: { partyUid: party!.uid, allowUrlKey: false, termsRequired: false },
        } as never);
        await stops('share');
        return failShare ? { ok: false, status: 409, code: 'NO_SHARE', message: 'The share could not be written' } : { ok: true, value };
    },
}));
let failShare = false;

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import type { PaymentHandler, RefundOutcome } from '../../src/commerce/types.js';
import { UNDELIVERED_PREFIX } from '../../src/commerce/undelivered-payment.js';
import { PER_MONTH_SECONDS } from '../../src/services/exchange/datapackage.js';
import { periodEndWords } from '../../src/services/exchange/accept.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { findParty, readParties } from '../../src/services/parties/store.js';
import { MAX_PARTIES, PARTIES_KEY, partyRefOf } from '../../src/services/parties/contract.js';
import { partyKeyMatches } from '../../src/services/parties/keys.js';
import type { PartyContext } from '../../src/services/parties/verify.js';
import { openPartyPurchase, completePartyPurchase, readPartyPurchase, PURCHASE_TTL_MS } from '../../src/services/exchange/party-buy.js';

const NODE = 'unit-partystop-001';
const GHII = `alice@${NODE}`;
const EXT = 'datapkg:alice/feed';
const MONTH = new Date().toISOString().slice(0, 7);
let storage: Storage;
let config: AimeatConfig;
let collects = 0;
let refundAnswer: RefundOutcome = { outcome: 'refunded' };
registerPaymentHandler({
    id: 'test.money', title: 'counting rail', currencies: ['EUR', 'USD'],
    async collect(_ctx: unknown, { reference }: { reference: string }) { collects++; const trackingCode = `pay_${reference}_${collects}`; await stops('collect'); return { trackingCode }; },
    async payout() { /* not reached */ },
    async refund() { if (gone) await waitsForEver(); return refundAnswer; },
} as unknown as PaymentHandler);

type Model = 'per_read' | 'per_month';
const listing = (model: Model, price: number, over: { perMinute?: number; currency?: string } = {}): Offering => ({
    offeringId: 'off-feed', providerGhii: GHII, providerOwner: 'alice', kind: 'datapackage', ext: EXT, action: 'read',
    surface: { kind: 'datapackage', ownerName: 'alice', packageName: 'feed', ifaceVersion: 1, model },
    title: 'Feed', description: 'A feed', unit: 'money', basePrice: price, currency: over.currency ?? 'EUR', state: 'listed',
    plans: model === 'per_month' ? [{ id: 'per_month', model: 'subscription', periodSeconds: PER_MONTH_SECONDS, periodPrice: price, callsPerWindow: over.perMinute ?? 60, windowSeconds: 60 }] : [],
} as unknown as Offering);

const open = (body: Record<string, unknown> = {}, renewal: PartyContext | null = null) => openPartyPurchase({ storage, config }, 'off-feed',
    { handler: 'test.money', ...(renewal ? {} : { party: { display_name: 'Bob', kind: 'program', name: 'bob' } }), ...body }, renewal);
async function opened(body: Record<string, unknown> = {}, renewal: PartyContext | null = null): Promise<string> {
    const r = await open(body, renewal);
    if (!r.ok) throw new Error(`open: ${r.status} ${r.code} ${r.message}`);
    return String(r.purchase.id);
}
const complete = (id: string) => completePartyPurchase({ storage, config }, id, { handler: 'test.money', instrument: 'card' });
const contract = (name = 'bob') => readContractForCall(storage, partyRefOf('alice', name, NODE), EXT, 'read');
const shares = async () => (await storage.listConsents(GHII, {})).filter(c => c.status === 'active');
async function renewalOf(name: string): Promise<PartyContext> {
    const party = (await findParty(storage, GHII, name))!;
    return { owner: 'alice', ownerGhii: GHII, party, partyRef: partyRefOf('alice', name, NODE), keyId: 'k', form: 'basic' };
}

type Stored = Record<string, unknown> & { id: string };
/** Change the stored purchases of the month, as time or an earlier process would have. */
async function rewrite(change: (p: Stored[]) => Stored[]): Promise<void> {
    const rec = (await storage.getMemory(GHII, `party-purchases.${MONTH}`))!;
    await storage.setMemory({ ...rec, value: { purchases: change((rec.value as { purchases: Stored[] }).purchases) }, version: rec.version + 1 });
}
/** Start a completion that stops at `step`, and let its claim get eleven minutes old. */
async function stoppedAt(step: NonNullable<typeof stopAfter>, id: string): Promise<void> {
    const there = new Promise<void>(r => { arrived = r; });
    stopAfter = step;
    void complete(id);
    await there;
    gone = false;
    const old = new Date(Date.now() - 11 * 60_000).toISOString();
    await rewrite(all => all.map(p => (p.id === id ? { ...p, ...(p.completing ? { completing: { ...(p.completing as object), at: old } } : {}) } : p)));
}

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    collects = 0; stopAfter = null; gone = false; failShare = false; refundAnswer = { outcome: 'refunded' };
    await putOffering(storage, listing('per_read', 100_000));
});

describe('a process that stops during a completion', () => {
    for (const step of ['party', 'contract', 'share'] as const) {
        it(`after the ${step}: the buyer's next request delivers once, for the payment already taken`, async () => {
            const id = await opened({ reads: 5 });
            await stoppedAt(step, id);
            const r = await complete(id);
            expect(r.ok, JSON.stringify(r)).toBe(true);
            expect(collects, 'the payment is collected once').toBe(1);
            expect((await contract())?.pricing).toMatchObject({ model: 'bundle', callsRemaining: 5 });
            const { parties } = await readParties(storage, GHII);
            expect(parties.map(p => p.name)).toEqual(['bob']);
            const key = r.ok ? String((r.data.connection as { key?: string }).key ?? '') : '';
            expect(parties[0]!.keys).toHaveLength(1);
            expect(partyKeyMatches(key, parties[0]!.keys[0]!.hash), 'the key in the answer opens').toBe(true);
            expect(await shares(), 'one share').toHaveLength(1);
            expect((await readPartyPurchase(storage, NODE, id))?.status).toBe('completed');
        });
    }

    it('a renewal that stopped after its top-up is added once', async () => {
        expect((await complete(await opened({ reads: 5 }))).ok).toBe(true);
        const id = await opened({ reads: 7 }, await renewalOf('bob'));
        await stoppedAt('contract', id);
        expect((await complete(id)).ok).toBe(true);
        expect((await contract())?.pricing).toMatchObject({ callsRemaining: 12 });
        expect(collects).toBe(2);
    });

    it('designed use: a completion that still runs is not taken over', async () => {
        const id = await opened({ reads: 5 });
        const there = new Promise<void>(r => { arrived = r; });
        stopAfter = 'contract';
        void complete(id);
        await there;
        const r = await complete(id);
        expect(!r.ok && r.code).toBe('PURCHASE_BUSY');
        expect(collects).toBe(1);
    });

    it('a delivery that failed and whose payment stayed with the seller is delivered later for that payment, and the record closes', async () => {
        const id = await opened({ reads: 5 });
        failShare = true; refundAnswer = { outcome: 'failed', detail: 'no answer' };
        expect((await complete(id)).ok).toBe(false);
        const key = `${UNDELIVERED_PREFIX}${id}`;
        expect((await storage.getMemory(GHII, key))?.value).toMatchObject({ status: 'open', amount: 500_000 });
        failShare = false;
        expect((await complete(id)).ok).toBe(true);
        expect(collects, 'the buyer is charged once').toBe(1);
        expect((await contract())?.pricing).toMatchObject({ callsRemaining: 5 });
        expect((await storage.getMemory(GHII, key))?.value).toMatchObject({ status: 'delivered' });
    });
});

describe('an expired opening whose card page may have been paid', () => {
    const at = Date.now() - 2 * PURCHASE_TTL_MS;
    const seeded = (i: number, cardPages?: string[]): Stored => ({
        id: `pp_seed_${i}`, offeringId: 'off-feed', providerGhii: GHII, providerOwner: 'alice', packageName: 'feed',
        party: { name: `p${i}`, displayName: 'P', kind: 'program' }, model: 'per_read', quantity: 1, amount: 100_000, currency: 'EUR',
        handler: cardPages ? 'com.stripe.checkout' : 'test.money', status: 'open', createdAt: new Date(at + i).toISOString(), expiresAt: new Date(at + i + PURCHASE_TTL_MS).toISOString(),
        ...(cardPages ? { cardPages } : {}),
    });
    it('stays in the record when six hundred other openings follow it', async () => {
        await opened({ reads: 1 });
        await rewrite(all => [seeded(0, ['cs_paid']), ...Array.from({ length: 600 }, (_, i) => seeded(i + 1)), ...all]);
        await opened({ reads: 1, party: { display_name: 'Carol', kind: 'program' } });
        const kept = ((await storage.getMemory(GHII, `party-purchases.${MONTH}`))!.value as { purchases: Stored[] }).purchases;
        expect(kept.some(p => p.id === 'pp_seed_0'), 'the opening with a card page').toBe(true);
        expect(kept.length, 'the others are still cut to the newest five hundred').toBe(503);
    });
});

describe('a new party that cannot be made', () => {
    it('is refused before anybody pays when its name is in use', async () => {
        expect((await complete(await opened({ reads: 5 }))).ok).toBe(true);
        const again = await open({ reads: 5 });
        expect(!again.ok && [again.status, again.code]).toEqual([409, 'PARTY_EXISTS']);
        const kept = ((await storage.getMemory(GHII, `party-purchases.${MONTH}`))!.value as { purchases: Stored[] }).purchases;
        expect(kept, 'nothing is kept for the refused opening').toHaveLength(1);
    });

    it('is refused when the provider has no room, and a renewal still opens and completes', async () => {
        expect((await complete(await opened({ reads: 5 }))).ok).toBe(true);
        const rec = (await storage.getMemory(GHII, PARTIES_KEY))!;
        const { parties } = await readParties(storage, GHII);
        const more = Array.from({ length: MAX_PARTIES - 1 }, (_, i) => ({ ...parties[0]!, uid: `u${i}`, name: `more-${i}` }));
        await storage.setMemory({ ...rec, value: { parties: [...parties, ...more] }, version: rec.version + 1 });
        const fresh = await open({ reads: 1, party: { display_name: 'Carol', kind: 'program' } });
        expect(!fresh.ok && [fresh.status, fresh.code]).toEqual([409, 'QUOTA_EXCEEDED']);
        expect((await complete(await opened({ reads: 2 }, await renewalOf('bob')))).ok).toBe(true);
        expect((await contract())?.pricing).toMatchObject({ callsRemaining: 7 });
    });
});

describe('what the contract holds', () => {
    it('is the price and the read limit the buyer paid for, when the listing changed before the completion', async () => {
        await putOffering(storage, listing('per_month', 5_000_000, { perMinute: 60 }));
        const id = await opened({ months: 2 });
        await putOffering(storage, listing('per_month', 9_000_000, { perMinute: 1 }));
        expect((await complete(id)).ok).toBe(true);
        const ent = await contract();
        expect(ent?.pricePerCall).toBe(5_000_000);
        expect(ent?.pricing).toMatchObject({ model: 'subscription', periodPrice: 5_000_000, callsPerWindow: 60 });
    });

    it('a renewal on another plan says what it ends before the payment and in the delivery', async () => {
        await putOffering(storage, listing('per_month', 5_000_000));
        expect((await complete(await opened({ months: 1 }))).ok).toBe(true);
        const until = ((await contract())!.pricing as { validUntil: string }).validUntil;
        await putOffering(storage, listing('per_read', 1000));
        const o = await open({ reads: 10 }, await renewalOf('bob'));
        expect(o.ok && o.purchase.gives_up).toEqual({ model: 'subscription', valid_until: until });
        // The sentences give the end as a person reads it; the exact time is in the data.
        expect(o.ok && String(o.pay.note)).toContain(periodEndWords(until));
        const r = await complete(o.ok ? String(o.purchase.id) : '');
        expect(r.ok && (r.data.contract as Record<string, unknown>).replaced_plan).toEqual({ model: 'subscription', valid_until: until });
        expect(r.ok && String(r.data.say)).toContain(periodEndWords(until));
    });

    it('so does one in another currency; a renewal on the same plan ends nothing', async () => {
        expect((await complete(await opened({ reads: 5 }))).ok).toBe(true);
        const same = await open({ reads: 5 }, await renewalOf('bob'));
        expect(same.ok && same.purchase.gives_up).toBeUndefined();
        await putOffering(storage, listing('per_read', 100_000, { currency: 'USD' }));
        const other = await open({ reads: 3 }, await renewalOf('bob'));
        expect(other.ok && other.purchase.gives_up).toEqual({ model: 'bundle', calls_remaining: 5 });
        const r = await complete(other.ok ? String(other.purchase.id) : '');
        expect(r.ok && (r.data.contract as Record<string, unknown>).replaced_plan).toEqual({ model: 'bundle', calls_remaining: 5 });
        expect((await contract())?.pricing).toMatchObject({ callsRemaining: 3 });
    });
});
