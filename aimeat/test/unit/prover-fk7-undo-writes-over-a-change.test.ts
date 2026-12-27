/**
 * @file test/unit/prover-fk7-undo-writes-over-a-change.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bob buys one more period, and the purchase fails after both records were written. Meanwhile the owner took his development
 *   right away, or Bob stopped the renewal. The undo of the purchase does not bring either back.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk7-undo-writes-over-a-change.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';
import { watchPurchase } from '../helpers/unfinished-purchase.js';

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

const { putDevGrant, removeDevGrant } = await import('../../src/services/app-rights/dev-grant.js');
const { cancelSubscription } = await import('../../src/commerce/subscriptions.js');
const { membershipExt } = await import('../../src/commerce/membership-sale.js');

describe('a change made while a purchase is being written', () => {
  it.each([
    ['the owner takes the development right away, and the purchase goes through (control)', 'dev', false],
    ['the owner takes the development right away, and the purchase is undone', 'dev', true],
    ['Bob stops the renewal, and the purchase goes through (control)', 'cancel', false],
    ['Bob stops the renewal, and the purchase is undone', 'cancel', true],
  ])('%s: the change stands', async (_what, change, fails) => {
    const line = { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } };
    await putDevGrant(shop.storage, { appId: CLUB, account: 'bob', level: 1, grantedBy: 'alice' });
    await shop.buy('bob', line);
    const start = await shop.row('bob');
    expect([start?.dev, start?.role, daysTo(start?.expiresAt), start?.paid?.renews]).toEqual([1, 'member', 30, true]);

    // The change comes when the purchase has written everything and committed nothing.
    const watch = watchPurchase(shop.storage, { fails });
    const changed = watch.written.then(async () => {
      if (change === 'dev') await removeDevGrant(shop.storage, CLUB, 'bob');
      else await cancelSubscription(shop.storage, `bob@${shop.config.nodeId}`, membershipExt(CLUB), 'member');
    });
    const bought = shop.buy('bob', line);
    if (fails) await expect(bought).rejects.toThrow(); else await bought;
    await changed;
    watch.restore();
    expect(watch.reached()).toBe(true);

    const row = await shop.row('bob');
    const sub = await shop.sub('bob', 'member');
    const renews = change !== 'cancel';
    expect({ days: daysTo(row?.expiresAt), dev: row?.dev ?? null, rowRenews: row?.paid?.renews, renews: sub?.auto_renew })
      .toEqual({ days: fails ? 30 : 60, dev: change === 'dev' ? null : 1, rowRenews: renews, renews });
  });
});
