/**
 * @file test/unit/exchange-contract-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules of an EXCHANGE contract that need a clock, a stored name or a count a request cannot
 *   set up: how many tasks a budget pays for, what is left of a paid period or block, the end of a contract by
 *   its short extension name and after its paid period, a bid of a seller who does not hold the extension any
 *   more, the open tasks of one buyer, and the notices one account sends to another in an hour.
 * @structure tasksFit · paidLeft · the end of a contract · the end with the paid term · a bid · open tasks · notices
 * @usage cd aimeat && pnpm exec vitest run test/unit/exchange-contract-rules.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — The seller ends a contract with its paid term.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36: C3, F-f3ab27aead, F-473031f060, F-0a86fbf23e).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../src/config.js';
import type { ExtensionRecord } from '../../src/storage/interface.js';
import { acceptBid } from '../../src/services/exchange/accept-bid.js';
import { endContractAsSeller, switchContractOff, type ContractEndWhen } from '../../src/services/exchange/contract-end.js';
import { getNeed } from '../../src/services/exchange/market.js';
import { placeBid, postNeed } from '../../src/services/exchange/need-bid.js';
import { NOTICE_LIMIT, sendExchangeNotice } from '../../src/services/exchange/notice.js';
import { decideProposal, proposeChange } from '../../src/services/exchange/proposals.js';
import { putWork } from '../../src/services/exchange/work.js';
import { OPEN_WORK_MAX, takeOpenPlace } from '../../src/services/exchange/internal/work-open.js';
import {
    commitSpend, createEntitlement, listEntitlementsByConsumer, persistEntitlement, readContractForCall, refundSpend, reserveSpend,
    type MeteredEntitlement, type PricingSpec,
} from '../../src/services/metered/entitlements.js';
import { checkCall, paidLeft, tasksFit } from '../../src/services/metered/meter.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';

const { storageOf } = twoProviders(['sqlite']);
const NODE = 'aimeat-local-001-dev';
const config = { nodeId: NODE, baseUrl: 'https://node.test', marketplaceFeeMode: 'burn', pacingTollDefault: 0, commerceFeePercent: 0, burnRate: 0 } as unknown as AimeatConfig;
const NOW = Date.now();
const at = (ms: number) => new Date(ms).toISOString();

let storage: TestStorage;
let alice = '', bob = '', carol = '', EXT = '';
const ghii = (name: string) => `${name}@${NODE}`;
const month = (validUntil: string): PricingSpec => ({
    model: 'subscription', periodSeconds: 2_592_000, periodPrice: 900, callsPerWindow: 5, windowSeconds: 3600, validUntil, windowStart: at(0), windowCount: 0,
});
const block = (callsRemaining: number): PricingSpec => ({ model: 'bundle', blockSize: 10, blockPrice: 50, callsRemaining });

const account = async (name: string): Promise<void> => {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at(NOW - 1000) });
    await storage.createGHII({ username: name, nodeId: NODE, ghii: ghii(name), displayName: name, verificationLevel: 0, ownerName: name, createdAt: at(NOW - 1000), updatedAt: at(NOW) } as never);
};
const extension = (name: string, owner: string) => storage.createExtension({
    name, version: '1.0.0', description: 'rain', author: owner, status: 'active', requiredApis: [],
    actions: [{ id: 'run', method: 'POST', path: '/run', script: 's', commercial: { payMoney: { amount: 100, currency: 'EUR' } } }],
    config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
    installedBy: owner, installedAt: at(NOW),
} as unknown as ExtensionRecord);
const contract = async (over: Partial<Parameters<typeof createEntitlement>[1]> = {}): Promise<MeteredEntitlement> => createEntitlement(storage, {
    consumerGaii: ghii(bob), providerGhii: ghii(alice), ext: EXT, action: 'run', unit: 'money', currency: 'EUR', pricePerCall: 100, capUnits: null,
    tollMorsels: 0, rakePercent: 0, contractRef: 'c', createdBy: bob, ...over,
});
const live = async () => (await readContractForCall(storage, ghii(bob), EXT, 'run'))!;
const end = (over: Partial<{ owner: string; consumer: string; ext: string; when: ContractEndWhen }> = {}) =>
    endContractAsSeller({ storage, config }, { owner: alice, consumer: bob, ext: EXT, action: 'run', ...over });

beforeEach(async () => {
    storage = storageOf('sqlite');
    const tag = randomUUID().slice(0, 8);
    [alice, bob, carol] = [`alice${tag}`, `bob${tag}`, `carol${tag}`];
    for (const name of [alice, bob, carol]) await account(name);
    EXT = `${alice}/rain${tag}`;
    await extension(EXT, alice);
});

describe('how many tasks a budget pays for', () => {
    it('a price per task: as many as fit, and the refusal of the next is the budget', async () => {
        const ent = await contract({ capUnits: 300 });
        expect([1, 2, 3, 4].map(n => tasksFit(ent, n, NOW).refusal)).toEqual([null, null, null, 'budget']);
        expect(tasksFit({ ...ent, budget: { ...ent.budget, spentUnits: 250 } }, 1, NOW).refusal).toBe('budget');
        expect(tasksFit({ ...ent, state: 'exhausted', budget: { ...ent.budget, spentUnits: 300 } }, 1, NOW).refusal).toBe('budget');
        expect(tasksFit({ ...ent, state: 'paused' }, 1, NOW).refusal).toBe('inactive');
    });

    it('a period is paid once however many tasks it holds, and a block pays its tasks', async () => {
        const ent = await contract({ capUnits: 900 });
        expect(tasksFit({ ...ent, pricing: month(at(0)) }, 1, NOW)).toEqual({ refusal: null, charge: 900 });
        expect(tasksFit({ ...ent, pricing: month(at(0)) }, 40, NOW)).toEqual({ refusal: null, charge: 0 });
        const small = { ...ent, pricing: block(0), budget: { ...ent.budget, capUnits: 50 } };
        expect([10, 11].map(n => tasksFit(small, n, NOW).refusal)).toEqual([null, 'budget']);
    });
});

describe('what is left of what a buyer paid', () => {
    it('is the calls of a block or the end of a period, and nothing for a price per call, a free plan or an ended period', async () => {
        const ent = await contract();
        const until = at(NOW + 86_400_000);
        expect(paidLeft({ ...ent, pricing: block(4) }, NOW)).toEqual({ model: 'bundle', callsRemaining: 4 });
        expect(paidLeft({ ...ent, pricing: month(until) }, NOW)).toEqual({ model: 'subscription', validUntil: until });
        for (const e of [ent, { ...ent, pricing: block(0) }, { ...ent, pricing: month(at(NOW - 1000)) }, { ...ent, unit: 'morsels' as const, pricing: block(4) }]) {
            expect(paidLeft(e, NOW)).toBeNull();
        }
    });
});

describe('the end of a contract', () => {
    it('by the buyer with the short name of the extension, as it was accepted', async () => {
        await contract();
        const off = await switchContractOff(storage, { consumerGaii: ghii(bob), owner: bob, ext: EXT.split('/')[1], action: 'run', mode: 'pause' });
        expect(off).toMatchObject({ ok: true, ext: EXT, applied: true });
        expect((await live()).state).toBe('paused');
        const other = await switchContractOff(storage, { consumerGaii: ghii(carol), owner: carol, ext: EXT.split('/')[1], action: 'run', mode: 'revoke' });
        expect(other).toMatchObject({ ok: false, code: 'NOT_FOUND' });
        expect((await live()).state).toBe('paused');
    });

    it('by the seller: refused while a period or block is paid, and done when it has run out', async () => {
        const ent = await contract();
        for (const [pricing, details] of [[month(at(NOW + 86_400_000)), { valid_until: at(NOW + 86_400_000) }], [block(3), { calls_remaining: 3 }]] as const) {
            await persistEntitlement(storage, { ...ent, pricing });
            expect(await end()).toMatchObject({ ok: false, status: 409, code: 'CONTRACT_PAID', details });
            expect((await live()).state).toBe('active');
        }
        await persistEntitlement(storage, { ...ent, pricing: month(at(NOW - 1000)) });
        expect(await end({ ext: EXT.split('/')[1] })).toMatchObject({ ok: true, already: false });
        expect((await live()).state).toBe('revoked');
        expect(await end()).toMatchObject({ ok: true, already: true });
    });

    it('not by another account', async () => {
        await contract();
        expect(await end({ owner: carol })).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
        expect((await live()).state).toBe('active');
    });
});

describe('the seller ends a contract with its paid term', () => {
    const DAY = 86_400_000;
    const tomorrow = at(NOW + DAY);
    const paid = async (pricing: PricingSpec, over: Partial<MeteredEntitlement> = {}) => persistEntitlement(storage, { ...await contract(), pricing, ...over });
    const use = async () => {
        const r = await reserveSpend(storage, (await live())!, {});
        if (r.ok) await commitSpend(storage, r.reservation);
        return r;
    };
    const mail = async () => (await storage.listInbox(ghii(bob))).messages.map(m => JSON.stringify(m)).join('\n');

    it('a block works to its last call, opens no new one, and the contract has then ended', async () => {
        await paid(block(2));
        expect(await end({ when: 'term_ends' })).toMatchObject({ ok: true, already: false, entitlement: { state: 'active' } });
        expect(await mail()).toContain('you have 2 paid calls left');
        for (let i = 0; i < 2; i++) expect(await use()).toMatchObject({ ok: true, reservation: { charge: 0 } });
        expect((await live()).state).toBe('revoked');
        expect(await use()).toMatchObject({ ok: false, reason: 'inactive' });
        expect((await listEntitlementsByConsumer(storage, ghii(bob))).map(e => [e.state, e.budget.spentUnits])).toEqual([['revoked', 0]]);
        expect(await end()).toMatchObject({ ok: true, already: true });
        expect(await end({ when: 'keep' })).toMatchObject({ ok: false, status: 409, code: 'CONTRACT_ENDED' });
    });

    it('a month works until its date and is not renewed', async () => {
        await paid(month(tomorrow));
        await end({ when: 'term_ends' });
        expect(await mail()).toContain(`runs until ${tomorrow.slice(0, 10)} ${tomorrow.slice(11, 16)} UTC`);
        expect(await use()).toMatchObject({ ok: true, reservation: { charge: 0 } });
        const ent = await live();
        expect(checkCall(ent, NOW + DAY - 1000)).toMatchObject({ ok: true });
        expect(checkCall(ent, NOW + DAY + 1000)).toEqual({ ok: false, reason: 'inactive' });
        // The same contract with no end pays for the next month then.
        expect(checkCall({ ...ent, endsWithTerm: undefined }, NOW + DAY + 1000)).toMatchObject({ ok: true, decision: { chargeUnits: 900 } });
        await persistEntitlement(storage, { ...ent, pricing: month(at(NOW - 1000)) });
        expect((await live()).state).toBe('revoked');
    });

    it('a last call that fails gives its place back, and the buyer uses it', async () => {
        await paid(block(1));
        await end({ when: 'term_ends' });
        const last = await use();
        expect((await live()).state).toBe('revoked');
        await refundSpend(storage, last.ok ? last.reservation : null);
        expect((await live()).state).toBe('active');
        expect(await use()).toMatchObject({ ok: true });
        expect((await live()).state).toBe('revoked');
    });

    it('asked twice tells the buyer once, `now` stays refused, and `keep` takes it back', async () => {
        await paid(block(1));
        await end({ when: 'term_ends' });
        expect(await end({ when: 'term_ends' })).toMatchObject({ ok: true, already: false });
        expect((await storage.listInbox(ghii(bob))).total).toBe(1);
        const no = await end();
        expect(no).toMatchObject({ ok: false, code: 'CONTRACT_PAID', details: { calls_remaining: 1 } });
        expect(no.ok || no.message).toContain('as you asked before');
        expect(await end({ when: 'keep' })).toMatchObject({ ok: true, entitlement: { state: 'active' } });
        expect(await mail()).toContain('it goes on as before');
        expect(await end({ when: 'keep' })).toMatchObject({ ok: true });
        expect((await storage.listInbox(ghii(bob))).total).toBe(2);
        await use();
        expect(await use()).toMatchObject({ ok: true, reservation: { charge: 50 } });
    });

    it('with nothing paid left it ends at once', async () => {
        await contract();
        expect(await end({ when: 'term_ends' })).toMatchObject({ ok: true, already: false, entitlement: { state: 'revoked' } });
        expect(await mail()).toContain('ended your contract');
    });

    it('not by another account, for any `when`', async () => {
        await paid(block(3));
        for (const when of ['term_ends', 'keep'] as const) expect(await end({ owner: carol, when })).toMatchObject({ ok: false, status: 404 });
        expect((await live()).endsWithTerm).toBeUndefined();
    });

    it('the buyer who accepts the same terms again keeps the end; one who accepts after it has a new contract', async () => {
        await paid(block(1));
        const first = await live();
        await end({ when: 'term_ends' });
        const again = await contract({ capUnits: 5000, pricing: block(0), carrySpend: await live() });
        expect(again).toMatchObject({ state: 'active', pricing: { callsRemaining: 1 }, budget: { capUnits: 5000 } });
        expect(again.endsWithTerm).toBeTruthy();
        await use();
        expect((await live()).state).toBe('revoked');
        const fresh = await contract({ pricing: block(0), carrySpend: await live() });
        expect(fresh.state).toBe('active');
        expect(fresh.endsWithTerm).toBeUndefined();
        expect(fresh.agreedAt).not.toBe(first.agreedAt);
        expect(await use()).toMatchObject({ ok: true, reservation: { charge: 50 } });
    });

    it('a price the seller had offered before the end is off; one agreed after it goes on at the new price', async () => {
        await paid(block(3));
        const price = async (owner: string, n: number) => {
            const r = await proposeChange({ storage, config }, { owner, principal: ghii(owner), ext: EXT, action: 'run', consumerGaii: ghii(bob), newPricePerCall: n, newCapUnits: null, note: '' });
            if (!r.ok) throw new Error(JSON.stringify(r));
            return r.proposal.proposalId;
        };
        const accept = (owner: string, id: string) => decideProposal({ storage, config }, { id, owner, principal: ghii(owner), decision: 'accept' });
        const before = await price(alice, 80);
        await end({ when: 'term_ends' });
        expect(await accept(bob, before)).toMatchObject({ ok: false, status: 409 });
        expect((await live()).endsWithTerm).toBeTruthy();
        expect(await accept(alice, await price(bob, 90))).toMatchObject({ ok: true });
        const now = await live();
        expect([now.state, now.pricePerCall, now.endsWithTerm]).toEqual(['active', 90, undefined]);
    });

    it('the tasks an agent takes are those the block has paid for', async () => {
        await paid(block(2));
        expect(tasksFit(await live(), 3, NOW)).toEqual({ refusal: null, charge: 50 });
        await end({ when: 'term_ends' });
        const ent = await live();
        expect([1, 2, 3].map(n => tasksFit(ent, n, NOW).refusal)).toEqual([null, null, 'inactive']);
    });
});

describe('a bid', () => {
    it('of a seller who does not hold the extension any more is refused, and the need stays open for another', async () => {
        const need = await postNeed({ storage, config }, { requesterGaii: ghii(bob), requesterOwner: bob, description: 'rain', appId: 'a.html' });
        if (!need.ok) throw new Error(JSON.stringify(need));
        const bid = await placeBid({ storage }, { needId: need.need.needId, bidderGhii: ghii(alice), bidderOwner: alice, ext: EXT, action: 'run' });
        if (!bid.ok) throw new Error(JSON.stringify(bid));
        await storage.deleteExtension(EXT);
        await extension(EXT, carol);
        const take = () => acceptBid({ storage, config }, { needId: need.need.needId, bidId: bid.bid.bidId, consumerGaii: ghii(bob), owner: bob });
        expect(await take()).toMatchObject({ ok: false, status: 409, code: 'BIDDER_CHANGED' });
        expect(await readContractForCall(storage, ghii(bob), EXT, 'run')).toBeNull();
        expect((await getNeed(storage, need.need.needId))!.state).toBe('open');
        await storage.deleteExtension(EXT);
        await extension(EXT, alice);
        expect(await take()).toMatchObject({ ok: true });
        expect((await getNeed(storage, need.need.needId))!.state).toBe('matched');
    });
});

describe('the open tasks of one buyer', () => {
    it('are counted from the stored work, and a delivered one makes room', async () => {
        const slot = { consumerGaii: ghii(bob), ext: 'agentwork:x/writer', action: 'draft' };
        const store = (id: string, state: 'open' | 'delivered') => putWork(storage, {
            workId: id, offeringId: 'o', consumerGaii: ghii(bob), consumerOwner: bob, providerGhii: ghii(alice), providerOwner: alice, agentGaii: `writer#${ghii(alice)}`,
            taskType: 'draft', ext: slot.ext, action: slot.action, input: {}, output: null, note: '', state, unit: 'money', currency: 'EUR', chargedUnits: 0,
            createdAt: new Date().toISOString(), deliveredAt: null,
        });
        const full = (open: number) => Promise.resolve(open >= 3 ? `full at ${open}` : null);
        for (const id of ['a', 'b', 'c']) {
            expect(await takeOpenPlace(storage, slot, id, full)).toBeNull();
            await store(id, 'open');
        }
        expect(await takeOpenPlace(storage, slot, 'd', full)).toBe('full at 3');
        await store('b', 'delivered');
        expect(await takeOpenPlace(storage, slot, 'd', full)).toBeNull();
        expect(OPEN_WORK_MAX).toBeGreaterThanOrEqual(100);
    });
});

describe('the notices of one account to another', () => {
    it('stop at the limit of the hour, for that pair and kind only', async () => {
        const send = (to: string, kind: 'work' | 'proposal' = 'work') => sendExchangeNotice({ storage, config }, { kind, from: alice, to, subject: 's', body: 'b' });
        const got = async (to: string) => (await storage.listInbox(ghii(to))).total;
        for (let i = 0; i < NOTICE_LIMIT.max + 5; i++) await send(bob);
        expect(await got(bob)).toBe(NOTICE_LIMIT.max);
        await send(bob, 'proposal');
        await send(carol);
        expect(await got(bob)).toBe(NOTICE_LIMIT.max + 1);
        expect(await got(carol)).toBe(1);
    });
});
