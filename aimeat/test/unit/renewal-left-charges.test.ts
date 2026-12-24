/**
 * @file test/unit/renewal-left-charges.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A renewal's card charge that a stopped server left behind, and whose renewal does not come any
 *   more (src/commerce/renewal-left-charges.ts), with a Stripe that keeps books in this process: the charge
 *   goes back to the buyer, or the seller and the operator hold a record of it, and it is settled once.
 * @usage cd aimeat && pnpm exec vitest run test/unit/renewal-left-charges.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 36).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';
import type { AgentRecord } from '../../src/storage/interface.js';

const stripe = fakeStripe();
/** Runs once right after the renewal's card charge was made and before Stripe's answer arrives. */
let during: (() => Promise<void>) | null = null;
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string, init: RequestInit) => {
    const answer = await stripe.fetch(url, init);
    if (during && init.method === 'POST' && url.endsWith('/payment_intents') && String(init.body).includes('off_session')) {
      const work = during;
      during = null;
      await work();
    }
    return answer;
  },
}));

const { membershipShop, CLUB, STUDIO, MONTHLY, PRICES, DAY } = await import('../helpers/membership-shop.js');
const { ALICE, BOB, SHOP_NODE, recordOf } = await import('../helpers/checkout-fixture.js');
const { runSubscriptionRenewals, cancelSubscription } = await import('../../src/commerce/subscriptions.js');
const { membershipExt } = await import('../../src/commerce/membership-sale.js');
const { NS_RENEWAL_CHARGES } = await import('../../src/commerce/renewal-notes.js');
const { setPurchaseLimit, spentToday } = await import('../../src/commerce/agent-purchase-limit.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { during = null; stripe.reset(); shop = await membershipShop(stripe); });

const SOLD = {
  plan: { item: { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: true } }, ext: STUDIO, plan: MONTHLY, price: PRICES.plan },
  membership: { item: { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } }, ext: membershipExt(CLUB), plan: 'member', price: PRICES.member },
} as const;
type Sold = typeof SOLD[keyof typeof SOLD];

const run = (days = 0) => runSubscriptionRenewals(shop.storage, shop.config, Date.now() + days * DAY);
const keyOf = (s: Sold) => `commerce.subscription.${s.ext}.${s.plan}`;
const notes = async () => (await shop.storage.listMemory(NS_RENEWAL_CHARGES)).length;
const bell = async () => (await recordOf(shop.storage, BOB, 'notif.')).map(n => (n.i18n as { key?: string } | undefined)?.key);
const renewalCharges = () => [...stripe.intents.values()].filter(i => i.metadata.aimeat_renewal);
const refunds = () => stripe.calls.filter(c => c.path === 'refunds').length;

/** Buy it, let it end in two days, and stop the server right after the renewal's card was charged. */
async function stoppedAfterCharge(sold: Sold, over: Record<string, unknown> = {}): Promise<void> {
  await shop.buy('bob', sold.item);
  await shop.put(BOB, keyOf(sold), { ...(await shop.value(BOB, keyOf(sold)))!, active_until: new Date(Date.now() + 2 * DAY).toISOString(), ...over });
  const there = new Promise<void>(arrived => { during = () => { arrived(); return new Promise<never>(() => {}); }; });
  void run();
  await there;
  expect(renewalCharges()).toHaveLength(1);
}

