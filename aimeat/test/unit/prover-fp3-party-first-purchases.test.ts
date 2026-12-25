/**
 * @file test/unit/prover-fp3-party-first-purchases.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An outside party that holds one package buys a second one twice, and the two completions overlap.
 *   Both payments are taken, so the contract holds both blocks of reads; and a purchase that fails and is
 *   refunded takes nothing of the other one with it. Real shares and a counting payment rail, on SQLite and,
 *   with DATABASE_URL, on PostgreSQL.
 * @usage
 *   cd aimeat && pnpm exec vitest run test/unit/prover-fp3-party-first-purchases.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fp3-party-first-purchases.test.ts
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
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import type { PaymentHandler } from '../../src/commerce/types.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { findParty } from '../../src/services/parties/store.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import type { PartyContext } from '../../src/services/parties/verify.js';
import { completePartyPurchase, openPartyPurchase, readPartyPurchase } from '../../src/services/exchange/party-buy.js';
import { standingAccount } from '../helpers/standing-account.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-fp3-party-first-purchases');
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

/** Another request, outside the open transaction. It may have to wait for that one to end. */
const request = new AsyncResource('another request');
let beside: Array<Promise<void>> = [];
const settled = async (): Promise<void> => { const all = beside; beside = []; await Promise.all(all); };
/**
 * The storage of one completion, with `act` started by another request once it has written the contract; the
 * change of its share fails when asked, so the completion fails after that.
 */
