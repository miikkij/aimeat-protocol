/**
 * @file test/unit/membership-stripe-events.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a verified event of the seller's own Stripe does to a membership (security review
 *   portion 34):
 *   - F-1ae1542ef0: an event counts as handled when its membership is given. One that could not be handled
 *     throws, so that Stripe sends it again, and the second delivery gives the membership once;
 *   - F-f8e3b33083: a paid sale that gives nothing is recorded for the seller, who is told, and the seller's
 *     refund closes the record;
 *   - F-cafa1c129b, F-a095120cdf: a refund ends the membership also when the role is no longer sold, and
 *     reads the seller's own records only;
 *   - coherence C2: a refund ends what that payment bought, and nothing a newer payment bought.
 *
 *   Real SQLite and the node's own commerce rails; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/membership-stripe-events.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AsyncResource } from 'node:async_hooks';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop, eventually, CLUB, STUDIO, MONTHLY, DAY } = await import('../helpers/membership-shop.js');
const { noticesOf, recordOf, ALICE, BOB, DAVE, SHOP_NODE } = await import('../helpers/checkout-fixture.js');
const { notedCharges } = await import('../../src/commerce/charge-index.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
const { putMember } = await import('../../src/services/app-members/members.js');
const { listInvites } = await import('../../src/services/app/member-invites.js');
const { handleMembershipStripeEvent, STRIPE_EVENTS_KEY } = await import('../../src/commerce/membership-stripe.js');
const { endMembershipsByCharge } = await import('../../src/commerce/membership-end.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { stripe.reset(); shop = await membershipShop(stripe); });

const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const event = (id: string, type: string, object: Record<string, unknown>, seller = ALICE) =>
  handleMembershipStripeEvent(shop.storage, shop.config, seller, { id, type, data: { object } });
const refund = (refs: string[], seller = ALICE) => endMembershipsByCharge(shop.storage, shop.config, seller, refs);
const undelivered = () => recordOf(shop.storage, ALICE, 'commerce.undelivered.');

/** A one-time sale on the seller's own Payment Link. */
function linkSale(id: string, price: string, more: Record<string, unknown> = {}) {
  stripe.lines.set(id, [price]);
  return { id, mode: 'payment', payment_status: 'paid', payment_intent: `pi_${id}`, amount_total: 500, currency: 'eur', customer_details: { email: 'bob@example.com' }, ...more };
}
/** One paid period of a subscription on the seller's own Stripe. */
const invoice = (n: number, price: string, more: Record<string, unknown> = {}) => ({
  id: `in_${n}`, subscription: 'sub_1', payment_intent: `pi_in_${n}`, customer_email: 'bob@example.com', amount_paid: 500, currency: 'eur',
  lines: { data: [{ price: { id: price }, period: { end: Math.floor((Date.now() + n * 30 * DAY) / 1000) } }] }, ...more,
});

describe('an event is handled when the membership is given (F-1ae1542ef0)', () => {
  it('ATTACK: a storage fault while the membership is written leaves the event to be sent again', async () => {
    // The first write of the member row fails, as a database that is away for a moment.
    const s = shop.storage as unknown as Record<string, any>;
    let fail = true;
    for (const name of ['setMemory', 'setMemoryIfVersion', 'createMemoryIfAbsent']) {
      const real = s[name].bind(shop.storage);
      s[name] = async (r: { key: string }, ...rest: unknown[]) => {
        if (fail && r.key.startsWith('appmember.')) throw new Error('storage fault');
        return real(r, ...rest);
      };
    }
    await expect(event('evt_1', 'invoice.paid', invoice(1, 'price_member'))).rejects.toThrow('storage fault');
    expect(await shop.row('bob')).toBeNull();
    fail = false;
    expect(await event('evt_1', 'invoice.paid', invoice(1, 'price_member'))).toMatchObject({ action: 'membership_member' });
    expect(await shop.row('bob')).toMatchObject({ role: 'member', paid: { via: 'stripe', renews: true } });
    expect(await event('evt_1', 'invoice.paid', invoice(1, 'price_member'))).toEqual({ action: 'membership_event_seen' });
    expect(daysTo((await shop.row('bob'))?.expiresAt)).toBe(30);
    expect((await shop.value<{ ids: string[] }>(ALICE, STRIPE_EVENTS_KEY))?.ids).toEqual(['evt_1']);
  });

  it('ATTACK: Stripe does not answer about the lines of a sale: the event is sent again, and gives the membership then', async () => {
    const sale = linkSale('cs_link_1', 'price_member');
    stripe.failures.push({ match: /line_items/, how: 'down', times: 1 });
    await expect(event('evt_2', 'checkout.session.completed', sale)).rejects.toThrow();
    expect(await shop.row('bob')).toBeNull();
    expect(await event('evt_2', 'checkout.session.completed', sale)).toMatchObject({ action: 'membership_member' });
    expect(daysTo((await shop.row('bob'))?.expiresAt)).toBe(30);
  });

  it('two deliveries of one event at the same moment give one period', async () => {
    await Promise.allSettled([1, 2].map(() => event('evt_3', 'checkout.session.completed', linkSale('cs_link_2', 'price_member'))));
    expect(daysTo((await shop.row('bob'))?.expiresAt)).toBe(30);
  });

  it('a payment that arrives later than its checkout gives the membership', async () => {
    const sale = linkSale('cs_link_3', 'price_member', { payment_status: 'unpaid' });
    expect(await event('evt_4', 'checkout.session.completed', sale)).toBeNull();
    expect(await shop.row('bob')).toBeNull();
    expect(await event('evt_5', 'checkout.session.async_payment_succeeded', { ...sale, payment_status: 'paid' })).toMatchObject({ action: 'membership_member' });
    expect((await shop.row('bob'))?.role).toBe('member');
  });
});

