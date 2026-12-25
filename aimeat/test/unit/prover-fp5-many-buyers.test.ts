/**
 * @file test/unit/prover-fp5-many-buyers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Many outside parties of one seller renew in the same second. Each one's payment is taken, so each one
 *   is delivered. On SQLite and, with DATABASE_URL, on PostgreSQL with two storages, as two processes have.
 * @usage
 *   cd aimeat && pnpm exec vitest run test/unit/prover-fp5-many-buyers.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fp5-many-buyers.test.ts
 * @version-history
 *   2026-12-25 — The seller has an account, as on a node. No assertion changed.
 *   2026-12-23 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import type { PaymentHandler } from '../../src/commerce/types.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { findParty } from '../../src/services/parties/store.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import type { PartyContext } from '../../src/services/parties/verify.js';
import { standingAccount } from '../helpers/standing-account.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-fp5-many-buyers');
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

import type { Storage } from '../../src/storage/interface.js';
import { completePartyPurchase, openPartyPurchase } from '../../src/services/exchange/party-buy.js';

const wait = (ms: number) => new Promise<void>(r => { setTimeout(r, ms); });

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])])('on %s', (backend) => {
    let a: Storage, b: Storage, config: AimeatConfig, node: string, name: string, ghii: string;
    const opened = async (who: string, renewal: PartyContext | null): Promise<string> => {
        const r = await openPartyPurchase({ storage: a, config }, `off-feed-${name}`,
            { handler: 'test.money', reads: 10, ...(renewal ? {} : { party: { display_name: who, kind: 'program', name: who } }) }, renewal);
        if (!r.ok) throw new Error(`open: ${r.status} ${r.code} ${r.message}`);
        return String(r.purchase.id);
    };
    const complete = (id: string, on: Storage) => completePartyPurchase({ storage: on, config }, id, { handler: 'test.money', instrument: 'card' });

    beforeEach(async () => {
        [a, b] = backends.get(backend)!;
        node = `unit-${randomUUID().slice(0, 8)}`;
        name = `alice${randomUUID().slice(0, 6)}`;
        ghii = `${name}@${node}`;
        config = { ...loadConfig().config, nodeId: node, baseUrl: 'https://node.test' };
        await standingAccount(a, name);
        const p = await publishPackage({ storage: a, config }, ghii, {
            name: 'feed', changes: 'First.', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
        } as Parameters<typeof publishPackage>[2], { gaii: ghii, kind: 'manual' });
        expect(p.ok, JSON.stringify(p)).toBe(true);
        await putOffering(a, {
            offeringId: `off-feed-${name}`, providerGhii: ghii, providerOwner: name, kind: 'datapackage', ext: `datapkg:${name}/feed`, action: 'read',
            surface: { kind: 'datapackage', ownerName: name, packageName: 'feed', ifaceVersion: 1, model: 'per_read' },
            title: 'feed', description: 'A table', unit: 'money', basePrice: 100_000, currency: 'EUR', plans: [], state: 'listed',
        } as unknown as Offering);
    });

    /** `count` parties that hold one block each renew, one every `everyMs`: what each was answered, and what each holds. */
    async function renewals(count: number, everyMs: number | null) {
        const ids: string[] = [];
        for (let i = 0; i < count; i++) {
            const who = `buyer${i}`;
            const first = await complete(await opened(who, null), a);
            expect(first.ok, JSON.stringify(first)).toBe(true);
            ids.push(await opened(who, { owner: name, ownerGhii: ghii, party: (await findParty(a, ghii, who))!, partyRef: partyRefOf(name, who, node), keyId: 'k', form: 'basic' }));
        }
        returned.length = 0;
        let before: Promise<unknown> = Promise.resolve();
        const one = async (id: string, i: number): Promise<string> => {
            await wait(i * (everyMs ?? 0));
            try { const r = await complete(id, i % 2 ? b : a); return r.ok ? 'delivered' : `${r.status} ${r.code}: ${r.message}`; } catch (e) { return `threw: ${String(e)}`; }
        };
        const answers = await Promise.all(ids.map((id, i) => { const mine = everyMs === null ? before.then(() => one(id, i)) : one(id, i); before = mine; return mine; }));
        const reads = await Promise.all(ids.map(async (_, i) => {
            const c = await readContractForCall(a, partyRefOf(name, `buyer${i}`, node), `datapkg:${name}/feed`, 'read');
            return c?.pricing?.model === 'bundle' ? c.pricing.callsRemaining : null;
        }));
        return { answers: answers.filter(x => x !== 'delivered').map(x => x.replaceAll(ghii, 'alice')), refunded: returned.length, whole: reads.filter(r => r === 20).length };
    }
    const all = (count: number) => ({ answers: [], refunded: 0, whole: count });

    it('control: thirty buyers, each one after the answer of the one before', async () => { expect(await renewals(30, null)).toEqual(all(30)); }, 90_000);
    it('eight buyers in one moment', async () => { expect(await renewals(8, 0)).toEqual(all(8)); }, 90_000);
    it('thirty buyers in the same second: no payment is taken and then given back', async () => { expect((await renewals(30, 20)).refunded).toBe(0); }, 90_000);
});
