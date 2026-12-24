/**
 * PROVER (FB, round 2): a renewal's claim that a stopped or failed run left behind. It is written before the
 * agent's daily limit is asked, and only the daily run of a subscription that still renews looks at it again.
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

const { membershipShop, STUDIO, MONTHLY, PRICES, DAY } = await import('../helpers/membership-shop.js');
const { ALICE, BOB, recordOf } = await import('../helpers/checkout-fixture.js');
const { runSubscriptionRenewals, cancelSubscription } = await import('../../src/commerce/subscriptions.js');
const { SPEND_KEY } = await import('../../src/commerce/agent-purchase-limit.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { during = null; stripe.reset(); shop = await membershipShop(stripe); });

const PLAN = { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: true } };
const PLAN_KEY = `commerce.subscription.${STUDIO}.${MONTHLY}`;
const run = (at = Date.now()) => runSubscriptionRenewals(shop.storage, shop.config, at);
const charged = () => stripe.calls.filter(c => c.method === 'POST' && c.path === 'payment_intents' && c.form.off_session).length;
async function change(over: Record<string, unknown>): Promise<void> {
  await shop.put(BOB, PLAN_KEY, { ...(await shop.value(BOB, PLAN_KEY))!, ...over });
}
const daysLeft = async () => Math.round((Date.parse((await shop.planSub('bob'))!.active_until) - Date.now()) / DAY);

describe('a plan an agent bought, whose owner lets the agent spend nothing', () => {
  const agentsPlan = async () => {
    await shop.buy('bob', PLAN);
    await change({ bought_by: `helper#${BOB}`, bought_at: new Date().toISOString(), active_until: new Date(Date.now() + 2 * DAY).toISOString() });
  };

  it('control: the renewal is refused by the limit and the card is not charged', async () => {
    await agentsPlan();
    expect((await run())[0]).toMatchObject({ result: 'failed', detail: expect.stringContaining('PURCHASE_LIMIT_NOT_SET') });
    expect(charged()).toBe(0);
  });

  it('a storage fault before the limit was asked does not let the next run charge past it', async () => {
    await agentsPlan();
    // The database is away for a moment right after the period was claimed.
    const s = shop.storage as unknown as { getMemory: (o: string, k: string) => Promise<unknown> };
    const real = s.getMemory.bind(shop.storage);
    let claimed = false;
    let failed = false;
    s.getMemory = async (o, k) => {
      if (!failed && claimed && k === 'commerce.agent-limits') { failed = true; throw new Error('storage fault'); }
      const rec = await real(o, k) as { value?: { renewing?: unknown } } | null;
      if (k === PLAN_KEY && !claimed) claimed = true;
      return rec;
    };
    expect((await run())[0]).toMatchObject({ result: 'failed' });
    expect(failed, 'the fault was at the limit').toBe(true);
    expect(charged()).toBe(0);
    const next = await run(Date.now() + DAY);
    expect({ charged: charged(), result: next[0]?.result, spent: await shop.value(BOB, SPEND_KEY) }, 'the owner gave this agent no limit, so it spends nothing')
      .toMatchObject({ charged: 0, result: 'failed', spent: null });
  });
});

describe('the card was charged and the process stopped', () => {
  const stopped = async () => {
    await shop.buy('bob', PLAN);
    await change({ active_until: new Date(Date.now() + 2 * DAY).toISOString() });
    const there = new Promise<void>(arrived => { during = () => { arrived(); return new Promise<never>(() => {}); }; });
    void run();
    await there;
    expect(charged()).toBe(1);
  };
  /** What the renewal's payment ended in: a period, a refund, or a record the seller finds it by. */
  const endedIn = async (daysBefore: number) => {
    const [, renewal] = [...stripe.intents.values()];
    return {
      period: await daysLeft() > daysBefore + 1, refund: renewal!.charge.refunded,
      record: (await recordOf(shop.storage, ALICE, 'commerce.undelivered.')).length + (await recordOf(shop.storage, ALICE, 'commerce.possible.')).length > 0,
    };
  };

  it('control: the next run finds the charge and gives the period', async () => {
    await stopped();
    await run(Date.now() + DAY);
    expect(await endedIn(2)).toEqual({ period: true, refund: false, record: false });
  });

  it('the buyer turns the renewal off before the next run: the charge does not disappear', async () => {
    await stopped();
    await cancelSubscription(shop.storage, BOB, STUDIO, MONTHLY);
    for (const d of [1, 2, 3, 4]) await run(Date.now() + d * DAY);
    const end = await endedIn(2);
    expect(Object.values(end).some(Boolean), `the card was charged ${PRICES.plan / 1e6} EUR: ${JSON.stringify(end)}`).toBe(true);
  });

  it('the buyer pays for the next period by hand before the next run: the charge does not disappear', async () => {
    await stopped();
    await shop.buy('bob', PLAN);
    const afterHand = await daysLeft();
    for (const d of [1, 2, 3, 4]) await run(Date.now() + d * DAY);
    const end = await endedIn(afterHand);
    expect(Object.values(end).some(Boolean), `the card was charged twice for one period: ${JSON.stringify(end)}`).toBe(true);
  });
});
