/**
 * PROVER (FB): a sale on the seller's own Stripe whose event failed once, whose payment the seller returned,
 * and whose event Stripe then sends again.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop } = await import('../helpers/membership-shop.js');
const { ALICE } = await import('../helpers/checkout-fixture.js');
const { handleMembershipStripeEvent } = await import('../../src/commerce/membership-stripe.js');
const { endMembershipsByCharge } = await import('../../src/commerce/membership-end.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { stripe.reset(); shop = await membershipShop(stripe); });

const event = (id: string, type: string, object: Record<string, unknown>) =>
  handleMembershipStripeEvent(shop.storage, shop.config, ALICE, { id, type, data: { object } }).catch(() => 'sent again');

describe('a sale whose event is handled after its payment went back', () => {
  it('gives no membership', async () => {
    const sale = { id: 'cs_1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_cs_1', amount_total: 500, currency: 'eur', customer_details: { email: 'bob@example.com' } };
    stripe.lines.set('cs_1', ['price_member']);
    stripe.intents.set('pi_cs_1', { id: 'pi_cs_1', status: 'succeeded', amount: 500, currency: 'eur', metadata: {}, description: '', charge: { id: 'ch_cs_1', amount: 500, amount_refunded: 0, refunded: false } });
    stripe.failures.push({ match: /line_items/, how: 'down', times: 1 });
    expect(await event('evt_1', 'checkout.session.completed', sale)).toBe('sent again');
    stripe.refundByHand('pi_cs_1');
    await endMembershipsByCharge(shop.storage, shop.config, ALICE, ['pi_cs_1', 'ch_cs_1']);
    await event('evt_1', 'checkout.session.completed', sale);
    expect(await shop.row('bob')).toBeNull();
  });
});
