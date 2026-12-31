/**
 * @file test/unit/dataspace-one-act.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data space agreement is made and ended whole, on SQLite and PostgreSQL: two agreements of one
 *   participant that end at the same moment take both blocks of reads and the contract with them, the end of a
 *   request takes what a stopped approval left, and a request that gets no turn in the room is asked to come
 *   again and stores nothing.
 * @usage
 *   cd aimeat && pnpm exec vitest run test/unit/dataspace-one-act.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/dataspace-one-act.test.ts
 * @version-history
 *   2026-12-25 — The seller has an account, as on a node. No assertion changed.
 *   2026-12-23 — Initial (security review portion 48, change-prover round 1).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

let answers: (type: string) => { ok: true } | { ok: false; error: string } = () => ({ ok: true });
vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async (_c: unknown, _to: unknown, _url: string, body: Record<string, unknown>) => answers(String(body['@type']))),
    later: () => undefined,
}));
vi.mock('../../src/services/dataspace/internal/agreement.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/agreement.js')>()),
    bookAgreementSale: vi.fn(async () => undefined),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { takeLock } from '../../src/services/ephemeral-claims.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { standingAccount } from '../helpers/standing-account.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import { datasetIdOf, negotiationPid, newProcessHex, offerIdOf, type NegotiationRecord } from '../../src/services/dataspace-record/contract.js';
import { changeNegotiation, createNegotiation, listNegotiations, readNegotiation } from '../../src/services/dataspace/internal/store.js';
import { requestNegotiation } from '../../src/services/dataspace/negotiation.js';
import { materialiseAgreement } from '../../src/services/dataspace/internal/agreement.js';
import { approveNegotiation, declineNegotiation } from '../../src/services/dataspace/owner.js';
import { agreementIdOf } from '../../src/services/dataspace-record/contract.js';
import { dataspacePartyName } from '../../src/services/dataspace/internal/participant.js';
import { PER_READ_BLOCK } from '../../src/services/dataspace/internal/policy.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('dataspace-one-act');
const PG_URL = process.env.DATABASE_URL ?? '';
const PAID = 'paid';
const BOB = { id: 'did:web:bob.example', method: 'dcp' as const };
/** Each backend with two storages on one database, as two processes of the node have; SQLite has one process. */
const backends = new Map<string, [Storage, Storage]>();
beforeAll(async () => {
    const one = new SqliteStorage(':memory:') as unknown as Storage;
    backends.set('sqlite', [one, one]);
    if (PG_URL) backends.set('postgres-kysely', [await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }), await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL })]);
}, 60_000);
afterAll(async () => { for (const s of new Set([...backends.values()].flat())) await (s as unknown as { close?: () => unknown }).close?.(); });

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])])('on %s', (backend) => {
    let a: Storage, b: Storage, config: AimeatConfig, node: string, name: string, ghii: string, ext: string;
    const ownerOn = (on: Storage) => ({ deps: { storage: on, config }, caller: callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, node, on) });
    const hexOf = (pid: string) => pid.slice(pid.lastIndexOf(':') + 1);
    const contract = () => readContractForCall(a, partyRefOf(name, dataspacePartyName(BOB.id), node), ext, 'read');
    const readsLeft = async () => { const c = await contract(); return c?.pricing?.model === 'bundle' ? c.pricing.callsRemaining : null; };
    const shares = async () => (await a.listConsents(ghii, { status: 'active' })).length;
    async function waiting(): Promise<NegotiationRecord> {
        const out = await requestNegotiation({ storage: a, config }, BOB, {
            '@context': [], '@type': 'ContractRequestMessage', consumerPid: `urn:uuid:${randomUUID()}`, callbackAddress: 'https://bob.example/cb',
            offer: { '@id': offerIdOf(name, PAID, 'exchange', `off-${name}`), target: datasetIdOf(name, PAID) },
        });
        expect(out.status, JSON.stringify(out.body)).toBe(201);
        return (await readNegotiation(a, ghii, hexOf(String(out.body.providerPid))))!;
    }
    const agreed = async (): Promise<string> => {
        const { providerPid } = await waiting();
        expect((await approveNegotiation(ownerOn(a), providerPid)).ok).toBe(true);
        return providerPid;
    };

    beforeEach(async () => {
        [a, b] = backends.get(backend)!;
        answers = () => ({ ok: true });
        node = `unit-${randomUUID().slice(0, 8)}`;
        name = `alice${randomUUID().slice(0, 8)}`;
        ghii = `${name}@${node}`;
        ext = `datapkg:${name}/${PAID}`;
        config = { ...loadConfig().config, nodeId: node, baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceAuth: 'dcp', dataspaceTrustedIssuers: '' };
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

    it('control: one of two agreements ends, and the other keeps its share, its block and the contract', async () => {
        const first = await agreed();
        await agreed();
        expect(await readsLeft()).toBe(2 * PER_READ_BLOCK);
        expect((await declineNegotiation(ownerOn(a), first)).ok).toBe(true);
        expect({ reads: await readsLeft(), shares: await shares(), state: (await contract())?.state }).toEqual({ reads: PER_READ_BLOCK, shares: 1, state: 'active' });
    });

    it('both end at the same moment at two processes: no reads, no share and no contract are left', async () => {
        for (let round = 0; round < 5; round++) {
            const [first, second] = [await agreed(), await agreed()];
            const out = await Promise.all([declineNegotiation(ownerOn(a), first), declineNegotiation(ownerOn(b), second)]);
            expect(out.map(o => o.ok)).toEqual([true, true]);
            expect({ reads: await readsLeft(), shares: await shares(), state: (await contract())?.state }).toEqual({ reads: 0, shares: 0, state: 'revoked' });
        }
    }, 60_000);

    it('one agreement ended twice at the same moment ends once, and the other agreement keeps its block', async () => {
        const first = await agreed();
        await agreed();
        const out = await Promise.all([declineNegotiation(ownerOn(a), first), declineNegotiation(ownerOn(b), first)]);
        expect(out.map(o => (o.ok ? 'ended' : o.code)).sort()).toEqual(['ALREADY_ENDED', 'ended']);
        expect({ reads: await readsLeft(), shares: await shares() }).toEqual({ reads: PER_READ_BLOCK, shares: 1 });
    });

    it('the owner declines a request whose approval stopped before the agreement was written: its share and its block end with it', async () => {
        await agreed();
        const n = await waiting();
        const hex = hexOf(n.providerPid);
        // What an approval has written when its process stops there: the claim, the contract's block and the share.
        await changeNegotiation(a, ghii, hex, cur => ({ ...cur, agreeing: { claim: 'stopped', at: new Date(Date.now() - 180_000).toISOString() } }));
        expect((await materialiseAgreement({ storage: a, config }, { ...n, agreementId: agreementIdOf(name, hex) })).ok).toBe(true);
        expect({ reads: await readsLeft(), shares: await shares() }).toEqual({ reads: 2 * PER_READ_BLOCK, shares: 2 });
        expect((await declineNegotiation(ownerOn(b), n.providerPid)).ok).toBe(true);
        expect({ reads: await readsLeft(), shares: await shares(), state: (await contract())?.state }).toEqual({ reads: PER_READ_BLOCK, shares: 1, state: 'active' });
    });

    it('a request that gets no turn is asked to come again and stores nothing, and gets its place when the lock is free', async () => {
        const lock = await takeLock('dataspace-room', ghii, { standMs: 60_000, waitMs: 0 });
        expect(lock).not.toBe(false);
        const real = Date.now;
        const t0 = real();
        // Fifteen seconds of waiting pass in a third of a second.
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => t0 + (real() - t0) * 45);
        const out = await requestNegotiation({ storage: a, config }, BOB, {
            '@context': [], '@type': 'ContractRequestMessage', consumerPid: 'urn:uuid:busy', callbackAddress: 'https://bob.example/cb',
            offer: { '@id': offerIdOf(name, PAID, 'exchange', `off-${name}`), target: datasetIdOf(name, PAID) },
        }).finally(() => clock.mockRestore());
        expect(out).toMatchObject({ status: 503, body: { '@type': 'ContractNegotiationError', code: 'TRY_AGAIN', consumerPid: 'urn:uuid:busy' } });
        expect(await listNegotiations(a, ghii)).toHaveLength(0);
        await (lock as { release: () => Promise<void> }).release();
        await waiting();
        expect(await listNegotiations(a, ghii)).toHaveLength(1);
    }, 30_000);
});

