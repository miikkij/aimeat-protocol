/**
 * @file test/unit/exchange-market-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the EXCHANGE lists hold when the node has many rows, and whose they are: a listing, a
 *   need, a bid, a task and a proposal are found behind more rows than one read answers; the use of many
 *   listings reads the contracts once; a new account of an erased name does not see the work of the one
 *   before; what was booked in the name of a seller's agent is in the seller's earnings; the other party of
 *   a contract hears that it ended when an account is erased; and tasks started at the same moment do not
 *   pass the budget they are paid from.
 * @structure many rows · one read for the statistics · the next holder of a name · the earnings · the end by
 *   an erasure · tasks started together
 * @usage cd aimeat && pnpm exec vitest run test/unit/exchange-market-reads.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36: F-5599e6946b, F-76770e102e, F-9f5e00e0ad,
 *     F-be69762e83, F-f3ab27aead, coherence C5).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../src/config.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { bookPayable, listPayables } from '../../src/commerce/payable-book.js';
import { readAccountEvents } from '../../src/services/account/events.js';
import { listAllOfferings, listBids, listNeeds, listOfferings, putBid, putNeed, putOffering, type Offering } from '../../src/services/exchange/market.js';
import { browseOfferings } from '../../src/services/exchange-read/offering-read.js';
import { listProposalsForOwner, proposeChange } from '../../src/services/exchange/proposals.js';
import { listWorkByConsumer, listWorkByProvider, putWork, type AgentWork } from '../../src/services/exchange/work.js';
import { startWork } from '../../src/services/exchange/work-start.js';
import { createEntitlement } from '../../src/services/metered/entitlements.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';

const { storageOf } = twoProviders(['sqlite']);
const NODE = 'aimeat-local-001-dev';
const config = { nodeId: NODE, baseUrl: 'https://node.test', marketplaceFeeMode: 'burn', pacingTollDefault: 0, commerceFeePercent: 0, burnRate: 0 } as unknown as AimeatConfig;

let storage: TestStorage;
let alice = '', bob = '', carol = '';
const ghii = (name: string) => `${name}@${NODE}`;

const account = async (name: string): Promise<void> => {
    const at = new Date().toISOString();
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ username: name, nodeId: NODE, ghii: ghii(name), displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
};
const agent = (owner: string, name: string) => storage.createAgent({
    name, owner, gaii: `${name}#${ghii(owner)}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [],
    createdAt: new Date().toISOString(), lastSeen: new Date().toISOString(),
} as never);
const work = (owner: string, over: Partial<Offering> = {}): Offering => ({
    offeringId: `off-${randomUUID()}`, providerGhii: ghii(owner), providerOwner: owner, kind: 'agent-work',
    ext: `agentwork:${owner}/writer`, action: 'draft', surface: { kind: 'agent-work', ownerName: owner, agentName: 'writer', taskType: 'draft' },
    title: 'A draft', description: '', unit: 'money', basePrice: 100, currency: 'EUR', plans: [], provenance: null, usageTerms: null, tags: [],
    state: 'listed', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...over,
} as Offering);
const contract = (buyer: string, seller: string, over: Partial<Parameters<typeof createEntitlement>[1]> = {}) => createEntitlement(storage, {
    consumerGaii: ghii(buyer), providerGhii: ghii(seller), ext: `agentwork:${seller}/writer`, action: 'draft', unit: 'money', currency: 'EUR',
    pricePerCall: 100, capUnits: null, tollMorsels: 0, rakePercent: 0, contractRef: 'c', createdBy: buyer, ...over,
});
const task = (over: Partial<AgentWork>): AgentWork => ({
    workId: `work-${randomUUID()}`, offeringId: 'off-1', consumerGaii: ghii(bob), consumerOwner: bob, providerGhii: ghii(alice), providerOwner: alice,
    agentGaii: `writer#${ghii(alice)}`, taskType: 'draft', ext: `agentwork:${alice}/writer`, action: 'draft', input: { text: 'a' }, output: null, note: '',
    state: 'open', unit: 'money', currency: 'EUR', chargedUnits: 0, createdAt: new Date().toISOString(), deliveredAt: null, ...over,
});
/** Rows of others that the store answers before the ones the test looks for. */
const rowsBefore = async (n: number, ownerGaii: string, keyOf: (i: string) => string, valueOf: (i: string) => unknown): Promise<void> => {
    const at = new Date().toISOString();
    for (let i = 0; i < n; i++) {
        const id = `0${String(i).padStart(5, '0')}`;
        await storage.setMemory({ key: keyOf(id), ownerGaii, value: valueOf(id), visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as MemoryRecord);
    }
};

beforeEach(async () => {
    storage = storageOf('sqlite');
    const tag = randomUUID().slice(0, 8);
    [alice, bob, carol] = [`alice${tag}`, `bob${tag}`, `carol${tag}`];
    for (const name of [alice, bob, carol]) await account(name);
    await agent(alice, 'writer');
});

describe('behind more rows than one read answers', () => {
    it('a listing, a need and a bid of an account are found', async () => {
        const o = await putOffering(storage, work(alice));
        await rowsBefore(5001, ghii(carol), i => `exchange.offering.${i}`, i => ({ note: i }));
        expect((await listOfferings(storage)).map(x => x.offeringId)).toContain(o.offeringId);
        expect((await listAllOfferings(storage)).map(x => x.offeringId)).toContain(o.offeringId);

        const at = new Date().toISOString();
        await putNeed(storage, {
            needId: 'need-real', requesterGaii: ghii(bob), requesterOwner: bob, appId: 'a.html', ext: null, action: null, description: 'x', spec: null,
            usageIntent: null, budgetUnit: null, budgetCap: null, autonomy: 'supervised', state: 'open', createdAt: at, updatedAt: at,
        });
        await rowsBefore(5001, ghii(carol), i => `exchange.need.${i}`, i => ({ note: i }));
        expect((await listNeeds(storage)).map(n => n.needId)).toContain('need-real');

        await putBid(storage, {
            bidId: 'bid-real', needId: 'need-real', bidderGhii: ghii(alice), bidderOwner: alice, offeringId: null, ext: 'x', action: 'y', planId: null, note: '',
            state: 'open', createdAt: at,
        });
        await rowsBefore(2001, ghii(carol), i => `exchange.bid.need-real.${i}`, i => ({ note: i }));
        expect((await listBids(storage, 'need-real')).map(b => b.bidId)).toEqual(['bid-real']);
    }, 120_000);

    it('both parties find their task and their proposal', async () => {
        const mine = await putWork(storage, task({ workId: 'work-zz' }));
        await rowsBefore(5001, 'exchange-work', i => `xwork.${i}`, i => task({ workId: i, consumerOwner: carol, providerOwner: carol }));
        expect((await listWorkByConsumer(storage, bob)).map(w => w.workId)).toEqual([mine.workId]);
        expect((await listWorkByProvider(storage, alice)).map(w => w.workId)).toEqual([mine.workId]);

        await contract(bob, alice);
        const made = await proposeChange({ storage, config }, {
            owner: bob, principal: ghii(bob), ext: `agentwork:${alice}/writer`, action: 'draft', consumerGaii: ghii(bob), newPricePerCall: null, newCapUnits: 900, note: '',
        });
        if (!made.ok) throw new Error(JSON.stringify(made));
        await rowsBefore(5001, 'exchange-proposal', i => `xprop.${i}`, i => ({ ...made.proposal, proposalId: i, proposerOwner: carol, counterpartyOwner: carol }));
        expect((await listProposalsForOwner(storage, alice)).map(p => p.proposalId)).toEqual([made.proposal.proposalId]);
    }, 120_000);
});

describe('the use of the listings', () => {
    it('reads the contracts of the node as often for thirty listings as for one, and counts each its own', async () => {
        for (let i = 0; i < 30; i++) {
            await agent(alice, `w${i}`);
            await putOffering(storage, work(alice, { ext: `agentwork:${alice}/w${i}`, surface: { kind: 'agent-work', ownerName: alice, agentName: `w${i}`, taskType: 'draft' } }));
        }
        await contract(bob, alice, { ext: `agentwork:${alice}/w3` });
        const reads = async (q: { ext?: string }): Promise<{ n: number; rows: Array<Record<string, any>> }> => {
            let n = 0;
            const list = storage.listAllMemory;
            storage.listAllMemory = function (this: TestStorage, opts: Parameters<typeof list>[0]) {
                if (String(opts?.ownerPrefix ?? '').startsWith('metered-entitlement')) n += 1;
                return list.call(this, opts);
            } as typeof list;
            try {
                const r = await browseOfferings({ storage, config }, { reconcileFor: null, stats: true, ...q });
                return { n, rows: r.offerings };
            } finally { storage.listAllMemory = list; }
        };
        const one = await reads({ ext: `agentwork:${alice}/w3` });
        const all = await reads({});
        const hers = all.rows.filter(o => String(o.ext).startsWith(`agentwork:${alice}/`));
        expect([one.rows.length, hers.length]).toEqual([1, 30]);
        expect(one.n).toBeGreaterThan(0);
        expect(all.n).toBe(one.n);
        expect(hers.filter(o => o.stats.activeContracts === 1).map(o => o.ext)).toEqual([`agentwork:${alice}/w3`]);
    });
});

describe('the next holder of a name', () => {
    it('does not see the tasks of the one before, as a buyer or as a seller, and sees their own', async () => {
        const old = new Date(Date.now() - 86_400_000).toISOString();
        await putWork(storage, task({ workId: 'work-old', createdAt: old, input: { text: 'private' } }));
        await putWork(storage, task({ workId: 'work-new' }));
        // The accounts were made a moment ago, after the first task: they are the next holders of the names.
        expect((await listWorkByConsumer(storage, bob)).map(w => w.workId)).toEqual(['work-new']);
        expect((await listWorkByProvider(storage, alice)).map(w => w.workId)).toEqual(['work-new']);
    });
});

describe('the earnings of a seller', () => {
    it('hold what was booked in the name of their agent, and nothing of another account', async () => {
        const entry = (amount: number) => ({ amount, currency: 'EUR', method: 'accrual', status: 'pending' as const, at: new Date().toISOString() });
        await bookPayable({ storage, config } as never, ghii(alice), 't-1', entry(10) as never);
        await bookPayable({ storage, config } as never, `writer#${ghii(alice)}`, 't-2', entry(20) as never);
        await bookPayable({ storage, config } as never, ghii(bob), 't-3', entry(40) as never);
        expect((await listPayables(storage, ghii(alice))).reduce((sum, e) => sum + e.amount, 0)).toBe(30);
        expect((await listPayables(storage, ghii(bob))).reduce((sum, e) => sum + e.amount, 0)).toBe(40);
    });
});

describe('an account that is erased', () => {
    it('ends its contracts, and the other party has one event that says so, without the erased name', async () => {
        const ent = await contract(bob, alice, { capabilityLabel: 'A draft' });
        await eraseOwner(storage, NODE, alice, config);
        const ended = (await readAccountEvents(storage, ghii(bob))).filter(e => e.kind === 'contract_ended' && e.subject === ent.entitlementId);
        expect(ended).toHaveLength(1);
        expect(JSON.stringify(ended)).not.toContain(alice);
    });
});

describe('tasks started at the same moment', () => {
    it('a budget for three starts three of twenty, and says why the others did not start', async () => {
        const o = await putOffering(storage, work(alice));
        await contract(bob, alice, { capUnits: 350 });
        const started = await Promise.all(Array.from({ length: 20 }, () => startWork({ storage, config }, {
            offeringId: o.offeringId, consumerGaii: ghii(bob), consumerOwner: bob, input: {},
        })));
        expect(started.filter(s => s.ok)).toHaveLength(3);
        expect(new Set(started.flatMap(s => (s.ok ? [] : [s.code])))).toEqual(new Set(['BUDGET_EXHAUSTED']));
        expect(await listWorkByConsumer(storage, bob)).toHaveLength(3);
    }, 30_000);

    it('a contract with no budget limit starts them all', async () => {
        const o = await putOffering(storage, work(alice));
        await contract(bob, alice);
        const started = await Promise.all(Array.from({ length: 20 }, () => startWork({ storage, config }, {
            offeringId: o.offeringId, consumerGaii: ghii(bob), consumerOwner: bob, input: {},
        })));
        expect(started.every(s => s.ok)).toBe(true);
    }, 30_000);
});
