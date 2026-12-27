/**
 * @file test/unit/commerce-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A revenue split and a booking stay with the person they were made for. After an account
 *   erasure the next holder of the name has no split, no share, no debt and no booking of the erased
 *   person, and the other party keeps their books under the erasure's pseudonym. The records erasures from
 *   before 2026-12-23 left are settled once at start, on evidence only. Runs on SQLite, and on PostgreSQL
 *   where DATABASE_URL is set.
 * @structure the erased seller · the erased beneficiary · other people's bookings · older erasures · use kept
 * @usage cd aimeat && pnpm exec vitest run test/unit/commerce-erasure.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A split and a plan that name two erased people (security review portion 77).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, F-f6de789c9a, F-a96b89f7f4).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { bookBeneficiaryShares, listBeneficiaryEntries, listBeneficiaryObligations } from '../../src/commerce/beneficiary-book.js';
import { computeSplit, listSplitsByProvider, putSplit, readSplit } from '../../src/commerce/beneficiary-split.js';
import { settleCommerceOfOlderErasuresOnce } from '../../src/commerce/commerce-erasure.js';
import { PLANS_KEY } from '../../src/commerce/subscriptions.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { appendRequest } from '../../src/services/compliance-record/docs.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('commerce-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const LONG_AGO = '2026-01-01T00:00:00.000Z';
const COORD = { ext: 'paidext', action: 'run' };

describe.each(names)('revenue splits and bookings after an account erasure [%s]', (provider) => {
  let storage: Storage;
  let config: AimeatConfig;
  let node = '', alice = '', bob = '', carol = '';
  const at = (name: string) => `${name}@${node}`;
  const pause = () => new Promise(r => setTimeout(r, 15));

  const account = async (name: string, createdAt = new Date().toISOString()): Promise<void> => {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt });
    await storage.createGHII({ username: name, nodeId: node, ghii: at(name), displayName: name, verificationLevel: 0, ownerName: name, createdAt, updatedAt: createdAt } as never);
  };
  const erase = async (name: string) => { const out = await eraseOwner(storage, node, name, config); expect(out.nameReservedFor).toBeUndefined(); return out; };
  /** The account goes without the erasure's steps: what an erasure from before this change left. */
  const goneBefore = async (name: string) => { await storage.deleteGHII(at(name)); await storage.deleteOwner(name); };
  const book = (seller: string, to: string, code: string) => bookBeneficiaryShares(storage, {
    lines: [{ ghii: at(to), amount: 4_000_000, weight: 1, kind: 'static', note: '' }], trackingCode: code, fromGhii: at(seller), buyerGhii: at(carol), currency: 'EUR',
  });
  const record = (owner: string, key: string, value: Record<string, unknown>) => storage.setMemory({
    key, ownerGaii: owner, value, visibility: 'private', tags: ['commerce'], ttlHours: null, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });
  const notices = async (name: string) => (await storage.listMemory(at(name), { prefix: 'notif.' }))
    .map(r => r.value as { type: string }).filter(n => n.type === 'revenue_split_changed');

  beforeEach(async () => {
    storage = await storageOf(provider);
    const tag = randomUUID().slice(0, 8);
    node = `ce-${tag}`; alice = `alice${tag}`; bob = `bob${tag}`; carol = `carol${tag}`;
    config = { nodeId: node, baseUrl: 'https://node.test' } as AimeatConfig;
    for (const name of [alice, bob, carol]) await account(name, LONG_AGO);
  });

  it('the split of an erased seller does not divide the revenue of the next holder of the name', async () => {
    await putSplit(storage, { providerGhii: at(alice), ...COORD, poolPercent: 40, beneficiaries: [{ ghii: at(bob), weight: 1, note: '' }], createdBy: at(alice) });
    await erase(alice);
    await account(alice);
    expect(await readSplit(storage, at(alice), COORD.ext, COORD.action)).toBeNull();
    expect(await listSplitsByProvider(storage, at(alice))).toEqual([]);
  });

  it('an erased beneficiary leaves the splits of others, the others share, and each seller is told once', async () => {
    await putSplit(storage, { providerGhii: at(alice), ...COORD, capabilityLabel: 'Song search', poolPercent: 40, createdBy: at(alice),
      beneficiaries: [{ ghii: at(bob), weight: 1, note: '' }, { ghii: at(carol), weight: 1, note: '' }] });
    await putSplit(storage, { providerGhii: at(alice), ext: 'chain', action: 'run', mode: 'roles', createdBy: at(alice),
      roles: [{ role: 'performer', percent: 10, ghii: at(bob), note: '' }, { role: 'label', percent: 5, ghii: at(carol), note: '' }] });
    await erase(bob);
    await account(bob);

    const pool = (await readSplit(storage, at(alice), COORD.ext, COORD.action))!;
    expect(computeSplit(1000, pool).lines.map(l => [l.ghii, l.amount])).toEqual([[at(carol), 400]]);
    const chain = (await readSplit(storage, at(alice), 'chain', 'run'))!;
    expect(chain.roles.map(r => [r.role, r.ghii])).toEqual([['performer', null], ['label', at(carol)]]);
    expect(computeSplit(1000, chain).providerNet).toBe(950);
    const told = await notices(alice);
    expect(told).toHaveLength(2);
    expect(JSON.stringify(told)).not.toContain(bob);
  });

  it('a share booked to an erased person stays in the seller\'s books, and is not the next holder\'s', async () => {
    await book(alice, bob, 'pi_one');
    await erase(bob);
    await account(bob);
    expect(await listBeneficiaryEntries(storage, at(bob))).toEqual([]);
    const owed = await listBeneficiaryObligations(storage, at(alice));
    expect(owed).toHaveLength(1);
    expect(owed[0]).toMatchObject({ trackingCode: 'pi_one', amount: 4_000_000, status: 'accrued' });
    expect(owed[0]!.beneficiaryGhii).toMatch(/^erased:/);
  });

  it('what an erased seller owed is not the debt of the next holder of the name', async () => {
    await book(alice, bob, 'pi_two');
    await erase(alice);
    await account(alice);
    expect(await listBeneficiaryObligations(storage, at(alice))).toEqual([]);
    const [mine] = await listBeneficiaryEntries(storage, at(bob));
    expect(mine).toMatchObject({ amount: 4_000_000, status: 'accrued' });
    expect(mine!.fromGhii).toMatch(/^erased:/);
  });

  it('the bookings other accounts and the operator keep name the pseudonym, and nothing else in them changes', async () => {
    const agent = `helper#${at(bob)}`;
    const sale = { id: 's1', buyerGhii: at(bob), buyerIdentity: agent, buyerOwner: bob, sellerGhii: at(alice), total: 5, note: `sold to ${bob}s friend`, items: [{ buyer: at(bob), other: `x${at(bob)}` }] };
    const kept = ['commerce.order.s1', 'commerce.hold-in.s1', 'commerce.undelivered.s1', 'commerce.possible.s1', 'commerce.payable.s1'];
    for (const key of kept) await record(at(alice), key, sale);
    await record(`system@${node}`, 'commerce.platform-fee.s1', { buyerGhii: at(bob), sellerGhii: at(alice), fee: 1 });
    // A record of alice's own that only looks alike is not a booking and stays as she wrote it.
    await record(at(alice), 'notes.friends', { friend: at(bob) });
    await erase(bob);

    for (const key of kept) {
      const v = (await storage.getMemory(at(alice), key))!.value as typeof sale;
      expect(v.buyerGhii).toMatch(/^erased:/);
      expect(v).toEqual({ ...sale, buyerGhii: v.buyerGhii, buyerIdentity: v.buyerGhii, buyerOwner: v.buyerGhii, items: [{ buyer: v.buyerGhii, other: `x${at(bob)}` }] });
    }
    const fee = (await storage.getMemory(`system@${node}`, 'commerce.platform-fee.s1'))!.value as Record<string, unknown>;
    expect(fee).toMatchObject({ sellerGhii: at(alice), fee: 1 });
    expect(fee.buyerGhii).toMatch(/^erased:/);
    expect((await storage.getMemory(at(alice), 'notes.friends'))!.value).toEqual({ friend: at(bob) });
  });

  it('older erasures: what they left is settled once at start, and the present holder\'s own is untouched', async () => {
    // bob's erasure is in the node's list; alice's is not, and her name was registered again.
    await putSplit(storage, { providerGhii: at(carol), ...COORD, poolPercent: 40, createdBy: at(carol),
      beneficiaries: [{ ghii: at(bob), weight: 1, note: '' }, { ghii: at(alice), weight: 1, note: '' }] });
    await putSplit(storage, { providerGhii: at(alice), ...COORD, poolPercent: 40, dynamic: true, createdBy: at(alice) });
    await book(alice, carol, 'pi_old');
    await pause();
    await goneBefore(bob); await goneBefore(alice);
    const now = new Date().toISOString();
    await appendRequest(storage, node, { kind: 'node' }, { kind: 'erasure', subject: bob, receivedAt: now, status: 'done', closedAt: now, channel: 'node', auto: true });
    await pause();
    await account(alice); await account(bob);
    await putSplit(storage, { providerGhii: at(alice), ext: 'new', action: 'run', poolPercent: 10, createdBy: at(alice), beneficiaries: [{ ghii: at(bob), weight: 1, note: '' }] });
    await book(alice, bob, 'pi_new');

    expect(await settleCommerceOfOlderErasuresOnce(storage, config)).toMatchObject({ erasures: 1, splits: 1, left: 1 });

    // The earlier alice's split and debt are not the present alice's; her own are.
    expect((await listSplitsByProvider(storage, at(alice))).map(s => s.ext)).toEqual(['new']);
    expect((await listBeneficiaryObligations(storage, at(alice))).map(o => o.trackingCode)).toEqual(['pi_new']);
    expect((await listBeneficiaryEntries(storage, at(carol)))[0]!.fromGhii).toMatch(/^erased:/);
    // The earlier bob left carol's split. alice's row stays: nothing shows that her row is an earlier person's.
    expect((await readSplit(storage, at(carol), COORD.ext, COORD.action))!.beneficiaries.map(b => b.ghii)).toEqual([at(alice)]);
    expect((await listSplitsByProvider(storage, at(alice)))[0]!.beneficiaries.map(b => b.ghii)).toEqual([at(bob)]);
    expect(await notices(carol)).toHaveLength(1);
    // Once: a second start does nothing.
    expect(await settleCommerceOfOlderErasuresOnce(storage, config)).toBeNull();
  });

  it('older erasures: a split and a plan that name two erased people lose both, and keep the time they were stored', async () => {
    const share = (name: string) => ({ ghii: at(name), weight: 1, note: '' });
    const shop = `ext:shop-${node}`;
    await putSplit(storage, { providerGhii: at(carol), ...COORD, poolPercent: 40, createdBy: at(carol), beneficiaries: [share(alice), share(bob), share(carol)] });
    await putSplit(storage, { providerGhii: at(carol), ext: 'chain', action: 'run', mode: 'roles', createdBy: at(carol),
      roles: [{ role: 'performer', percent: 10, ghii: at(bob), note: '' }, { role: 'label', percent: 5, ghii: at(alice), note: '' }] });
    await record(shop, PLANS_KEY, { plans: [{ id: 'p1', title: 'Monthly', beneficiaries: [share(alice), share(bob), share(carol)] }] });
    const stored = { split: (await readSplit(storage, at(carol), COORD.ext, COORD.action))!.updatedAt, plans: (await storage.getMemory(shop, PLANS_KEY))!.updatedAt };
    await pause();
    for (const name of [alice, bob]) {
      await goneBefore(name);
      const closedAt = new Date().toISOString();
      await appendRequest(storage, node, { kind: 'node' }, { kind: 'erasure', subject: name, receivedAt: closedAt, status: 'done', closedAt, channel: 'node', auto: true });
    }
    await pause();

    expect(await settleCommerceOfOlderErasuresOnce(storage, config)).toMatchObject({ erasures: 2 });

    const split = (await readSplit(storage, at(carol), COORD.ext, COORD.action))!;
    expect(split.beneficiaries.map(b => b.ghii)).toEqual([at(carol)]);
    expect((await readSplit(storage, at(carol), 'chain', 'run'))!.roles!.map(r => r.ghii)).toEqual([null, null]);
    const plans = (await storage.getMemory(shop, PLANS_KEY))!;
    expect(plans.value).toEqual({ plans: [{ id: 'p1', title: 'Monthly', beneficiaries: [share(carol)] }] });
    expect({ split: split.updatedAt, plans: plans.updatedAt }).toEqual(stored);
  });

  it('use kept: erasing one account changes nothing in the splits and books of two others', async () => {
    await putSplit(storage, { providerGhii: at(alice), ...COORD, poolPercent: 40, beneficiaries: [{ ghii: at(bob), weight: 2, note: 'n' }], createdBy: at(alice) });
    await bookBeneficiaryShares(storage, { lines: [{ ghii: at(bob), amount: 7, weight: 1, kind: 'static', note: '' }], trackingCode: 'pi_k', fromGhii: at(alice), currency: 'EUR' });
    const before = [await readSplit(storage, at(alice), COORD.ext, COORD.action), await listBeneficiaryObligations(storage, at(alice))];
    await erase(carol);
    expect([await readSplit(storage, at(alice), COORD.ext, COORD.action), await listBeneficiaryObligations(storage, at(alice))]).toEqual(before);
    expect(await notices(alice)).toEqual([]);
  });
});