describe.each(Object.entries(SOLD))('a %s whose renewal was charged when the server stopped', (_kind, sold) => {
  it('ATTACK: turned off before the next run, the charge goes back once and the buyer is told', async () => {
    await stoppedAfterCharge(sold);
    await cancelSubscription(shop.storage, BOB, sold.ext, sold.plan);
    const until = (await shop.value<{ active_until: string }>(BOB, keyOf(sold)))!.active_until;
    await run(1);
    await run(2);
    expect({ back: renewalCharges()[0]!.charge.refunded, refunds: refunds(), notes: await notes() }).toEqual({ back: true, refunds: 1, notes: 0 });
    expect((await bell()).filter(k => k === 'renewal_charge_returned')).toHaveLength(1);
    expect((await shop.value<{ active_until: string }>(BOB, keyOf(sold)))!.active_until, 'the period paid for stays').toBe(until);
  });

  it('ATTACK: the period bought by hand first, the second charge goes back and the bought period stays', async () => {
    await stoppedAfterCharge(sold);
    const byHand = await shop.buy('bob', sold.item);
    const until = (await shop.value<{ active_until: string }>(BOB, keyOf(sold)))!.active_until;
    await run(1);
    expect(renewalCharges()[0]!.charge.refunded).toBe(true);
    expect(stripe.intents.get(byHand)!.charge.refunded).toBe(false);
    expect((await shop.value<{ active_until: string }>(BOB, keyOf(sold)))!.active_until).toBe(until);
  });

  it('USE KEPT: still renewing, the next run gives the period for the same charge', async () => {
    await stoppedAfterCharge(sold);
    expect((await run(1))[0]?.result).toBe('renewed');
    await run(2);
    expect({ charges: renewalCharges().length, refunds: refunds(), notes: await notes() }).toEqual({ charges: 1, refunds: 0, notes: 0 });
  });
});

describe('a charge left behind that does not settle at once', () => {
  it('ATTACK: a refund that is refused leaves the seller\'s record and tells the buyer whom to ask', async () => {
    await stoppedAfterCharge(SOLD.plan);
    await cancelSubscription(shop.storage, BOB, STUDIO, MONTHLY);
    stripe.failures.push({ match: /refunds/, how: 'refuse', times: 5 });
    await run(1);
    await run(2);
    expect(await recordOf(shop.storage, ALICE, 'commerce.undelivered.')).toEqual([expect.objectContaining({ amount: PRICES.plan, buyer: BOB, status: 'open' })]);
    expect(await bell()).toContain('subscription_renewal_not_recorded');
    expect(await notes()).toBe(0);
  });

  it('a provider that does not answer is asked again each day, and after a week the seller has the record', async () => {
    await stoppedAfterCharge(SOLD.plan);
    await cancelSubscription(shop.storage, BOB, STUDIO, MONTHLY);
    stripe.failures.push({ match: /search/, how: 'down', times: 100 });
    for (const d of [1, 3, 7]) await run(d);
    expect({ notes: await notes(), kept: (await recordOf(shop.storage, ALICE, 'commerce.possible.')).length }).toEqual({ notes: 1, kept: 0 });
    await run(9);
    expect({ notes: await notes(), kept: (await recordOf(shop.storage, ALICE, 'commerce.possible.')).length }).toEqual({ notes: 0, kept: 1 });
  });

  it('a provider that answers later gives the money back then', async () => {
    await stoppedAfterCharge(SOLD.plan);
    await cancelSubscription(shop.storage, BOB, STUDIO, MONTHLY);
    stripe.failures.push({ match: /search/, how: 'down', times: 2 });
    for (const d of [1, 2, 3, 4]) await run(d);
    expect({ back: renewalCharges()[0]!.charge.refunded, notes: await notes() }).toEqual({ back: true, notes: 0 });
  });

  it('the plan is not offered any more: the charge goes back at the next run', async () => {
    await stoppedAfterCharge(SOLD.plan);
    await shop.put(`ext:${STUDIO}`, 'subscription.plans', { plans: [] });
    await run(1);
    expect(renewalCharges()[0]!.charge.refunded).toBe(true);
  });

  it('the buyer erased the account: the charge goes back, and nothing names or notifies them', async () => {
    await stoppedAfterCharge(SOLD.plan);
    await eraseOwner(shop.storage, SHOP_NODE, 'bob', shop.config);
    await run(1);
    expect({ back: renewalCharges()[0]!.charge.refunded, notes: await notes(), bell: await bell() }).toEqual({ back: true, notes: 0, bell: [] });
    expect(await recordOf(shop.storage, BOB, 'commerce.')).toEqual([]);
  });

  it.each([['nobody has the name', false], ['another person has the name', true]])('the seller erased the account (%s): the buyer and the operator are told once, and the new holder is not asked', async (_case, taken) => {
    await stoppedAfterCharge(SOLD.plan);
    await eraseOwner(shop.storage, SHOP_NODE, 'alice', shop.config);
    if (taken) {
      const at = new Date(Date.now() + 5).toISOString();
      await shop.storage.createOwner({ name: 'alice', displayName: 'Another Alice', publicKey: 'pk2', roles: ['owner'], createdAt: at } as never);
      await shop.storage.createGHII({ username: 'alice', nodeId: SHOP_NODE, ghii: ALICE, displayName: 'Another Alice', verificationLevel: 0, ownerName: 'alice', createdAt: at, updatedAt: at } as never);
    }
    await run(1);
    await run(2);
    expect((await bell()).filter(k => k === 'renewal_charge_seller_gone')).toHaveLength(1);
    const { messages } = await shop.storage.listInbox(`carol@${SHOP_NODE}`, { perPage: 50 });
    expect(messages.filter(m => JSON.stringify(m).includes('Possible payment to a deleted seller'))).toHaveLength(1);
    expect({ notes: await notes(), refunds: refunds() }).toEqual({ notes: 0, refunds: 0 });
    expect(await recordOf(shop.storage, ALICE, 'commerce.')).toEqual([]);
  });

  it('two runs at the same moment return it once', async () => {
    await stoppedAfterCharge(SOLD.plan);
    await cancelSubscription(shop.storage, BOB, STUDIO, MONTHLY);
    await Promise.all([run(1), run(1), run(1)]);
    expect({ refunds: refunds(), told: (await bell()).filter(k => k === 'renewal_charge_returned').length }).toEqual({ refunds: 1, told: 1 });
  });
});

