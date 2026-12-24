/**
 * PROVER (FB): the thing a renewal pays for ends while the card is being charged: the buyer's account is
 * erased, the earlier payment goes back, or the process stops on the last day of the period.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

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

const { membershipShop, STUDIO, MONTHLY, DAY } = await import('../helpers/membership-shop.js');
const { ALICE, BOB, SHOP_NODE, recordOf } = await import('../helpers/checkout-fixture.js');
const { runSubscriptionRenewals, activeSubscriptions } = await import('../../src/commerce/subscriptions.js');
const { endMembershipsByCharge } = await import('../../src/commerce/membership-end.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { during = null; stripe.reset(); shop = await membershipShop(stripe); });

const PLAN = { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: true } };
const PLAN_KEY = `commerce.subscription.${STUDIO}.${MONTHLY}`;
const run = (at = Date.now()) => runSubscriptionRenewals(shop.storage, shop.config, at);
async function endsIn(days: number): Promise<void> {
  const rec = (await shop.value(BOB, PLAN_KEY))!;
  await shop.put(BOB, PLAN_KEY, { ...rec, active_until: new Date(Date.now() + days * DAY).toISOString() });
}
const lastPayment = (): string => [...stripe.intents.keys()].at(-1)!;
const refundFully = async (payment: string): Promise<number> => {
  stripe.refundByHand(payment);
  return endMembershipsByCharge(shop.storage, shop.config, ALICE, [payment]);
};

describe('the buyer erases the account while the renewal charges the card', () => {
  it('nothing about the erased buyer is written back', async () => {
    await shop.buy('bob', PLAN);
    await endsIn(1);
    during = async () => { await eraseOwner(shop.storage, SHOP_NODE, 'bob', shop.config); };
    await run();
    const notes = JSON.stringify(await recordOf(shop.storage, ALICE, 'commerce.charge-index.'));
    expect({ subscriptions: (await recordOf(shop.storage, BOB, 'commerce.subscription.')).length, noteNamesBuyer: notes.includes(BOB) })
      .toEqual({ subscriptions: 0, noteNamesBuyer: false });
  });
});

describe('the first payment goes back while the renewal charges the card', () => {
  it('a full refund of the renewal\'s own payment still ends the subscription', async () => {
    const first = await shop.buy('bob', PLAN);
    await endsIn(1);
    during = async () => { await refundFully(first); };
    await run();
    const second = lastPayment();
    expect(second).not.toBe(first);
    // The seller returns the renewal's payment too: every payment of bob is back.
    if (!stripe.intents.get(second)!.charge.refunded) await refundFully(second);
    expect(stripe.held()).toBe(0);
    const left = await activeSubscriptions(shop.storage, BOB, STUDIO, Date.now() + 5 * DAY, 'alice');
    expect(left, 'no payment is held, so nothing runs').toEqual([]);
  });
});

describe('the process stops during the charge on the last day of the period', () => {
  it('the charge that was made is found by the next daily run', async () => {
    await shop.buy('bob', PLAN);
    await endsIn(0.5);
    const there = new Promise<void>(arrived => { during = () => { arrived(); return new Promise<never>(() => {}); }; });
    void run();
    await there;
    const held = stripe.held();
    const tomorrow = Date.now() + DAY;
    await run(tomorrow);
    await run(tomorrow + DAY);
    expect(stripe.held(), 'the card is charged once').toBe(held);
    expect((await activeSubscriptions(shop.storage, BOB, STUDIO, tomorrow + DAY, 'alice')).length, 'the card was charged, so the period is given').toBe(1);
  });
});
