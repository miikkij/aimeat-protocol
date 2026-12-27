/**
 * @file test/unit/prover-fp2-two-first-contracts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two priced data space requests of one participant are approved at the same moment and no contract
 *   stands yet, on SQLite and PostgreSQL. Each agreement gives its block of reads, and the end of one leaves the
 *   other what it paid for.
 * @usage
 *   cd aimeat && pnpm exec vitest run test/unit/prover-fp2-two-first-contracts.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fp2-two-first-contracts.test.ts
 * @version-history
 *   2026-12-25 — The seller has an account, as on a node. No assertion changed.
 *   2026-12-23 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async () => ({ ok: true })),
    later: () => undefined,
}));
const booked: string[] = [];
vi.mock('../../src/services/dataspace/internal/agreement.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/agreement.js')>()),
    bookAgreementSale: vi.fn(async (_deps: unknown, n: { agreementId?: string }) => { booked.push(String(n.agreementId)); }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import { datasetIdOf, offerIdOf } from '../../src/services/dataspace-record/contract.js';
import { requestNegotiation } from '../../src/services/dataspace/negotiation.js';
import { approveNegotiation, declineNegotiation } from '../../src/services/dataspace/owner.js';
import { dataspacePartyName } from '../../src/services/dataspace/internal/participant.js';
import { PER_READ_BLOCK } from '../../src/services/dataspace/internal/policy.js';
import { standingAccount } from '../helpers/standing-account.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-fp2-two-first-contracts');
const PG_URL = process.env.DATABASE_URL ?? '';
const PAID = 'paid';
const backends = new Map<string, [Storage, Storage]>();
beforeAll(async () => {
    const one = new SqliteStorage(':memory:') as unknown as Storage;
    backends.set('sqlite', [one, one]);
    if (PG_URL) backends.set('postgres-kysely', [await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }), await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL })]);
}, 60_000);
afterAll(async () => { for (const s of new Set([...backends.values()].flat())) await (s as unknown as { close?: () => unknown }).close?.(); });

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])])('on %s', (backend) => {
    let a: Storage, b: Storage, config: AimeatConfig, node: string, name: string, ext: string, bob: { id: string; method: 'dcp' };
    const ownerOn = (on: Storage) => ({ deps: { storage: on, config }, caller: callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, node, on) });
    const contract = () => readContractForCall(a, partyRefOf(name, dataspacePartyName(bob.id), node), ext, 'read');
    const holds = async () => {
        const c = await contract();
        return { state: c?.state, reads: c?.pricing?.model === 'bundle' ? c.pricing.callsRemaining : null, sales: c?.prepaidSales?.length ?? 0 };
    };
    async function waiting(): Promise<string> {
        const out = await requestNegotiation({ storage: a, config }, bob, {
            '@context': [], '@type': 'ContractRequestMessage', consumerPid: `urn:uuid:${randomUUID()}`, callbackAddress: 'https://bob.example/cb',
            offer: { '@id': offerIdOf(name, PAID, 'exchange', `off-${name}`), target: datasetIdOf(name, PAID) },
        });
        expect(out.status, JSON.stringify(out.body)).toBe(201);
        return String(out.body.providerPid);
    }

    beforeEach(async () => {
        [a, b] = backends.get(backend)!;
        booked.length = 0;
        node = `unit-${randomUUID().slice(0, 8)}`;
        name = `alice${randomUUID().slice(0, 6)}`;
        ext = `datapkg:${name}/${PAID}`;
        bob = { id: 'did:web:bob.example', method: 'dcp' };
        config = { ...loadConfig().config, nodeId: node, baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceAuth: 'dcp', dataspaceTrustedIssuers: '' };
        const ghii = `${name}@${node}`;
        await standingAccount(a, name);
        const published = await publishPackage({ storage: a, config }, ghii, {
            name: PAID, changes: 'First.', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
        } as Parameters<typeof publishPackage>[2], { gaii: ghii, kind: 'manual' });
        expect(published.ok, JSON.stringify(published)).toBe(true);
        await putOffering(a, {
            offeringId: `off-${name}`, providerGhii: ghii, providerOwner: name, kind: 'datapackage', ext, action: 'read',
            surface: { kind: 'datapackage', ownerName: name, packageName: PAID, ifaceVersion: 1, model: 'per_read' },
            title: 'Paid', description: 'A paid table', unit: 'money', basePrice: 1000, currency: 'EUR', plans: [], state: 'listed',
        } as unknown as Offering);
    });

    it('control: approved one after the other, two sales give two blocks', async () => {
        for (const pid of [await waiting(), await waiting()]) expect((await approveNegotiation(ownerOn(a), pid)).ok).toBe(true);
        expect(booked).toHaveLength(2);
        expect(await holds()).toEqual({ state: 'active', reads: 2 * PER_READ_BLOCK, sales: 2 });
    });

    it('control: a contract stands already, and two approvals at the same moment add two blocks', async () => {
        expect((await approveNegotiation(ownerOn(a), await waiting())).ok).toBe(true);
        const [one, two] = [await waiting(), await waiting()];
        const out = await Promise.all([approveNegotiation(ownerOn(a), one), approveNegotiation(ownerOn(b), two)]);
        expect(out.map(o => o.ok)).toEqual([true, true]);
        expect(await holds()).toEqual({ state: 'active', reads: 3 * PER_READ_BLOCK, sales: 3 });
    });

    it('the first two requests approved at the same moment: two sales give two blocks', async () => {
        const seen: unknown[] = [];
        for (let round = 0; round < 8; round++) {
            bob = { id: `did:web:bob${round}.example`, method: 'dcp' };
            booked.length = 0;
            const [one, two] = [await waiting(), await waiting()];
            const out = await Promise.all([approveNegotiation(ownerOn(a), one), approveNegotiation(ownerOn(b), two)]);
            expect(out.map(o => o.ok)).toEqual([true, true]);
            expect(booked).toHaveLength(2);
            seen.push(await holds());
        }
        expect(seen).toEqual(seen.map(() => ({ state: 'active', reads: 2 * PER_READ_BLOCK, sales: 2 })));
    }, 90_000);

    it('and when one of the two ends, the other agreement still holds an active contract with its block', async () => {
        const seen: unknown[] = [];
        for (let round = 0; round < 8; round++) {
            bob = { id: `did:web:bob${round}.example`, method: 'dcp' };
            const [one, two] = [await waiting(), await waiting()];
            await Promise.all([approveNegotiation(ownerOn(a), one), approveNegotiation(ownerOn(b), two)]);
            expect((await declineNegotiation(ownerOn(a), round % 2 ? one : two)).ok).toBe(true);
            seen.push(await holds());
        }
        expect(seen).toEqual(seen.map(() => ({ state: 'active', reads: PER_READ_BLOCK, sales: 1 })));
    }, 90_000);
});
