/**
 * @file test/unit/exchange-proposal-decide.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A proposal to change a contract changes the agreement it was made on and no other one, one
 *   decision ends it, and an agent without a daily purchase limit raises nothing its owner can be charged.
 *   And after an account is erased, nothing of its contracts is shown to the next holder of its name.
 *   Runs on SQLite, and on PostgreSQL where DATABASE_URL is set.
 * @structure the designed use · an earlier agreement · decisions at the same moment · who raises the
 *   spending · the next holder of a name
 * @usage cd aimeat && pnpm exec vitest run test/unit/exchange-proposal-decide.test.ts
 * @version-history
 *   2027-01-02 — A contract on pacing is renegotiated with newTollMorsels (Core PACE-11).
 *   2026-12-26 — An account that is neither party gets 404 for its decision (consumer accounts phase 3).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36: F-f979f0818b, F-f9beb1c15d, change-prover).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { setPurchaseLimit } from '../../src/commerce/agent-purchase-limit.js';
import { entitlementsOfAccount } from '../../src/services/entitlement/erasure.js';
import { listAllEntitlementsForMerge } from '../../src/services/entitlement/merge.js';
import {
    decideProposal, getProposal, listProposalsForOwner, proposeChange, proposalView, type ProposalDecision,
} from '../../src/services/exchange/proposals.js';
import {
    createEntitlement, issueGrant, listEntitlementHistoryByConsumer, listEntitlementHistoryByProvider, listEntitlementsByConsumer,
    listEntitlementsByProvider, listGrantsByProvider, pauseEntitlement, persistEntitlement, readContractForCall, readEntitlementForCall,
    revokeEntitlement, type PricingSpec,
} from '../../src/services/metered/entitlements.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('exchange-proposal-decide');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-local-001-dev';
const config = { nodeId: NODE, baseUrl: 'https://node.test', marketplaceFeeMode: 'burn', pacingTollDefault: 0, extensionMaxDebitPerCall: 100, commerceFeePercent: 0 } as unknown as AimeatConfig;
const COORD = { ext: 'paidext', action: 'run' };
const bundle = (callsRemaining: number): PricingSpec => ({ model: 'bundle', blockSize: 10, blockPrice: 50, callsRemaining });

let storage: Storage;
let alice = '', bob = '', carol = '', BUYER = '', SELLER = '', AGENT = '';

const account = async (name: string): Promise<void> => {
    const at = new Date().toISOString();
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
};
const contract = async (over: Partial<Parameters<typeof createEntitlement>[1]> = {}) => createEntitlement(storage, {
    consumerGaii: BUYER, providerGhii: SELLER, ...COORD, unit: 'money', currency: 'EUR', pricePerCall: 10, capUnits: 100, tollMorsels: 0,
    rakePercent: 0, contractRef: 'offering:off-1', createdBy: bob, carrySpend: await readContractForCall(storage, BUYER, COORD.ext, COORD.action), ...over,
});
const live = async () => (await readContractForCall(storage, BUYER, COORD.ext, COORD.action))!;
type Terms = { price?: number; cap?: number };
const propose = (owner: string, principal: string, t: Terms) => proposeChange({ storage, config }, {
    owner, principal, ...COORD, consumerGaii: BUYER, newPricePerCall: t.price ?? null, newCapUnits: t.cap ?? null, note: '',
});
const proposed = async (owner: string, principal: string, t: Terms): Promise<string> => {
    const r = await propose(owner, principal, t);
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.proposal.proposalId;
};
const decide = async (owner: string, id: string, decision: ProposalDecision, principal = `${owner}@${NODE}`) => {
    const r = await decideProposal({ storage, config }, { id, owner, principal, decision });
    return r.ok ? r.proposal.status : `${r.status} ${r.code}`;
};

describe.each(names)('on %s', (backend) => {
    beforeEach(async () => {
        storage = storageOf(backend);
        const tag = randomUUID().slice(0, 8);
        [alice, bob, carol] = [`alice${tag}`, `bob${tag}`, `carol${tag}`];
        [BUYER, SELLER, AGENT] = [`${bob}@${NODE}`, `${alice}@${NODE}`, `helper#${bob}@${NODE}`];
        for (const name of [alice, bob, carol]) await account(name);
    });

    describe('the designed use', () => {
        it('the other party accepts: the agreed terms replace the contract once, and the old one is in the history', async () => {
            const before = await contract();
            const id = await proposed(alice, SELLER, { price: 12, cap: 200 });
            expect(await decide(bob, id, 'accept')).toBe('accepted');
            const now = await live();
            expect([now.pricePerCall, now.budget.capUnits, now.budget.spentUnits, now.contractRef]).toEqual([12, 200, 0, `proposal:${id}`]);
            expect(now.entitlementId).not.toBe(before.entitlementId);
            expect((await listEntitlementHistoryByConsumer(storage, BUYER)).map(h => h.entitlementId)).toEqual([before.entitlementId]);
            expect(await decide(bob, id, 'accept')).toBe('404 NOT_FOUND');
        });

        it('a change of the cap keeps what is left of a paid block; a change of the price makes it a price per call',async () => {
            await contract({ pricing: bundle(0) });
            await persistEntitlement(storage, { ...await live(), pricing: bundle(7) });
            expect(await decide(alice, await proposed(bob, BUYER, { cap: 500 }), 'accept')).toBe('accepted');
            expect((await live()).pricing).toMatchObject({ model: 'bundle', callsRemaining: 7 });
            expect(await decide(alice, await proposed(bob, BUYER, { price: 4 }), 'accept')).toBe('accepted');
            expect((await live()).pricing).toEqual({ model: 'per_call' });
        });

        it('the same terms accepted again are the same agreement, so an open proposal still applies', async () => {
            await contract();
            const id = await proposed(alice, SELLER, { price: 12 });
            await contract({ capUnits: 150 });
            expect(await decide(bob, id, 'accept')).toBe('accepted');
            expect((await live()).pricePerCall).toBe(12);
        });

        it('a proposal made before proposals named their agreement still applies to the contract it was made on', async () => {
            const ent = await contract();
            const id = await proposed(alice, SELLER, { price: 12 });
            const older = { ...(await getProposal(storage, id))!, on: undefined, proposedBy: undefined };
            const rec = (await storage.getMemory('exchange-proposal', `xprop.${id}`))!;
            await storage.setMemory({ ...rec, value: older, version: rec.version + 1 });
            await persistEntitlement(storage, { ...ent, agreedAt: undefined });
            expect(await decide(bob, id, 'accept')).toBe('accepted');
            expect((await live()).pricePerCall).toBe(12);
        });
    });

    describe('a contract on pacing', () => {
        const pacing = { unit: 'morsels', currency: null, pricePerCall: 5, capUnits: 100, tollMorsels: 2 } as const;
        const ask = (owner: string, principal: string, terms: { newPricePerCall?: number; newTollMorsels?: number }) => proposeChange({ storage, config }, {
            owner, principal, ...COORD, consumerGaii: BUYER, newPricePerCall: null, newCapUnits: null, note: '', ...terms,
        });

        it('newTollMorsels is the whole pacing of a call: 9 on a listing that declares 2 makes the contract take 7 and 2', async () => {
            await contract(pacing);
            const r = await ask(alice, SELLER, { newTollMorsels: 9 });
            if (!r.ok) throw new Error(JSON.stringify(r));
            const shown = proposalView((await getProposal(storage, r.proposal.proposalId))!);
            expect(shown).toMatchObject({ new_toll_morsels: 9, current_terms: { unit: 'morsels', toll_morsels: 7 } });
            expect(await decide(bob, r.proposal.proposalId, 'accept')).toBe('accepted');
            expect([(await live()).pricePerCall, (await live()).tollMorsels]).toEqual([7, 2]);
        });

        it('the old name gives the same contract as before, and the proposal shows both names', async () => {
            await contract(pacing);
            const r = await ask(alice, SELLER, { newPricePerCall: 7 });
            if (!r.ok) throw new Error(JSON.stringify(r));
            expect(proposalView((await getProposal(storage, r.proposal.proposalId))!)).toMatchObject({ new_toll_morsels: 9, new_price_per_call: 7 });
            expect(await decide(bob, r.proposal.proposalId, 'accept')).toBe('accepted');
            expect((await live()).pricePerCall).toBe(7);
        });

        it('less than the listing declares is refused, and so is pacing on a contract for money; neither leaves a proposal', async () => {
            await contract(pacing);
            expect(await ask(alice, SELLER, { newTollMorsels: 1 })).toMatchObject({ ok: false, status: 400 });
            await contract();
            expect(await ask(alice, SELLER, { newTollMorsels: 9 })).toMatchObject({ ok: false, status: 400 });
            expect(await listProposalsForOwner(storage, alice)).toEqual([]);
            expect((await live()).pricePerCall).toBe(10);
        });
    });

    describe('a proposal made on an earlier agreement', () => {
        it('does not change a contract accepted anew after the first one ended, and can be declined', async () => {
            await contract();
            const id = await proposed(alice, SELLER, { price: 90, cap: 9000 });
            expect(await revokeEntitlement(storage, BUYER, COORD.ext, COORD.action)).toBe(true);
            expect(await decide(bob, id, 'accept')).toBe('409 CONTRACT_ENDED');
            await contract();
            expect(await decide(bob, id, 'accept')).toBe('409 CONTRACT_CHANGED');
            expect([(await live()).pricePerCall, (await live()).budget.capUnits]).toEqual([10, 100]);
            expect(proposalView((await getProposal(storage, id))!).status).toBe('pending');
            expect(await decide(bob, id, 'decline')).toBe('declined');
        });

        it('does not change a contract with another seller, other terms, or terms another proposal changed', async () => {
            await contract();
            const first = await proposed(alice, SELLER, { price: 90 });
            const second = await proposed(alice, SELLER, { cap: 9000 });
            expect(await decide(bob, first, 'accept')).toBe('accepted');
            expect(await decide(bob, second, 'accept')).toBe('409 CONTRACT_CHANGED');
            const third = await proposed(alice, SELLER, { cap: 9000 });
            await contract({ providerGhii: `${carol}@${NODE}` });
            expect(await decide(bob, third, 'accept')).toBe('409 CONTRACT_CHANGED');
            const now = await live();
            expect([now.providerGhii, now.budget.capUnits]).toEqual([`${carol}@${NODE}`, 100]);
        });
    });

    describe('decisions at the same moment', () => {
        it('two acceptances: one counts and the contract is replaced once', async () => {
            await contract();
            const id = await proposed(alice, SELLER, { price: 12 });
            const answers = await Promise.all([1, 2, 3].map(() => decide(bob, id, 'accept')));
            expect(answers.sort()).toEqual(['404 NOT_FOUND', '404 NOT_FOUND', 'accepted']);
            expect(await listEntitlementHistoryByConsumer(storage, BUYER)).toHaveLength(1);
        });

        it('an acceptance beside a withdrawal: the contract and the proposal say the same thing', async () => {
            await contract();
            const id = await proposed(alice, SELLER, { price: 12 });
            const [accepted, withdrawn] = await Promise.all([decide(bob, id, 'accept'), decide(alice, id, 'withdraw')]);
            const status = (await getProposal(storage, id))!.status;
            expect([[accepted, withdrawn], status, (await live()).pricePerCall]).toEqual(accepted === 'accepted'
                ? [['accepted', '404 NOT_FOUND'], 'accepted', 12]
                : [['404 NOT_FOUND', 'withdrawn'], 'withdrawn', 10]);
        });

        it('an acceptance that stopped halfway: finished by the next one, and not declined when its terms are in effect', async () => {
            await contract();
            const stopped = async (id: string) => {
                const rec = (await storage.getMemory('exchange-proposal', `xprop.${id}`))!;
                await storage.setMemory({ ...rec, value: { ...rec.value as object, status: 'accepting', acceptingAt: '2026-12-01T00:00:00.000Z' }, version: rec.version + 1 });
            };
            const before = await proposed(alice, SELLER, { price: 12 });
            await stopped(before);
            expect(await decide(bob, before, 'accept')).toBe('accepted');
            await stopped(before);
            expect(await decide(bob, before, 'decline')).toBe('404 NOT_FOUND');
            expect((await getProposal(storage, before))!.status).toBe('accepted');
            expect((await live()).pricePerCall).toBe(12);
        });

        it('only the parties decide, each their own part', async () => {
            await contract();
            const id = await proposed(alice, SELLER, { price: 12 });
            expect(await decide(alice, id, 'accept')).toBe('403 FORBIDDEN');
            expect(await decide(bob, id, 'withdraw')).toBe('403 FORBIDDEN');
            // To an account that is neither party it is a proposal nobody made.
            expect(await decide(carol, id, 'decline')).toBe('404 NOT_FOUND');
            const stranger = await propose(carol, `${carol}@${NODE}`, { price: 1 });
            expect(stranger).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND', message: 'No such contract' });
            expect((await live()).pricePerCall).toBe(10);
        });
    });

    describe('an agent raises what its owner can be charged', () => {
        const NO_LIMIT = { ok: false, status: 403, code: 'PURCHASE_LIMIT_NOT_SET' };

        it('without a daily limit it proposes and accepts no higher cap and no higher price', async () => {
            await contract();
            expect(await propose(bob, AGENT, { cap: 9000 })).toMatchObject(NO_LIMIT);
            expect(await propose(bob, AGENT, { price: 40 })).toMatchObject(NO_LIMIT);
            const id = await proposed(alice, SELLER, { cap: 9000 });
            expect(await decide(bob, id, 'accept', AGENT)).toBe('403 PURCHASE_LIMIT_NOT_SET');
            expect((await live()).budget.capUnits).toBe(100);
            // The owner accepts the same proposal in person, as the refusal says.
            expect(await decide(bob, id, 'accept')).toBe('accepted');
            expect([(await live()).budget.capUnits, (await live()).consumerGaii]).toEqual([9000, BUYER]);
        });

        it('without a daily limit it accepts a lower price and a lower cap, and what the cap counted stays counted', async () => {
            await contract();
            await persistEntitlement(storage, { ...await live(), budget: { capUnits: 100, spentUnits: 60, calls: 6 } });
            expect(await decide(bob, await proposed(alice, SELLER, { price: 5 }), 'accept', AGENT)).toBe('accepted');
            expect((await live()).budget).toEqual({ capUnits: 100, spentUnits: 60, calls: 6 });
            expect(await decide(alice, await proposed(bob, AGENT, { cap: 80 }), 'accept')).toBe('accepted');
            const now = await live();
            expect([now.budget, now.consumerGaii]).toEqual([{ capUnits: 80, spentUnits: 60, calls: 6 }, BUYER]);
        });

        it('with a daily limit it raises the cap, and the contract is held to its limit from then on', async () => {
            await contract();
            await setPurchaseLimit(storage, BUYER, AGENT, 'EUR', 1000);
            expect(await decide(alice, await proposed(bob, AGENT, { cap: 9000 }), 'accept')).toBe('accepted');
            expect([(await live()).budget.capUnits, (await live()).consumerGaii]).toEqual([9000, AGENT]);
        });

        it('a contract paced in morsels asks no limit', async () => {
            await contract({ unit: 'morsels', currency: null });
            expect(await decide(alice, await proposed(bob, AGENT, { cap: 9000 }), 'accept')).toBe('accepted');
            expect((await live()).budget.capUnits).toBe(9000);
        });

        it('the consumer\'s pause stands when the provider accepts', async () => {
            await contract();
            const id = await proposed(bob, BUYER, { cap: 200 });
            expect(await pauseEntitlement(storage, BUYER, COORD.ext, COORD.action)).toBe(true);
            expect(await decide(alice, id, 'accept')).toBe('accepted');
            expect((await live()).state).toBe('paused');
        });
    });

    describe('the next holder of an erased account\'s name', () => {
        for (const who of ['buyer', 'seller'] as const) {
            it(`a new account of the ${who}'s name sees and gets nothing of the earlier one's contracts`, async () => {
                await contract();
                await decide(bob, await proposed(alice, SELLER, { cap: 200 }), 'accept');
                const open = await proposed(who === 'buyer' ? alice : bob, who === 'buyer' ? SELLER : BUYER, { cap: 300 });
                await issueGrant(storage, { consumerGaii: BUYER, providerGhii: SELLER, ...COORD, unit: 'money', currency: 'EUR', listPricePerCall: 10, grantedBy: alice });
                expect((await readEntitlementForCall(storage, BUYER, COORD.ext, COORD.action))?.grant).toBeTruthy();
                const name = who === 'buyer' ? bob : alice;
                const id = `${name}@${NODE}`;
                await eraseOwner(storage, NODE, name, config);
                // The next holder signs up after the erasure, at a later moment of the clock.
                await new Promise(r => { setTimeout(r, 5); });
                await account(name);

                expect(await readEntitlementForCall(storage, BUYER, COORD.ext, COORD.action)).toBeNull();
                expect(await listEntitlementsByConsumer(storage, id)).toEqual([]);
                expect(await listEntitlementsByProvider(storage, id)).toEqual([]);
                expect(await listGrantsByProvider(storage, id)).toEqual([]);
                expect(await listEntitlementHistoryByConsumer(storage, id)).toEqual([]);
                expect(await listEntitlementHistoryByProvider(storage, id)).toEqual([]);
                expect(await entitlementsOfAccount(storage, id)).toEqual([]);
                expect((await listAllEntitlementsForMerge(storage)).filter(r => r.value.consumerGaii === BUYER)).toEqual([]);
                expect(await listProposalsForOwner(storage, name)).toEqual([]);
                expect(await decide(name, open, 'accept')).toBe('404 NOT_FOUND');
            });
        }

        it('a contract the buyer ended before the erasure leaves its paid block with the erased account', async () => {
            await contract({ pricing: bundle(0) });
            await persistEntitlement(storage, { ...await live(), pricing: bundle(7) });
            expect(await revokeEntitlement(storage, BUYER, COORD.ext, COORD.action)).toBe(true);
            await eraseOwner(storage, NODE, alice, config);
            await new Promise(r => { setTimeout(r, 5); });
            await account(alice);
            expect((await contract({ pricing: bundle(0) })).pricing).toMatchObject({ model: 'bundle', callsRemaining: 0 });
        });
    });
});