describe('an agent\'s renewal', () => {
  const HELPER = `helper#${BOB}`;
  const spent = async () => (await spentToday(shop.storage, BOB))[HELPER]?.EUR ?? 0;
  beforeEach(async () => {
    const made = new Date(Date.now() - 50_000).toISOString();
    await shop.storage.createAgent({
      name: 'helper', owner: 'bob', gaii: HELPER, capabilities: [], defaultScopes: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: made, lastSeen: made,
    } as AgentRecord);
    await setPurchaseLimit(shop.storage, BOB, HELPER, 'EUR', PRICES.plan);
  });
  const boughtByAgent = () => ({ bought_by: HELPER, bought_at: new Date().toISOString() });

  it('a refused charge leaves no note, and the agent\'s day has its count back', async () => {
    await shop.buy('bob', SOLD.plan.item);
    const rec = (await shop.value<{ kept_payment: Record<string, unknown> }>(BOB, keyOf(SOLD.plan)))!;
    await shop.put(BOB, keyOf(SOLD.plan), {
      ...rec, ...boughtByAgent(), active_until: new Date(Date.now() + 2 * DAY).toISOString(), kept_payment: { ...rec.kept_payment, payment_method: 'pm_declined' },
    });
    expect((await run())[0]).toMatchObject({ result: 'failed', detail: expect.stringContaining('declined') });
    expect({ notes: await notes(), charges: renewalCharges().length, spent: await spent() }).toEqual({ notes: 0, charges: 0, spent: 0 });
  });

  it('a charge that goes back the same day gives the agent\'s day its count back too', async () => {
    await stoppedAfterCharge(SOLD.plan, boughtByAgent());
    expect(await spent()).toBe(PRICES.plan);
    await cancelSubscription(shop.storage, BOB, STUDIO, MONTHLY);
    await run(1);
    expect({ back: renewalCharges()[0]!.charge.refunded, spent: await spent() }).toEqual({ back: true, spent: 0 });
  });
});
