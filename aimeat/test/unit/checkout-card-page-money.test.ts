/**
 * @file test/unit/checkout-card-page-money.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the money of a hosted card page ends (security review portion 34, F-4a8f4b62e6,
 *   F-7c6074e12b, F-46fb32636b, F-ad5de6d00f, F-22861b3a43, F-97c72e4d33). A page is paid on the seller's
 *   Stripe before the node is told, so for each state its checkout can be in when it comes back the
 *   test reads two things: what the buyer got, and what the seller still holds. The money is never kept
 *   with nothing delivered, and nothing is delivered for money that went back.
 *
 *   Real SQLite, the real session service and Stripe handlers; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-card-page-money.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { checkoutShop, noticesOf, orderOf, recordOf, ALICE, DAVE, BOB, SHOP_NODE } = await import('../helpers/checkout-fixture.js');
const { completeSession, cancelSession, updateSessionItems, removeSession, createSession } = await import('../../src/commerce/session-service.js');
const { completeFromStripeCheckout } = await import('../../src/commerce/stripe-checkout-complete.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;

const CARD = 'com.stripe.checkout';
let shop: Shop;
beforeEach(async () => { stripe.reset(); shop = await checkoutShop(); });

/** The seller's webhook tells the node about a paid page. */
const webhook = (page: string, seller = ALICE) => {
  const p = stripe.pages.get(page)!;
  return completeFromStripeCheckout(shop.storage, shop.config, seller, {
    id: p.id, metadata: p.metadata, payment_status: p.paid ? 'paid' : 'unpaid', payment_intent: p.intent?.id, amount_total: p.amount,
  });
};
/** The person comes back from the page. */
const comeBack = async (id: string, page: string) => completeSession(shop.storage, shop.config, await shop.read(id), CARD, page).then(
  s => ({ ok: true as const, session: s }), (e: { code?: string; message: string }) => ({ ok: false as const, code: e.code, message: e.message }));
const pastItsHour = (id: string) => shop.edit(id, s => ({ ...s, expiresAt: new Date(Date.now() - 60_000).toISOString() }));

