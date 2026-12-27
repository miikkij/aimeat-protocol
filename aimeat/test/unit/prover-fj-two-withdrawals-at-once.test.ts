/**
 * PROVER (FJ): one data package withdrawn twice at the same moment (a page and an agent). One end of the
 * product is one debt: one record for the seller and one notice for the buyer.
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { withdrawPackage } from '../../src/services/datapackage/withdraw.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';
import { createEntitlement } from '../../src/services/metered/entitlements.js';
import type { PricingSpec } from '../../src/services/metered/internal/entitlement-types.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-fj-two-withdrawals-at-once');

const N = 'unit-ended-001';
const tag = randomUUID().slice(0, 8);
const ALICE = `alice-${tag}@${N}`, BOB = `bob-${tag}@${N}`;
const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false } as AimeatConfig;
const owner = { owner: `alice-${tag}`, ownerGhii: ALICE, principal: ALICE, visitor: false, anonymous: false, kind: 'owner', inPerson: true, scopes: [], has: () => true, operator: () => false } as never;
const pgUrl = process.env.DATABASE_URL;
const pg = !!pgUrl?.startsWith('postgres');
let storage: Storage;

const records = async () => (await storage.listMemory(ALICE, { prefix: 'commerce.undelivered.' })).map(r => r.value as { status: string; amount: number });
const bell = async (ghii: string, type: string) => (await storage.listMemory(ghii, { prefix: 'notif.' })).filter(r => (r.value as { type?: string }).type === type);

beforeEach(async () => {
    setThisNodeId(N);
    storage = await createStorage(pg ? { provider: 'postgres-kysely', dbUrl: pgUrl } as never : { provider: 'sqlite', sqlitePath: ':memory:' } as never);
    const at = new Date(Date.now() - 86_400_000).toISOString();
    for (const name of [`alice-${tag}`, `bob-${tag}`]) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
        await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    }
});
afterAll(() => setThisNodeId(null));

describe('two withdrawals of one data package at the same moment', () => {
    it('owe the buyer once, and tell the buyer once', async () => {
        await recordDatapackageAudiencesOnce(storage, { nodeId: N });
        expect((await publishPackage({ storage, config }, ALICE, { name: 'feed', changes: 'v', visibility: 'public', resources: [{ name: 'rows', rows: [{ a: 1 }], schema: 'infer' }] }, { gaii: ALICE, kind: 'manual' })).ok).toBe(true);
        const pricing: PricingSpec = { model: 'bundle', blockSize: 10, blockPrice: 5_000_000, callsRemaining: 4 };
        await createEntitlement(storage, { consumerGaii: BOB, providerGhii: ALICE, ext: `datapkg:alice-${tag}/feed`, action: 'read', capabilityLabel: 'Feed', unit: 'money', pricePerCall: 500_000, currency: 'EUR', pricing, contractRef: 'test', createdBy: BOB });
        const withdraw = () => withdrawPackage({ storage, config }, owner, `alice-${tag}`, 'feed', { purge: false });
        const [a, b] = await Promise.all([withdraw(), withdraw()]);
        expect(a.ok && b.ok).toBe(true);
        expect({ records: (await records()).map(r => r.amount), told: (await bell(BOB, 'product_ended')).length })
            .toEqual({ records: [2_000_000], told: 1 });
    });
});
