/**
 * @file test/unit/prover-fp4-party-undo.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a failed or refunded purchase of an outside party leaves when another purchase came beside it:
 *   no share that reads without its contract, no share of a contract that ended, and the other purchase whole,
 *   also when it bought another plan, or belongs to a new party of the same name. Real shares and a counting
 *   payment rail, on SQLite and, with DATABASE_URL, on PostgreSQL.
 * @usage
 *   cd aimeat && pnpm exec vitest run test/unit/prover-fp4-party-undo.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fp4-party-undo.test.ts
 * @version-history
 *   2026-12-25 — The seller has an account, as on a node. No assertion changed.
 *   2026-12-23 — Initial.
 */
import { AsyncResource } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import type { PaymentHandler } from '../../src/commerce/types.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { findParty } from '../../src/services/parties/store.js';
import { deleteParty } from '../../src/services/party-service/service.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import type { PartyContext } from '../../src/services/parties/verify.js';
import { completePartyPurchase, openPartyPurchase, readPartyPurchase } from '../../src/services/exchange/party-buy.js';
import { endPartyPurchasesByCharge } from '../../src/services/exchange/party-refund.js';
import { PER_MONTH_SECONDS } from '../../src/services/exchange/datapackage.js';
import { isLiveShare, partySharesOf, shareMetaOf } from '../../src/services/parties/shares.js';
import { partyReadVerdict } from '../../src/services/parties/read-gate.js';
import { standingAccount } from '../helpers/standing-account.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-fp4-party-undo');
const PG_URL = process.env.DATABASE_URL ?? '';
const paid: string[] = [];
const returned: string[] = [];
registerPaymentHandler({
    id: 'test.money', title: 'counting rail', currencies: ['EUR'],
    async collect(_ctx: unknown, a: { reference: string }) { paid.push(a.reference); return { trackingCode: `pay_${a.reference}` }; },
    async payout() { /* not reached */ },
    async refund(_ctx: unknown, a: { trackingCode: string }) { returned.push(a.trackingCode); return { outcome: 'refunded' }; },
} as unknown as PaymentHandler);

const backends = new Map<string, [Storage, Storage]>();
beforeAll(async () => {
    const one = new SqliteStorage(':memory:') as unknown as Storage;
    backends.set('sqlite', [one, one]);
    if (PG_URL) backends.set('postgres-kysely', [await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }), await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL })]);
}, 60_000);
afterAll(async () => { for (const s of new Set([...backends.values()].flat())) await (s as unknown as { close?: () => unknown }).close?.(); });