describe('a paid sale that gives nothing is recorded and told (F-f8e3b33083)', () => {
  it('ATTACK: every seat taken: the seller has the record and a notice, and their refund closes it', async () => {
    await shop.sells(['member', 'gold'], { seats: { gold: 1 } });
    await putMember(shop.storage, { appId: CLUB, account: 'erin', role: 'gold', approvedBy: 'alice', offerings: [], expiresAt: null } as never);
    expect(await event('evt_6', 'checkout.session.completed', linkSale('cs_link_4', 'price_gold'))).toMatchObject({ action: 'membership_refused', detail: 'SEATS_FULL' });
    expect(await shop.row('bob')).toBeNull();
    expect(await undelivered()).toEqual([expect.objectContaining({ status: 'open', trackingCode: 'pi_cs_link_4' })]);
    expect(await eventually(async () => (await noticesOf(shop.storage, ALICE)).find(t => t === 'payment_not_delivered'))).toBeTruthy();
    await refund(['pi_cs_link_4']);
    expect((await undelivered())[0]!.status).not.toBe('open');
  });

  it('ATTACK: a sale without an email address is recorded', async () => {
    expect(await event('evt_7', 'checkout.session.completed', linkSale('cs_link_5', 'price_member', { customer_details: {} }))).toMatchObject({ action: 'membership_no_email' });
    expect(await undelivered()).toHaveLength(1);
  });

  it('ATTACK: a key Stripe refuses tells the seller once', async () => {
    stripe.failures.push({ match: /line_items/, how: 'refuse', times: 2 });
    expect(await event('evt_8', 'checkout.session.completed', linkSale('cs_link_6', 'price_member'))).toBeNull();
    await event('evt_9', 'checkout.session.completed', linkSale('cs_link_7', 'price_member'));
    expect((await noticesOf(shop.storage, ALICE)).filter(t => t === 'membership_sale_unread')).toHaveLength(1);
  });

  it('a free trial period that gives nothing is no payment, so nothing is recorded', async () => {
    await putMember(shop.storage, { appId: CLUB, account: 'bob', role: 'member', approvedBy: 'alice', offerings: [], expiresAt: null } as never);
    await event('evt_10', 'invoice.paid', invoice(1, 'price_member', { amount_paid: 0 }));
    expect(await undelivered()).toEqual([]);
    expect((await shop.row('bob'))?.expiresAt).toBeNull();
  });
});

