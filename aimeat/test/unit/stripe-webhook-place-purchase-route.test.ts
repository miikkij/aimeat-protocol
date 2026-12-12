/**
 * @file test/unit/stripe-webhook-place-purchase-route.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A seller's Stripe webhook for a card page a place's purchase of a package opened
 *   (`pp_<24 hex>`, services/packages/sale/package-place-purchase.ts) reaches that purchase's
 *   completion (commerce/stripe-checkout-complete.ts). A party purchase id shares the `pp_` prefix,
 *   and isPartyPurchaseId took every `pp_` id, so the real-node test of Get apps saw a renewal paid
 *   and closed without a return answered checkout_not_found and never carried out.
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 */
import { describe, it, expect, vi } from 'vitest';

const completePlacePurchase = vi.fn(async () => ({ status: 'delivered', already: false, result: null }));
const completePartyPurchaseFromStripe = vi.fn(async () => 'checkout_not_found');
vi.mock('../../src/services/packages/sale/package-place-purchase.js', async (orig) => ({
    ...(await orig<Record<string, unknown>>()), completePlacePurchase,
}));
vi.mock('../../src/services/exchange/party-buy.js', async (orig) => ({
    ...(await orig<Record<string, unknown>>()), completePartyPurchaseFromStripe,
}));

const { completeFromStripeCheckout } = await import('../../src/commerce/stripe-checkout-complete.js');
const { isPartyPurchaseId } = await import('../../src/services/exchange/party-buy.js');
const { isPlacePurchaseId } = await import('../../src/services/packages/sale/package-place-purchase.js');

const PLACE = 'pp_d152709a8a324e93a65b31bf';
const PARTY = `pp_${Buffer.from('alice').toString('base64url')}_202612_${'a'.repeat(32)}`;

describe('a seller\'s webhook for a place\'s purchase of a package', () => {
    it('tells the two pp_ ids apart by their whole shape', () => {
        expect(isPlacePurchaseId(PLACE)).toBe(true);
        expect(isPartyPurchaseId(PLACE)).toBe(false);
        expect(isPartyPurchaseId(PARTY)).toBe(true);
        expect(isPlacePurchaseId(PARTY)).toBe(false);
    });

    it('completes the place purchase, and a party purchase still goes to its own completion', async () => {
        const storage = {} as never;
        const config = {} as never;
        const out = await completeFromStripeCheckout(storage, config, 'b5-testi@aimeat-test-001-shop', {
            id: 'cs_test_1', metadata: { aimeat_session: PLACE, aimeat_buyer: 'place:aimeat-test-001-place' },
        });
        expect(out).toBe('checkout_completed');
        expect(completePlacePurchase).toHaveBeenCalledWith(storage, config, PLACE, 'cs_test_1', { sellerGhii: 'b5-testi@aimeat-test-001-shop' });
        expect(completePartyPurchaseFromStripe).not.toHaveBeenCalled();
        await completeFromStripeCheckout(storage, config, 'alice@aimeat-test-001-shop', { id: 'cs_test_2', metadata: { aimeat_session: PARTY } });
        expect(completePartyPurchaseFromStripe).toHaveBeenCalledTimes(1);
    });
});