describe('a lock whose holder never gives it back', () => {
    it('goes to a caller that waits past its time, however many wait for it', async () => {
        const key = randomUUID();
        expect(await takeLock('unit-dead-holder', key, { standMs: 300, waitMs: 0 })).not.toBe(false);
        const got = await Promise.all(Array.from({ length: 5 }, async () => {
            const lock = await takeLock('unit-dead-holder', key, { standMs: 300, waitMs: 5_000 });
            if (lock) await lock.release();
            return !!lock;
        }));
        expect(got).toEqual([true, true, true, true, true]);
    }, 20_000);

    it('stays with the next holder when the first one releases it too late', async () => {
        const key = randomUUID();
        const late = await takeLock('unit-late-holder', key, { standMs: 200, waitMs: 0 }) as { release: () => Promise<void> };
        const next = await takeLock('unit-late-holder', key, { standMs: 600_000, waitMs: 60_000 }) as { release: () => Promise<void> };
        expect(next).not.toBe(false);
        await late.release();
        expect(await takeLock('unit-late-holder', key, { standMs: 200, waitMs: 0 })).toBe(false);
        await next.release();
        expect(await takeLock('unit-late-holder', key, { standMs: 200, waitMs: 0 })).not.toBe(false);
    }, 120_000);
});

describe('a record from before this change', () => {
    it('that says its agreement ended still reads as ended, and its block stays as it is', async () => {
        const storage = new SqliteStorage(':memory:') as unknown as Storage;
        const config = { ...loadConfig().config, nodeId: 'unit-old-001', baseUrl: 'https://node.test', dataspaceEnabled: true } as AimeatConfig;
        const providerPid = negotiationPid('alice', newProcessHex());
        const hex = providerPid.slice(providerPid.lastIndexOf(':') + 1);
        const at = '2026-11-20T10:00:00.000Z';
        await createNegotiation(storage, {
            providerPid, consumerPid: 'urn:uuid:old', state: 'FINALIZED', ownerGhii: 'alice@unit-old-001', participantId: BOB.id, authMethod: 'dcp',
            callbackAddress: 'https://bob.example/cb', datasetId: datasetIdOf('alice', PAID), packageName: PAID, offerId: offerIdOf('alice', PAID, 'open'),
            offerKind: 'open', offer: {}, lastOfferFrom: 'consumer', history: [], agreementEndedAt: at, endedReason: 'The owner declined.',
            materialised: { partyName: 'ds-000000000001', partyUid: 'u1', shareId: 's1' }, createdAt: at, updatedAt: at,
        }, hex);
        const caller = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, 'unit-old-001', storage);
        expect(await declineNegotiation({ deps: { storage, config }, caller }, providerPid)).toMatchObject({ ok: false, status: 409, code: 'ALREADY_ENDED' });
        expect(await readNegotiation(storage, 'alice@unit-old-001', hex)).toMatchObject({ state: 'FINALIZED', agreementEndedAt: at });
    });
});
