/**
 * @file test/unit/prover-fk10-guest-payment-crosses-renewal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Somebody pays a period for Bob at the moment his own membership renews. Both payments are kept, so Bob has both periods.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk10-guest-payment-crosses-renewal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop, CLUB, DAY } = await import('../helpers/membership-shop.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });
afterEach(() => { vi.restoreAllMocks(); });
const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const { runSubscriptionRenewals } = await import('../../src/commerce/subscriptions.js');
const { membershipExt } = await import('../../src/commerce/membership-sale.js');
const { updateMemberRow } = await import('../../src/services/app-members/members.js');

describe('a payment for a member and the renewal of the membership', () => {
  it.each([['the renewal first, then the payment (control)', false], ['the renewal while the payment is being written', true]])('%s: both add their period', async (_what, crossing) => {
    await shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } });
    const buyer = `bob@${shop.config.nodeId}`;
    const end = new Date(Date.now() + DAY).toISOString();   // The last day of the period: the renewal is due.
    await shop.put(buyer, `commerce.subscription.${membershipExt(CLUB)}.member`, { ...(await shop.sub('bob', 'member'))!, active_until: end });
    await updateMemberRow(shop.storage, CLUB, 'bob', cur => ({ ...cur!, expiresAt: end, paid: { ...cur!.paid!, until: end } }));
    const renew = async () => expect(await runSubscriptionRenewals(shop.storage, shop.config, Date.now())).toEqual([expect.objectContaining({ result: 'renewed' })]);

    if (!crossing) await renew();
    else {
      // The renewal runs right after the delivery of the payment has read Bob's row.
      const get = shop.storage.getMemory.bind(shop.storage);
      let paid = false;
      let done = false;
      vi.spyOn(shop.storage, 'getMemory').mockImplementation(async (owner, key) => {
        const rec = await get(owner, key);
        const v = rec?.value as { status?: string; trackingCode?: string; appId?: string; owner?: string; role?: string } | undefined;
        if (v?.status === 'open' && [...stripe.pages.values()].some(p => p.paid)) paid = true;
        if (paid && !done && v?.appId && v.owner === 'bob' && v.role === 'member') { done = true; await renew(); }
        return rec;
      });
    }
    await shop.guest('member', 'bob@example.com');
    vi.restoreAllMocks();

    expect(stripe.held()).toBe(1500);   // The first period, the renewal and the payment by somebody else.
    const row = await shop.row('bob');
    const sub = await shop.sub('bob', 'member');
    expect({ days: daysTo(row?.expiresAt), subDays: daysTo(sub?.active_until), payments: row?.paid?.charges?.length }).toEqual({ days: 61, subDays: 61, payments: 3 });
  });
});
