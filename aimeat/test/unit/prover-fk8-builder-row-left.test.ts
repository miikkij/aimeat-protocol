/**
 * @file test/unit/prover-fk8-builder-row-left.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bob helps to build the app and buys a membership. The purchase fails, and meanwhile the owner took his development right
 *   away. Nothing of Bob is left on the roster.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk8-builder-row-left.test.ts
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

const { membershipShop, CLUB } = await import('../helpers/membership-shop.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });
afterEach(() => { vi.restoreAllMocks(); });


const { putDevGrant, removeDevGrant } = await import('../../src/services/app-rights/dev-grant.js');

describe('a builder whose purchase is undone', () => {
  it.each([['the right is taken away after the undo (control)', false], ['the right is taken away during the purchase', true]])('%s: no row is left', async (_what, during) => {
    await putDevGrant(shop.storage, { appId: CLUB, account: 'bob', level: 1, grantedBy: 'alice' });
    const watch = watchPurchase(shop.storage, { fails: true });
    const taken = during ? watch.written.then(() => removeDevGrant(shop.storage, CLUB, 'bob')) : null;
    await expect(shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } })).rejects.toThrow();
    await taken;
    watch.restore();
    expect(watch.reached()).toBe(true);
    if (!during) {
      expect(await shop.row('bob')).toMatchObject({ role: '', dev: 1 });
      await removeDevGrant(shop.storage, CLUB, 'bob');
    }
    expect(await shop.row('bob')).toBeNull();
  });
});