describe('a card page paid for a checkout that is over', () => {
  it('paid after the checkout expired: the webhook delivers it, and the seller has the order', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    await pastItsHour(s.id);
    stripe.payPage(page);
    expect(await webhook(page)).toBe('checkout_completed');
    expect(shop.delivered).toEqual(['book']);
    expect((await shop.read(s.id)).status).toBe('completed');
    expect((await orderOf(shop.storage, ALICE, s.id))?.total).toBe(5_000_000);
    expect(stripe.held()).toBe(500);
  });

  it('an expired checkout nobody paid stays expired, and a later person\'s return says so', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    await pastItsHour(s.id);
    expect(await comeBack(s.id, page)).toMatchObject({ ok: false, code: 'SESSION_EXPIRED' });
    expect((await shop.read(s.id)).status).toBe('expired');
    expect(shop.delivered).toEqual([]);
  });

  it('paid after the buyer cancelled: the money goes back once, and the buyer is told', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    await cancelSession(shop.storage, await shop.read(s.id));
    stripe.payPage(page);
    expect(await webhook(page)).toBe('checkout_payment_returned');
    expect(stripe.held()).toBe(0);
    expect(shop.delivered).toEqual([]);
    expect((await shop.read(s.id)).status).toBe('cancelled');
    expect(await noticesOf(shop.storage, BOB)).toEqual(['payment_returned']);
    // The person's own return, and Stripe sending the event again, return nothing a second time.
    expect(await comeBack(s.id, page)).toMatchObject({ ok: false, code: 'SESSION_NOT_OPEN', message: expect.stringContaining('was refunded') });
    await webhook(page);
    expect(stripe.calls.filter(c => c.path === 'refunds')).toHaveLength(1);
  });

  it('two pages, both paid: the second payment goes back and the order stays', async () => {
    const s = await shop.open(['book']);
    const first = await shop.page(s);
    await updateSessionItems(shop.storage, shop.config, await shop.read(s.id), [{ kind: 'unit-thing', offer_id: 'book' }]);
    const second = await shop.page(await shop.read(s.id));
    expect(second).not.toBe(first);
    stripe.payPage(first); stripe.payPage(second);
    expect(await webhook(second)).toBe('checkout_completed');
    expect(await webhook(first)).toBe('checkout_payment_returned');
    expect(stripe.held()).toBe(500);
    expect((await shop.read(s.id)).receipt?.trackingCode).toBe(stripe.pages.get(second)!.intent!.id);
    // USE: the delivery of the payment that did complete it is answered as closed, and nothing is returned.
    expect(await webhook(second)).toBe('checkout_already_closed');
    expect(stripe.held()).toBe(500);
    expect(shop.delivered).toEqual(['book']);
  });

  it('paid at the price from before the cart changed: it goes back, and a new page completes the checkout', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    await updateSessionItems(shop.storage, shop.config, await shop.read(s.id), [{ kind: 'unit-thing', offer_id: 'book' }, { kind: 'unit-thing', offer_id: 'pen' }]);
    stripe.payPage(page);
    expect(await comeBack(s.id, page)).toMatchObject({ ok: false, code: 'PAYMENT_MISMATCH', message: expect.stringContaining('was refunded') });
    expect(stripe.held()).toBe(0);
    const open = await shop.read(s.id);
    expect(open.status).toBe('open');
    const next = await shop.page(open);
    stripe.payPage(next);
    expect(await comeBack(s.id, next)).toMatchObject({ ok: true });
    expect(shop.delivered).toEqual(['book', 'pen']);
    expect(stripe.held()).toBe(1000);
  });

  it('paid after the seller changed the price: it goes back', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    stripe.payPage(page);
    shop.prices.set('book', 7_000_000);
    expect(await webhook(page)).toBe('checkout_payment_returned');
    expect(stripe.held()).toBe(0);
    expect(shop.delivered).toEqual([]);
  });

  it('paid after the cart moved to another seller: the page\'s own seller returns it', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    shop.sellers.set('lamp', 'dave');
    await updateSessionItems(shop.storage, shop.config, await shop.read(s.id), [{ kind: 'unit-thing', offer_id: 'lamp' }]);
    expect((await shop.read(s.id)).sellerGhii).toBe(DAVE);
    stripe.payPage(page);
    expect(await webhook(page)).toBe('checkout_payment_returned');
    expect(stripe.held()).toBe(0);
    expect((await shop.read(s.id)).status).toBe('open');
  });

  it('a refund that Stripe refuses leaves a record with the seller and says that the money did not come back', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    await cancelSession(shop.storage, await shop.read(s.id));
    stripe.payPage(page);
    stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 9 });
    expect(await webhook(page)).toBe('checkout_payment_returned');
    const kept = await recordOf(shop.storage, ALICE, 'commerce.undelivered.');
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ sessionId: s.id, trackingCode: stripe.pages.get(page)!.intent!.id, amount: 5_000_000, status: 'open' });
    expect(await noticesOf(shop.storage, ALICE)).toContain('payment_not_delivered');
    expect(await comeBack(s.id, page)).toMatchObject({ ok: false, message: expect.stringContaining('NOT returned') });
  });

  it('paid after the buyer removed the checkout: this node\'s page goes back, another node\'s page is left alone', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    await removeSession(shop.storage, BOB, s.id);
    stripe.payPage(page);
    expect(await webhook(page)).toBe('checkout_payment_returned');
    expect(stripe.held()).toBe(0);
    const theirs = stripe.payPage(await shop.page(await shop.open(['pen'])));
    theirs.metadata = { ...theirs.metadata, aimeat_session: 'cs_on_another_node', aimeat_node: 'another-node' };
    expect(await webhook(theirs.id)).toBe('checkout_not_found');
    expect(stripe.held()).toBe(500);
  });
});