function afterContract(real: Storage, act: (() => Promise<void>) | null, shareFails = false): Storage {
    let done = false;
    return new Proxy(real as unknown as Record<string, unknown>, {
        get(target, name: string) {
            const fn = target[name];
            if (typeof fn !== 'function') return fn;
            return (...args: unknown[]) => {
                const run = () => (fn as (...a: unknown[]) => unknown).apply(target, args);
                if (shareFails && name === 'updateConsent') return Promise.reject(new Error('the database did not answer'));
                const contract = (name === 'setMemoryIfVersion' || name === 'createMemoryIfAbsent') && !!(args[0] as MemoryRecord).tags?.includes('metered-entitlement');
                if (done || !contract || !act) return run();
                done = true;
                return (async () => {
                    const out = await run();
                    const other = request.runInAsyncScope(act);
                    beside.push(other);
                    // It gets as far as it can. A failure of it is seen by settled().
                    await Promise.race([other.catch(() => undefined), new Promise<void>(r => { setTimeout(r, 200); })]);
                    return out;
                })();
            };
        },
    }) as unknown as Storage;
}

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])])('on %s', (backend) => {
    let a: Storage, b: Storage, config: AimeatConfig, node: string, name: string, ghii: string, bob: PartyContext;
    const opened = async (pkg: string, reads: number, renewal: PartyContext | null): Promise<string> => {
        const r = await openPartyPurchase({ storage: a, config }, `off-${pkg}-${name}`,
            { handler: 'test.money', reads, ...(renewal ? {} : { party: { display_name: 'Bob', kind: 'program', name: 'bob' } }) }, renewal);
        if (!r.ok) throw new Error(`open: ${r.status} ${r.code} ${r.message}`);
        return String(r.purchase.id);
    };
    const complete = (id: string, on: Storage = a) => completePartyPurchase({ storage: on, config }, id, { handler: 'test.money', instrument: 'card' });
    const holds = async (pkg: string) => {
        const c = await readContractForCall(a, partyRefOf(name, 'bob', node), `datapkg:${name}/${pkg}`, 'read');
        return { state: c?.state, reads: c?.pricing?.model === 'bundle' ? c.pricing.callsRemaining : null };
    };

    beforeEach(async () => {
        [a, b] = backends.get(backend)!;
        node = `unit-${randomUUID().slice(0, 8)}`;
        name = `alice${randomUUID().slice(0, 6)}`;
        ghii = `${name}@${node}`;
        config = { ...loadConfig().config, nodeId: node, baseUrl: 'https://node.test' };
        await standingAccount(a, name);
        for (const pkg of ['feed', 'news']) {
            const p = await publishPackage({ storage: a, config }, ghii, {
                name: pkg, changes: 'First.', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
            } as Parameters<typeof publishPackage>[2], { gaii: ghii, kind: 'manual' });
            expect(p.ok, JSON.stringify(p)).toBe(true);
            await putOffering(a, {
                offeringId: `off-${pkg}-${name}`, providerGhii: ghii, providerOwner: name, kind: 'datapackage', ext: `datapkg:${name}/${pkg}`, action: 'read',
                surface: { kind: 'datapackage', ownerName: name, packageName: pkg, ifaceVersion: 1, model: 'per_read' },
                title: pkg, description: 'A table', unit: 'money', basePrice: 100_000, currency: 'EUR', plans: [], state: 'listed',
            } as unknown as Offering);
        }
        const first = await complete(await opened('feed', 5, null));
        expect(first.ok, JSON.stringify(first)).toBe(true);
        bob = { owner: name, ownerGhii: ghii, party: (await findParty(a, ghii, 'bob'))!, partyRef: partyRefOf(name, 'bob', node), keyId: 'k', form: 'basic' };
        paid.length = 0; returned.length = 0;
    });

    it('control: two purchases of the second package, one after the other, give both blocks', async () => {
        for (const reads of [100, 40]) expect((await complete(await opened('news', reads, bob))).ok).toBe(true);
        expect(await holds('news')).toEqual({ state: 'active', reads: 140 });
    });

    it('control: two renewals of the package it holds, at the same moment, add both blocks', async () => {
        const [one, two] = [await opened('feed', 100, bob), await opened('feed', 40, bob)];
        expect((await Promise.all([complete(one, a), complete(two, b)])).map(r => r.ok)).toEqual([true, true]);
        expect(await holds('feed')).toEqual({ state: 'active', reads: 145 });
    });

    it('two first purchases of the second package at the same moment: both are paid, and both blocks are there', async () => {
        const [one, two] = [await opened('news', 100, bob), await opened('news', 40, bob)];
        expect((await Promise.all([complete(one, a), complete(two, b)])).map(r => r.ok)).toEqual([true, true]);
        expect({ paid: paid.length, returned: returned.length }).toEqual({ paid: 2, returned: 0 });
        expect(await holds('news')).toEqual({ state: 'active', reads: 140 });
    });

    it('a second purchase that completes while the first one has its contract and not yet its share: both blocks are there', async () => {
        const [one, two] = [await opened('news', 100, bob), await opened('news', 40, bob)];
        const on = afterContract(a, async () => { expect((await complete(two, b)).ok).toBe(true); });
        expect((await complete(one, on)).ok).toBe(true);
        await settled();
        expect({ paid: paid.length, returned: returned.length }).toEqual({ paid: 2, returned: 0 });
        expect(await holds('news')).toEqual({ state: 'active', reads: 140 });
    });

    it('control: a first purchase that fails alone is refunded and leaves no contract', async () => {
        const one = await opened('news', 100, bob);
        expect((await complete(one, afterContract(a, null, true))).ok).toBe(false);
        expect(returned).toHaveLength(1);
        expect((await holds('news')).state).toBeUndefined();
    });

    it('the first purchase fails and is refunded while the second one is delivered: the second one keeps its block', async () => {
        const [one, two] = [await opened('news', 100, bob), await opened('news', 40, bob)];
        const on = afterContract(a, async () => { expect((await complete(two, b)).ok).toBe(true); }, true);
        expect((await complete(one, on)).ok).toBe(false);
        await settled();
        expect(returned).toEqual([`pay_${one}`]);
        expect((await readPartyPurchase(a, node, two))?.status).toBe('completed');
        expect(await holds('news')).toEqual({ state: 'active', reads: 40 });
    });
});
