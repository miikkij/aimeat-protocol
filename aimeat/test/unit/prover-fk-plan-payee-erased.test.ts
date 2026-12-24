/**
 * @file test/unit/prover-fk-plan-payee-erased.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A subscription plan names its payees. After a payee's account is erased, its next sale gives nothing to whoever has the name then.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk-plan-payee-erased.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop, MONTHLY, STUDIO } = await import('../helpers/membership-shop.js');
const { ALICE, DAVE, SHOP_NODE } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });

const { putSplit } = await import('../../src/commerce/beneficiary-split.js');
const { listBeneficiaryEntries } = await import('../../src/commerce/beneficiary-book.js');
const { PLANS_KEY } = await import('../../src/commerce/subscriptions.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');

describe('a plan that names an erased account as its payee', () => {
  it('a later sale books no share under the freed name', async () => {
    await putSplit(shop.storage, { providerGhii: ALICE, ext: STUDIO, action: 'subscription', poolPercent: 50, dynamic: true, beneficiaries: [], createdBy: ALICE });
    await shop.put(`ext:${STUDIO}`, PLANS_KEY, { plans: [{ id: MONTHLY, title: 'Studio monthly', amount: 4_000_000, currency: 'EUR', period_days: 30, beneficiaries: [{ ghii: DAVE }] }] });
    await shop.buy('bob', { kind: 'subscription', app: STUDIO, offer_id: MONTHLY });
    expect((await listBeneficiaryEntries(shop.storage, DAVE)).map(e => e.amount)).toEqual([1_800_000]);

    // The erasure answers that the name is free, so another person can register it.
    const out = await eraseOwner(shop.storage, SHOP_NODE, 'dave', shop.config);
    expect(out.nameReservedFor).toBeUndefined();
    expect(await listBeneficiaryEntries(shop.storage, DAVE)).toEqual([]);
    const at = new Date().toISOString();
    await shop.storage.createOwner({ name: 'dave', displayName: 'dave', publicKey: 'pk2', roles: ['owner'], createdAt: at } as never);

    await shop.buy('erin', { kind: 'subscription', app: STUDIO, offer_id: MONTHLY });
    expect((await listBeneficiaryEntries(shop.storage, DAVE)).map(e => e.amount)).toEqual([]);
  });
});