type Act = () => Promise<void>;
/** What runs beside: another request, outside the open transaction. It may have to wait for that one to end. */
const request = new AsyncResource('another request');
let beside: Array<Promise<void>> = [];
async function startBeside(act: Act): Promise<void> {
    const run = request.runInAsyncScope(act);
    beside.push(run);
    // It gets as far as it can. A failure of it is seen by settled().
    await Promise.race([run.catch(() => undefined), new Promise<void>(r => { setTimeout(r, 200); })]);
}
const settled = async (): Promise<void> => { const all = beside; beside = []; await Promise.all(all); };
/** The storage of one process, with `before` and `after` started once around its first contract write; a share's change fails once when asked. */
function crossed(real: Storage, act: { before?: Act; after?: Act; shareFails?: boolean }): Storage {
    let done = false;
    let fails = !!act.shareFails;
    return new Proxy(real as unknown as Record<string, unknown>, {
        get(target, name: string) {
            const fn = target[name];
            if (typeof fn !== 'function') return fn;
            return (...args: unknown[]) => {
                const run = () => (fn as (...a: unknown[]) => unknown).apply(target, args);
                if (name === 'updateConsent' && fails) { fails = false; return Promise.reject(new Error('the database did not answer')); }
                const contract = (name === 'setMemoryIfVersion' || name === 'createMemoryIfAbsent') && !!(args[0] as MemoryRecord).tags?.includes('metered-entitlement');
                if (done || !contract) return run();
                done = true;
                return (async () => {
                    if (act.before) await startBeside(act.before);
                    const out = await run();
                    if (act.after) await startBeside(act.after);
                    return out;
                })();
            };
        },
    }) as unknown as Storage;
}

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])])('on %s', (backend) => {
    let a: Storage, b: Storage, config: AimeatConfig, node: string, name: string, ghii: string, bob: PartyContext;
    const ctx = () => ({ deps: { storage: a, config }, caller: callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, node, a) });
    const opened = async (offer: string, body: Record<string, unknown>, renewal: PartyContext | null): Promise<string> => {
        const r = await openPartyPurchase({ storage: a, config }, `off-${offer}-${name}`,
            { handler: 'test.money', ...body, ...(renewal ? {} : { party: { display_name: 'Bob', kind: 'program', name: 'bob' } }) }, renewal);
        if (!r.ok) throw new Error(`open: ${r.status} ${r.code} ${r.message}`);
        return String(r.purchase.id);
    };
    const complete = (id: string, on: Storage = a) => completePartyPurchase({ storage: on, config }, id, { handler: 'test.money', instrument: 'card' });
    const delivered = async (id: string, on: Storage = b) => { const r = await complete(id, on); expect(r.ok, JSON.stringify(r)).toBe(true); };
    const failed = async (id: string, on: Storage) => { expect((await complete(id, on)).ok).toBe(false); expect(returned).toContain(`pay_${id}`); };
    const refund = (id: string, on: Storage = a) => endPartyPurchasesByCharge(on, config, ghii, [`pay_${id}`]);
    const context = async (): Promise<PartyContext> => ({ owner: name, ownerGhii: ghii, party: (await findParty(a, ghii, 'bob'))!, partyRef: partyRefOf(name, 'bob', node), keyId: 'k', form: 'basic' });
    const contract = () => readContractForCall(a, partyRefOf(name, 'bob', node), `datapkg:${name}/news`, 'read');
    const liveShares = async () => (await partySharesOf(a, ghii, (await findParty(a, ghii, 'bob'))!, node)).filter(c => isLiveShare(c) && c.dataPattern === 'datapkg:news');
    const holds = async () => {
        await settled();
        const c = await contract();
        return { state: c?.state, reads: c?.pricing?.model === 'bundle' ? c.pricing.callsRemaining : null, shares: (await liveShares()).length };
    };

    beforeEach(async () => {
        [a, b] = backends.get(backend)!;
        node = `unit-${randomUUID().slice(0, 8)}`;
        name = `alice${randomUUID().slice(0, 8)}`;
        ghii = `${name}@${node}`;
        config = { ...loadConfig().config, nodeId: node, baseUrl: 'https://node.test' };
        await standingAccount(a, name);
        for (const pkg of ['feed', 'news']) {
            const p = await publishPackage({ storage: a, config }, ghii, {
                name: pkg, changes: 'First.', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
            } as Parameters<typeof publishPackage>[2], { gaii: ghii, kind: 'manual' });
            expect(p.ok, JSON.stringify(p)).toBe(true);
            for (const model of pkg === 'news' ? ['per_read', 'per_month'] as const : ['per_read'] as const) {
                await putOffering(a, {
                    offeringId: `off-${model === 'per_month' ? 'newsmonth' : pkg}-${name}`, providerGhii: ghii, providerOwner: name, kind: 'datapackage', ext: `datapkg:${name}/${pkg}`, action: 'read',
                    surface: { kind: 'datapackage', ownerName: name, packageName: pkg, ifaceVersion: 1, model },
                    title: pkg, description: 'A table', unit: 'money', basePrice: 100_000, currency: 'EUR', state: 'listed',
                    plans: model === 'per_month' ? [{ id: 'per_month', model: 'subscription', periodSeconds: PER_MONTH_SECONDS, periodPrice: 5_000_000, callsPerWindow: 60, windowSeconds: 60 }] : [],
                } as unknown as Offering);
            }
        }
        const first = await complete(await opened('feed', { reads: 5 }, null));
        expect(first.ok, JSON.stringify(first)).toBe(true);
        bob = await context();
        paid.length = 0; returned.length = 0;
    });

    describe('the share of a purchase that failed beside a delivered one', () => {
        /** Does a read go through with no contract asked? This store keeps no package interface, so a read that asks the contract stops there. */
        const readsThrough = async () => {
            await settled();
            const v = await partyReadVerdict({ storage: a, config }, bob, { name: 'news', what: 'rows/items' });
            return v.ok ? (v.contract ? 'metered' : 'free') : v.code === 'NO_VERSION_IN_CONTRACT' ? 'metered' : v.code;
        };
        it('control: one that fails alone at the write of its share leaves no share', async () => {
            await failed(await opened('news', { reads: 100 }, bob), crossed(a, { shareFails: true }));
            expect(await holds()).toEqual({ state: undefined, reads: null, shares: 0 });
            expect(['SHARE_ENDED', 'NOT_SHARED']).toContain(await readsThrough());
        });
        it('control: two delivered ones read through a share of the contract', async () => {
            await delivered(await opened('news', { reads: 100 }, bob), crossed(a, { after: async () => delivered(await opened('news', { reads: 40 }, bob)) }));
            expect(await readsThrough()).toBe('metered');
        });
        it('one that fails at the write of its share leaves no share that reads without the contract', async () => {
            const two = await opened('news', { reads: 40 }, bob);
            await failed(await opened('news', { reads: 100 }, bob), crossed(a, { after: () => delivered(two), shareFails: true }));
            expect((await holds()).reads).toBe(40);
            expect({ unmarked: (await liveShares()).filter(c => !shareMetaOf(c).contract).length, read: await readsThrough() }).toEqual({ unmarked: 0, read: 'metered' });
        });
    });

    describe('nothing is left of the contract', () => {
        it('control: the only purchase is refunded, and its share ends with the contract', async () => {
            const one = await opened('news', { reads: 100 }, bob);
            await delivered(one);
            expect(await refund(one)).toBe(1);
            expect(await holds()).toMatchObject({ state: 'revoked', shares: 0 });
        });
        it('the delivered purchase is refunded while the second one runs, and the second one fails: the share ends with the contract', async () => {
            const [one, two] = [await opened('news', { reads: 100 }, bob), await opened('news', { reads: 40 }, bob)];
            await delivered(one);
            // The second one fails at its last writes: the share it uses is the delivered one's.
            await failed(two, crossed(a, { after: async () => { expect(await refund(one, b)).toBe(1); }, shareFails: true }));
            expect(await holds()).toMatchObject({ state: 'revoked', shares: 0 });
        });
    });

    describe('another plan, bought at the same moment', () => {
        it('control: a month that fails after the reads were delivered gives the reads back', async () => {
            await delivered(await opened('news', { reads: 100 }, bob));
            await failed(await opened('newsmonth', { months: 1 }, bob), crossed(a, { shareFails: true }));
            expect(await holds()).toMatchObject({ state: 'active', reads: 100 });
        });
        it('a month that fails, whose contract is written while the first reads are delivered, leaves the reads', async () => {
            const reads = await opened('news', { reads: 100 }, bob);
            const month = await opened('newsmonth', { months: 1 }, bob);
            await failed(month, crossed(a, { before: () => delivered(reads), shareFails: true }));
            await settled();
            expect((await readPartyPurchase(a, node, reads))?.status).toBe('completed');
            expect(await holds()).toMatchObject({ state: 'active', reads: 100 });
        });
    });

    describe('the party is deleted during a purchase, and a new party takes its name', () => {
        const replaced = async (reads: number) => {
            expect((await deleteParty(ctx(), 'bob')).ok).toBe(true);
            await delivered(await opened('news', { reads }, null));
        };
        it('control: deleted before the purchase, the new party has the reads it paid for', async () => {
            await replaced(140);
            expect(await holds()).toEqual({ state: 'active', reads: 140, shares: 1 });
        });
        it('the purchase of the deleted party fails after the new one was delivered: the new party keeps all its reads', async () => {
            await failed(await opened('news', { reads: 100 }, bob), crossed(a, { after: () => replaced(140), shareFails: true }));
            expect(await holds()).toEqual({ state: 'active', reads: 140, shares: 1 });
        });
        it('deleted while its purchase is delivered: the contract and the share of that purchase end with the party', async () => {
            const one = await opened('news', { reads: 100 }, bob);
            await delivered(one, crossed(a, { after: async () => { expect((await deleteParty(ctx(), 'bob')).ok).toBe(true); } }));
            await settled();
            expect((await contract())?.state).toBe('revoked');
            expect((await a.listConsents(ghii, { status: 'active' })).filter(c => c.recipient === bob.partyRef)).toHaveLength(0);
        });
        it('deleted before its purchase is delivered: the purchase is refunded and makes nothing', async () => {
            const one = await opened('news', { reads: 100 }, bob);
            expect((await deleteParty(ctx(), 'bob')).ok).toBe(true);
            await failed(one, a);
            expect(await contract()).toBeNull();
        });
    });

    describe('a refund beside a purchase', () => {
        it.each(['before', 'after'])('control: the second purchase is delivered %s the refund of the first one, and keeps its reads and a share', async (when) => {
            const one = await opened('news', { reads: 100 }, bob);
            await delivered(one);
            const two = await opened('news', { reads: 40 }, bob);
            if (when === 'before') await delivered(two);
            expect(await refund(one)).toBe(1);
            if (when === 'after') await delivered(two);
            expect(await holds()).toEqual({ state: 'active', reads: 40, shares: 1 });
        });
        it('the second purchase is delivered while the first one is refunded, and keeps its reads and a share', async () => {
            const one = await opened('news', { reads: 100 }, bob);
            await delivered(one);
            const two = await opened('news', { reads: 40 }, bob);
            expect(await refund(one, crossed(a, { after: () => delivered(two) }))).toBe(1);
            await settled();
            expect((await readPartyPurchase(a, node, two))?.status).toBe('completed');
            expect(await holds()).toEqual({ state: 'active', reads: 40, shares: 1 });
        });
    });
});
