/**
 * @file test/unit/prover-fj-work-counted-not-booked.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A delivery of agent work that stops while its price is settled (services/exchange/work-deliver.ts,
 *   services/metered/access.ts `settledWith`), on both databases. The count on the contract, the agent's day, the
 *   seller's booking, the shares and the work's word that it is paid are one transaction. A process that stops
 *   inside it leaves what a rollback leaves, so the stop is an error there.
 *
 *   Properties: wherever it stops, nothing is counted and nothing is booked, and the task delivered again is paid
 *   once and is in the seller's books once; a refused delivery counts nothing; tasks delivered at the same moment
 *   are each paid and booked once.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fj-work-counted-not-booked.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover on security review portion 36: a task counted on the contract and
 *     never booked for its seller).
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';

type Step = 'before the booking' | 'after the booking' | 'as the work is marked paid';
let stop: Step | null = null;
const reach = (step: Step): void => {
    if (stop !== step) return;
    stop = null;
    throw new Error('the process stopped');
};
vi.mock('../../src/services/metered/settlement.js', async (orig) => {
    const real = await orig<typeof import('../../src/services/metered/settlement.js')>();
    return { ...real, settleMeteredCharge: async (a: Parameters<typeof real.settleMeteredCharge>[0]) => {
        reach('before the booking');
        const out = await real.settleMeteredCharge(a);
        reach('after the booking');
        return out;
    } };
});
vi.mock('../../src/services/exchange/work.js', async (orig) => {
    const real = await orig<typeof import('../../src/services/exchange/work.js')>();
    return { ...real, changeClaimedWork: async (...a: Parameters<typeof real.changeClaimedWork>) => {
        const out = await real.changeClaimedWork(...a);
        reach('as the work is marked paid');
        return out;
    } };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import type { AgentRecord, Storage } from '../../src/storage/interface.js';
import { setPurchaseLimit, spentToday } from '../../src/commerce/agent-purchase-limit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import { invoicePaymentHandler } from '../../src/commerce/invoice-handler.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { createEntitlement, readContractForCall } from '../../src/services/metered/entitlements.js';
import { deliverWork } from '../../src/services/exchange/work-deliver.js';
import { getWork, putWork, type AgentWork } from '../../src/services/exchange/work.js';

requirePostgresWhenAsked('prover-fj-work-counted-not-booked');
registerPaymentHandler(invoicePaymentHandler());

const NODE = 'unit-deliver-001';
const config = { ...loadConfig().config, nodeId: NODE, aiProvenance: false, marketplaceFeePercent: 10 } as AimeatConfig;
const url = process.env.DATABASE_URL;
const backends = [
    { name: 'sqlite', open: () => createStorage({ provider: 'sqlite', sqlitePath: ':memory:' } as never) },
    ...(url?.startsWith('postgres') ? [{ name: 'postgres-kysely', open: () => createStorage({ provider: 'postgres-kysely', dbUrl: url } as never) }] : []),
];
afterAll(() => setThisNodeId(null));

describe.each(backends)('agent work whose delivery stops while it is settled: $name', ({ open }) => {
    let storage: Storage;
    let alice = '', bob = '', ext = '';
    const PRICE = 500_000;

    const work = async (consumer = bob): Promise<string> => {
        const id = `work-${randomUUID().slice(0, 12)}`;
        await putWork(storage, {
            workId: id, offeringId: 'o', consumerGaii: consumer, consumerOwner: bob.split('@')[0], providerGhii: alice, providerOwner: alice.split('@')[0], agentGaii: `helper#${alice}`, taskType: 'brief',
            ext, action: 'brief', input: { q: 1 }, output: null, note: '', state: 'open', unit: 'money', currency: 'EUR', chargedUnits: 0, createdAt: new Date().toISOString(), deliveredAt: null,
        } as AgentWork);
        return id;
    };
    const deliver = (id: string) => deliverWork({ storage, config }, { workId: id, owner: alice.split('@')[0]!, principal: alice, scopes: ['*'], output: { answer: id }, pipeline: 'test' });
    /** What the seller may invoice, one amount per charge: the invoice rail's payables. */
    const booked = async () => (await storage.listMemory(alice, { prefix: 'commerce.payable.' }))
        .flatMap(r => (r.value as { items: Array<{ amount: number; reversedAt?: string }> }).items).filter(e => !e.reversedAt).map(e => e.amount);
    const budget = async (consumer = bob) => (await readContractForCall(storage, consumer, ext, 'brief'))!.budget;
    const contract = (consumer = bob, capUnits = 50_000_000) => createEntitlement(storage, {
        consumerGaii: consumer, providerGhii: alice, ext, action: 'brief', capabilityLabel: 'brief', unit: 'money', currency: 'EUR', pricePerCall: PRICE, capUnits, tollMorsels: 0, contractRef: 'c', createdBy: consumer,
    });

    beforeEach(async () => {
        setThisNodeId(NODE);
        stop = null;
        const tag = randomUUID().slice(0, 8);
        alice = `alice-${tag}@${NODE}`; bob = `bob-${tag}@${NODE}`; ext = `agentwork:alice-${tag}/helper`;
        storage = await open();
        const made = new Date(Date.now() - 60_000).toISOString();
        for (const name of [`alice-${tag}`, `bob-${tag}`]) {
            await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: made });
            await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: made, updatedAt: made });
        }
    });

    it('control: a task delivered in one go is paid and booked for the seller once', async () => {
        await contract();
        expect(await deliver(await work())).toMatchObject({ ok: true, work: { chargedUnits: PRICE } });
        expect(await booked()).toHaveLength(1);
        expect((await budget()).spentUnits).toBe(PRICE);
    });

    for (const step of ['before the booking', 'after the booking', 'as the work is marked paid'] as const) {
        it(`${step}: nothing is left of it, and the task delivered again is paid and booked once`, async () => {
            await contract();
            const id = await work();
            stop = step;
            await expect(deliver(id)).rejects.toThrow('the process stopped');
            expect(await booked(), 'the seller has no claim').toEqual([]);
            expect(await budget(), 'nothing is counted').toMatchObject({ spentUnits: 0, calls: 0 });
            expect((await getWork(storage, id))?.chargedUnits).toBe(0);
            expect(await deliver(id)).toMatchObject({ ok: true });
            expect(await getWork(storage, id)).toMatchObject({ state: 'delivered', chargedUnits: PRICE });
            expect(await budget()).toMatchObject({ spentUnits: PRICE, calls: 1 });
            expect(await booked()).toHaveLength(1);
        });
    }

    it('the agent\'s day counts the task once', async () => {
        const agent = `buyer#${bob}`;
        const made = new Date(Date.now() - 50_000).toISOString();
        await storage.createAgent({
            name: 'buyer', owner: bob.split('@')[0]!, gaii: agent, capabilities: [], defaultScopes: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: made, lastSeen: made,
        } as AgentRecord);
        await setPurchaseLimit(storage, bob, agent, 'EUR', 5_000_000);
        await contract(agent);
        const id = await work(agent);
        stop = 'after the booking';
        await expect(deliver(id)).rejects.toThrow('the process stopped');
        expect((await spentToday(storage, bob))[agent]?.EUR ?? 0).toBe(0);
        expect(await deliver(id)).toMatchObject({ ok: true });
        expect((await spentToday(storage, bob))[agent]?.EUR).toBe(PRICE);
    });

    it('a refused delivery counts nothing and opens the work again', async () => {
        await contract(bob, PRICE - 1);
        const id = await work();
        expect(await deliver(id)).toMatchObject({ ok: false, code: 'BUDGET_EXHAUSTED' });
        expect(await budget()).toMatchObject({ spentUnits: 0, calls: 0 });
        expect(await getWork(storage, id)).toMatchObject({ state: 'open', chargedUnits: 0 });
        expect(await booked()).toEqual([]);
    });

    it('designed use: eight tasks delivered at the same moment are each paid and booked once', async () => {
        await contract();
        const ids: string[] = [];
        for (let i = 0; i < 8; i++) ids.push(await work());
        const out = await Promise.all(ids.map(deliver));
        expect(out.map(o => o.ok)).toEqual(ids.map(() => true));
        expect(await budget()).toMatchObject({ spentUnits: 8 * PRICE, calls: 8 });
        expect(await booked()).toHaveLength(8);
    });
});