describe('a refund ends what the payment bought (F-cafa1c129b, F-a095120cdf, C2)', () => {
  it('ATTACK: also when the role is no longer sold', async () => {
    await event('evt_11', 'checkout.session.completed', linkSale('cs_link_8', 'price_member'));
    expect((await shop.row('bob'))?.role).toBe('member');
    await shop.sells([]);
    expect(await refund(['pi_cs_link_8'])).toBe(1);
    expect(await shop.row('bob')).toBeNull();
  });

  it('ATTACK: a subscription whose price is off the plan keeps its members, and ends when Stripe says so', async () => {
    await event('evt_12', 'invoice.paid', invoice(1, 'price_member'));
    await shop.sells([]);
    expect(await event('evt_13', 'invoice.paid', invoice(2, 'price_member'))).toMatchObject({ action: 'membership_member' });
    expect(daysTo((await shop.row('bob'))?.expiresAt)).toBe(60);
    expect(await event('evt_14', 'customer.subscription.deleted', { id: 'sub_1' })).toMatchObject({ action: 'membership_ends_at_period_end' });
    expect((await shop.row('bob'))?.paid?.renews).toBe(false);
  });

  it('ATTACK: the refund of an old role leaves the newer paid role', async () => {
    const old = await shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: false } });
    await shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'gold', input: { auto_renew: false } });
    expect((await shop.row('bob'))?.role).toBe('gold');
    expect(await refund([old])).toBe(1);
    expect(await shop.row('bob')).toMatchObject({ role: 'gold' });
    expect((await shop.sub('bob', 'member'))?.refunded_at).toBeTruthy();
    expect((await shop.sub('bob', 'gold'))?.refunded_at).toBeUndefined();
  });

  it('ATTACK: a gift\'s refund takes its days back and leaves the member their own subscription', async () => {
    await shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } });
    const own = (await shop.row('bob'))!.expiresAt;
    const gift = await shop.guest('member', 'bob@example.com');
    expect(daysTo((await shop.row('bob'))?.expiresAt)).toBe(60);
    expect(await refund([stripe.pages.get(gift.page)!.intent!.id])).toBe(1);
    expect(Math.abs(Date.parse((await shop.row('bob'))!.expiresAt!) - Date.parse(own!))).toBeLessThan(5_000);
    expect(await shop.sub('bob', 'member')).toMatchObject({ auto_renew: true });
    expect((await shop.sub('bob', 'member'))?.refunded_at).toBeUndefined();
  });

  it('a refund of another seller\'s Stripe ends nothing here, whatever it names', async () => {
    const s = await shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: false } });
    expect(await refund([s], DAVE)).toBe(0);
    expect((await shop.row('bob'))?.role).toBe('member');
  });

  it('ATTACK: a refund reads no page of the whole node\'s subscriptions once the notes are made', async () => {
    const s = await shop.buy('bob', { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: false } });
    await refund(['pi_nothing']);
    const st = shop.storage as unknown as Record<string, any>;
    const real = st.listAllMemory.bind(shop.storage);
    const reads: string[] = [];
    st.listAllMemory = async (o: { prefix?: string; ownerPrefix?: string }) => { if (o.prefix?.startsWith('commerce.subscription') && !o.ownerPrefix) reads.push(o.prefix); return real(o); };
    expect(await refund([s])).toBe(1);
    expect(reads).toEqual([]);
    expect((await shop.planSub('bob'))).toMatchObject({ auto_renew: false, refunded_at: expect.any(String) });
  });

  it('an erased buyer leaves no note under the seller, and another buyer\'s refund still finds theirs', async () => {
    const bobs = await shop.buy('bob', { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: false } });
    const carols = await shop.buy('carol', { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: false } });
    expect((await notedCharges(shop.storage, ALICE, [bobs]))).toHaveLength(1);
    await eraseOwner(shop.storage, SHOP_NODE, 'bob', shop.config);
    const notes = await recordOf(shop.storage, ALICE, 'commerce.charge-index.');
    expect(JSON.stringify(notes)).not.toContain(BOB);
    expect(await notedCharges(shop.storage, ALICE, [carols])).toHaveLength(1);
    expect(await refund([carols])).toBe(1);
  });

  it('USE KEPT: a refund ends the membership it paid for, the renewal, and an invitation nobody accepted', async () => {
    const s = await shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } });
    expect(await refund([s])).toBe(1);
    expect(await shop.row('bob')).toBeNull();
    expect(await shop.sub('bob', 'member')).toMatchObject({ auto_renew: false, refunded_at: expect.any(String) });
    expect(await noticesOf(shop.storage, BOB)).toContain('app_member_refunded');
    const g = await shop.guest('member', 'frank@example.com');
    expect(await refund([stripe.pages.get(g.page)!.intent!.id])).toBe(1);
    expect(await listInvites(shop.storage, CLUB)).toEqual([]);
  });

  it('ATTACK: a refund that arrives while the sale is being given leaves no membership', async () => {
    const s = shop.storage as unknown as Record<string, any>;
    let refunded = 0;
    for (const name of ['setMemory', 'setMemoryIfVersion', 'createMemoryIfAbsent']) {
      const real = s[name].bind(shop.storage);
      s[name] = async (r: { key: string }, ...rest: unknown[]) => {
        // The refund is handled whole just before the member row is written, when it can end nothing yet.
        if (!refunded && r.key.startsWith('appmember.')) {
          refunded = 1;
          await new AsyncResource('the refund').runInAsyncScope(() => refund(['pi_cs_link_race']));
        }
        return real(r, ...rest);
      };
    }
    expect(await event('evt_race', 'checkout.session.completed', linkSale('cs_link_race', 'price_member'))).toMatchObject({ action: 'membership_payment_returned' });
    expect(refunded).toBe(1);
    expect(await shop.row('bob')).toBeNull();
  });

  it('USE KEPT: a returned payment does not stop the next period of the same subscription', async () => {
    await refund(['pi_in_1']);
    expect(await event('evt_n1', 'invoice.paid', invoice(1, 'price_member'))).toMatchObject({ action: 'membership_payment_returned' });
    expect(await shop.row('bob')).toBeNull();
    expect(await event('evt_n2', 'invoice.paid', invoice(2, 'price_member'))).toMatchObject({ action: 'membership_member' });
    expect(daysTo((await shop.row('bob'))?.expiresAt)).toBe(60);
  });
});