describe('what counts as a payment', () => {
  it('a page whose payment the seller refunded completes nothing, and the buyer can pay again', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    const paid = stripe.payPage(page);
    stripe.refundByHand(paid.intent!.id);
    expect(await comeBack(s.id, page)).toMatchObject({ ok: false, code: 'PAYMENT_REFUNDED' });
    expect(shop.delivered).toEqual([]);
    const next = await shop.page(await shop.read(s.id));
    expect(next).not.toBe(page);
    stripe.payPage(next);
    expect(await comeBack(s.id, next)).toMatchObject({ ok: true });
  });

  it('USE: a page the seller refunded in part is still a payment', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    stripe.refundByHand(stripe.payPage(page).intent!.id, 100);
    expect(await comeBack(s.id, page)).toMatchObject({ ok: true });
    expect(shop.delivered).toEqual(['book']);
  });

  it('a page the seller made itself completes nothing for a buyer who opened no page', async () => {
    const s = await shop.open(['book']);
    stripe.pages.set('cs_seller_made', { id: 'cs_seller_made', amount: 500, currency: 'eur', metadata: { aimeat_session: s.id, aimeat_buyer: BOB }, paid: false, intent: null });
    stripe.payPage('cs_seller_made');
    expect(await webhook('cs_seller_made')).toBe('checkout_not_found');
    expect((await shop.read(s.id)).status).toBe('open');
    expect(shop.delivered).toEqual([]);
  });

  it('two completions with one page: the one that read the checkout before the refund does not take the payment', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    stripe.payPage(page);
    const old = await shop.read(s.id);
    shop.broken.set('book', 'out of stock');
    expect(await comeBack(s.id, page)).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED' });
    expect(stripe.held()).toBe(0);
    shop.broken.clear();
    // Stripe goes on saying `paid`; here it also hides the refund, as an answer read a moment earlier would.
    stripe.pages.get(page)!.intent!.charge.refunded = false;
    stripe.pages.get(page)!.intent!.charge.amount_refunded = 0;
    await expect(completeSession(shop.storage, shop.config, old, CARD, page)).rejects.toMatchObject({ statusCode: 409 });
    expect(shop.delivered).toEqual([]);
  });
});

describe('Stripe or the node fails while the webhook completes a page', () => {
  it('the webhook throws, so Stripe sends the event again, and the next one delivers', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    stripe.payPage(page);
    stripe.failures.push({ match: /GET checkout\/sessions/, how: 'down', times: 1 });
    await expect(webhook(page)).rejects.toThrow(/not settled yet/);
    expect((await shop.read(s.id)).status).toBe('open');
    expect(await webhook(page)).toBe('checkout_completed');
    expect(shop.delivered).toEqual(['book']);
  });

  it('while another request completes the checkout, the webhook asks for the event again', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    stripe.payPage(page);
    await shop.edit(s.id, cur => ({ ...cur, status: 'completing', updatedAt: new Date().toISOString() }));
    await expect(webhook(page)).rejects.toThrow(/not settled yet/);
  });

  it('a delivery that fails is refunded and answered once, and the buyer is told', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    stripe.payPage(page);
    shop.broken.set('book', 'out of stock');
    expect(await webhook(page)).toBe('checkout_not_completed');
    expect(stripe.held()).toBe(0);
    expect(await noticesOf(shop.storage, BOB)).toEqual(['payment_returned']);
  });
});

describe('a seller whose account is deactivated', () => {
  it('sells nothing: no checkout opens, none changes and none completes, and nothing is charged', async () => {
    const s = await shop.open(['book']);
    await shop.closeSeller(true);
    await expect(shop.open(['book'])).rejects.toMatchObject({ code: 'ACCOUNT_DISABLED', statusCode: 403, message: expect.stringContaining('Nothing was charged') });
    await expect(updateSessionItems(shop.storage, shop.config, s, [{ kind: 'unit-thing', offer_id: 'pen' }])).rejects.toMatchObject({ code: 'ACCOUNT_DISABLED' });
    await expect(completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card')).rejects.toMatchObject({ code: 'ACCOUNT_DISABLED' });
    expect(stripe.calls).toHaveLength(0);
    expect((await shop.read(s.id)).status).toBe('open');
    // USE: it sells again when the account opens, on the same checkout.
    await shop.closeSeller(false);
    expect((await completeSession(shop.storage, shop.config, await shop.read(s.id), 'com.stripe.spt', 'pm_card')).status).toBe('completed');
  });

  it('a page paid after the account closed goes back', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    await shop.closeSeller(true);
    stripe.payPage(page);
    const r = await comeBack(s.id, page);
    expect(r).toMatchObject({ ok: false, code: 'ACCOUNT_DISABLED', message: expect.stringContaining('was refunded') });
    expect((r as { message: string }).message).not.toContain('Nothing was charged');
    expect(stripe.held()).toBe(0);
  });

  it('USE: a thing that costs nothing goes on', async () => {
    shop.prices.set('leaflet', 0);
    await shop.closeSeller(true);
    const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [{ kind: 'unit-thing', offer_id: 'leaflet' }] });
    expect((await completeSession(shop.storage, shop.config, s)).status).toBe('completed');
    expect(s.sellerGhii).toBe(`alice@${SHOP_NODE}`);
  });
});
