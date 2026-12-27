/**
 * @file test/unit/exchange-work-deliver-stopped.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The delivery of agent work (services/exchange/work-deliver.ts) that something interrupts, on an
 *   in-memory SQLite store with the real metered decision. A stopped process is a delivery that waits for ever at
 *   one step while its claim gets old.
 *
 *   Properties: an error or a stopped process leaves work that can be delivered, and the buyer pays for it once;
 *   a change of the work made during the delivery is not written over; a delivery that still runs is not taken
 *   over; what the buyer is shown as charged is what this task charged, also when two finish together.
 * @usage cd aimeat && pnpm exec vitest run test/unit/exchange-work-deliver-stopped.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, F-195c550459, F-25458831ee, remark 3).
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

/** The step the next delivery fails at or stops at, once. */
let at: { step: 'before' | 'after' | 'stamp'; how: 'throws' | 'stops' } | null = null;
let arrived: () => void = () => {};
/** Runs once right after the settlement, as another request at that moment would. */
let beside: (() => Promise<void>) | null = null;
const reach = async (step: 'before' | 'after' | 'stamp'): Promise<void> => {
    if (at?.step !== step) return;
    const { how } = at;
    at = null;
    arrived();
    if (how === 'throws') throw new Error('the store did not answer');
    await new Promise<never>(() => {});
};
vi.mock('../../src/services/metered/access.js', async (orig) => {
    const real = await orig<typeof import('../../src/services/metered/access.js')>();
    return { ...real, authoriseMeteredCall: async (a: Parameters<typeof real.authoriseMeteredCall>[0]) => {
        await reach('before');
        const out = await real.authoriseMeteredCall(a);
        if (beside) { const run = beside; beside = null; await run(); }
        await reach('after');
        return out;
    } };
});
vi.mock('../../src/services/ai-provenance/provenance.js', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    provenanceForWrite: async () => { await reach('stamp'); return undefined; },
}));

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

const work = (id: string, over: Partial<AgentWork> = {}) => putWork(storage, {
    workId: id, offeringId: 'o', consumerGaii: BOB, consumerOwner: 'bob', providerGhii: ALICE, providerOwner: 'alice', agentGaii: `helper#${ALICE}`, taskType: 'brief',
    ext: EXT, action: 'brief', input: { q: 1 }, output: null, note: '', state: 'open', unit: 'money', currency: 'EUR', chargedUnits: 0, createdAt: new Date().toISOString(), deliveredAt: null, ...over,
});
const deliver = (id: string, output: unknown = { answer: id }) => deliverWork({ storage, config }, { workId: id, owner: 'alice', principal: ALICE, scopes: ['*'], output, pipeline: 'test' });
const spent = async () => (await readContractForCall(storage, BOB, EXT, 'brief'))!.budget.spentUnits;
/** Eleven minutes pass for the claim of `id`. */
async function claimGetsOld(id: string): Promise<void> {
    const rec = (await storage.getMemory('exchange-work', `xwork.${id}`))!;
    const w = rec.value as AgentWork;
    await storage.setMemory({ ...rec, version: rec.version + 1, value: { ...w, ...(w.deliveryClaim ? { deliveryClaim: { ...w.deliveryClaim, at: new Date(Date.now() - 11 * 60_000).toISOString() } } : {}) } });
}

beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    at = null; beside = null;
    const made = new Date(Date.now() - 60_000).toISOString();
    for (const name of ['alice', 'bob']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: made });
        await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: made, updatedAt: made });
    }
    await createEntitlement(storage, { consumerGaii: BOB, providerGhii: ALICE, ext: EXT, action: 'brief', capabilityLabel: 'brief', unit: 'money', currency: 'EUR', pricePerCall: 500, capUnits: 5000, tollMorsels: 0, contractRef: 'c', createdBy: BOB });
});
afterAll(() => setThisNodeId(null));

describe('a delivery that fails', () => {
    for (const [step, name] of [['before', 'before the price is settled'], ['after', 'right after it is settled'], ['stamp', 'while the answer is stored']] as const) {
        it(`${name}: the work can be delivered again, and the buyer pays once`, async () => {
            await work('w1');
            at = { step, how: 'throws' };
            await expect(deliver('w1')).rejects.toThrow('did not answer');
            expect((await getWork(storage, 'w1'))?.state).toBe('open');
            const r = await deliver('w1', { answer: 'second' });
            expect(r).toMatchObject({ ok: true, work: { state: 'delivered', output: { answer: 'second' }, chargedUnits: 500 } });
            expect(await spent()).toBe(500);
            expect(await getWork(storage, 'w1')).toMatchObject({ state: 'delivered', chargedUnits: 500 });
            expect((await getWork(storage, 'w1'))?.deliveryClaim).toBeUndefined();
        });
    }
});

describe('a process that stops during a delivery', () => {
    for (const step of ['before', 'after', 'stamp'] as const) {
        it(`at the step "${step}": held while the claim is fresh, delivered once it lapsed, paid once`, async () => {
            await work('w1');
            const there = new Promise<void>(r => { arrived = r; });
            at = { step, how: 'stops' };
            void deliver('w1');
            await there;
            expect(await deliver('w1'), 'the first delivery still has its time').toMatchObject({ ok: false, code: 'WORK_NOT_OPEN' });
            await claimGetsOld('w1');
            expect(await deliver('w1')).toMatchObject({ ok: true, work: { state: 'delivered', chargedUnits: 500 } });
            expect(await spent()).toBe(500);
        });
    }

    it('work left claimed by an earlier version of the server is delivered', async () => {
        await work('w1', { state: 'delivering' });
        expect(await deliver('w1')).toMatchObject({ ok: true, work: { state: 'delivered', chargedUnits: 500 } });
    });
});

describe('what a delivery writes', () => {
    it('a refusal opens the work again and leaves what else changed in it', async () => {
        await work('w1');
        await storage.setMemory({ ...(await storage.getMemory('metered-entitlement', (await storage.listMemory('metered-entitlement'))[0]!.key))!, value: { ...(await readContractForCall(storage, BOB, EXT, 'brief'))!, budget: { capUnits: 100, spentUnits: 0, calls: 0 } }, version: 2 });
        beside = async () => {
            const rec = (await storage.getMemory('exchange-work', 'xwork.w1'))!;
            await storage.setMemory({ ...rec, value: { ...(rec.value as AgentWork), note: 'please keep it short' }, version: rec.version + 1 });
        };
        expect(await deliver('w1')).toMatchObject({ ok: false, code: 'BUDGET_EXHAUSTED' });
        const w = await getWork(storage, 'w1');
        expect(w).toMatchObject({ state: 'open', note: 'please keep it short', chargedUnits: 0 });
        expect(w?.deliveryClaim).toBeUndefined();
    });

    it('each of two tasks that finish together shows its own price', async () => {
        await work('w1');
        await work('w2');
        beside = async () => { expect(await deliver('w2')).toMatchObject({ ok: true }); };
        expect(await deliver('w1')).toMatchObject({ ok: true, work: { chargedUnits: 500 } });
        expect((await getWork(storage, 'w2'))?.chargedUnits).toBe(500);
        expect(await spent()).toBe(1000);
    });

    it('designed use: open work is delivered once and charged once; a second delivery is refused', async () => {
        await work('w1');
        expect(await deliver('w1')).toMatchObject({ ok: true, settledLocally: true, work: { output: { answer: 'w1' }, chargedUnits: 500 } });
        expect(await deliver('w1')).toMatchObject({ ok: false, status: 409, code: 'WORK_NOT_OPEN' });
        expect(await spent()).toBe(500);
    });
});
