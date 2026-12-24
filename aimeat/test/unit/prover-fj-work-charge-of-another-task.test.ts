/**
 * PROVER (FJ): a task whose delivery failed before the price was settled, retried after another task of the
 * same agreement was delivered. The second task's charge is not the first task's.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

/** How the next delivery fails before the price is settled, once. */
let next: 'throws' | 'stops' | null = null;
let arrived: () => void = () => {};
vi.mock('../../src/services/metered/access.js', async (orig) => {
    const real = await orig<typeof import('../../src/services/metered/access.js')>();
    return { ...real, authoriseMeteredCall: async (a: Parameters<typeof real.authoriseMeteredCall>[0]) => {
        const how = next;
        next = null;
        if (how === 'throws') throw new Error('the store did not answer');
        if (how === 'stops') { arrived(); await new Promise<never>(() => {}); }
        return real.authoriseMeteredCall(a);
    } };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import { testMoneyPaymentHandler } from '../../src/commerce/test-money-handler.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { createEntitlement, readContractForCall } from '../../src/services/metered/entitlements.js';
import { deliverWork } from '../../src/services/exchange/work-deliver.js';
import { getWork, putWork, type AgentWork } from '../../src/services/exchange/work.js';

registerPaymentHandler(testMoneyPaymentHandler());

const NODE = 'unit-deliver-001';
const ALICE = `alice@${NODE}`, BOB = `bob@${NODE}`;
const EXT = 'agentwork:alice/helper';
const config = { ...loadConfig().config, nodeId: NODE, aiProvenance: false } as AimeatConfig;
let storage: Storage;

const work = (id: string) => putWork(storage, {
    workId: id, offeringId: 'o', consumerGaii: BOB, consumerOwner: 'bob', providerGhii: ALICE, providerOwner: 'alice', agentGaii: `helper#${ALICE}`, taskType: 'brief',
    ext: EXT, action: 'brief', input: { q: 1 }, output: null, note: '', state: 'open', unit: 'money', currency: 'EUR', chargedUnits: 0, createdAt: new Date().toISOString(), deliveredAt: null,
} as AgentWork);
const deliver = (id: string) => deliverWork({ storage, config }, { workId: id, owner: 'alice', principal: ALICE, scopes: ['*'], output: { answer: id }, pipeline: 'test' });
const spent = async () => (await readContractForCall(storage, BOB, EXT, 'brief'))!.budget.spentUnits;

beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    next = null;
    const made = new Date(Date.now() - 60_000).toISOString();
    for (const name of ['alice', 'bob']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: made });
        await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: made, updatedAt: made });
    }
    await createEntitlement(storage, { consumerGaii: BOB, providerGhii: ALICE, ext: EXT, action: 'brief', capabilityLabel: 'brief', unit: 'money', currency: 'EUR', pricePerCall: 500, capUnits: 5000, tollMorsels: 0, contractRef: 'c', createdBy: BOB });
});
afterAll(() => setThisNodeId(null));

describe('a delivery that failed before it was paid, retried after another task was paid', () => {
    it('is charged itself: two delivered tasks are two payments', async () => {
        await work('w1');
        await work('w2');
        next = 'throws';
        await expect(deliver('w1')).rejects.toThrow('did not answer');
        expect(await spent(), 'nothing was charged for the first task').toBe(0);
        expect(await deliver('w2')).toMatchObject({ ok: true, work: { chargedUnits: 500 } });
        expect(await spent()).toBe(500);
        expect(await deliver('w1')).toMatchObject({ ok: true });
        expect((await getWork(storage, 'w1'))?.state).toBe('delivered');
        expect(await spent(), 'both tasks are delivered, so both are paid').toBe(1000);
    });

    it('the same after a process that stopped, eleven minutes later', async () => {
        await work('w1');
        await work('w2');
        const there = new Promise<void>(r => { arrived = r; });
        next = 'stops';
        void deliver('w1');
        await there;
        await deliver('w2');
        const rec = (await storage.getMemory('exchange-work', 'xwork.w1'))!;
        const w = rec.value as unknown as AgentWork;
        await storage.setMemory({ ...rec, version: rec.version + 1, value: { ...w, deliveryClaim: { ...w.deliveryClaim!, at: new Date(Date.now() - 11 * 60_000).toISOString() } } as never });
        expect(await deliver('w1')).toMatchObject({ ok: true });
        expect(await spent()).toBe(1000);
    });
});
