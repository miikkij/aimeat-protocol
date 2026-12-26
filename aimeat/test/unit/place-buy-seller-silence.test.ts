/**
 * @file test/unit/place-buy-seller-silence.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two things the real-node test of buying from Get apps found (app catalogue task B5):
 *   a seller that refuses this AIMEAT gives its rows `state: 'unanswered'` and its refusal, asked again
 *   on the next read (services/packages/catalogue/internal/place-buy.ts placeOffers), where the rows were left out
 *   and the page said buying there comes later; and the card page names the package by its own name
 *   when the seller's operator gave the sale no title (package-sale-checkout.ts saleTitle).
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const saleRequest = vi.fn();
vi.mock('../../src/services/packages/sale/package-sale-client.js', () => ({ saleRequest: (...a: unknown[]) => saleRequest(...a) }));

const { placeOffers, forgetPlaceOffers } = await import('../../src/services/packages/catalogue/internal/place-buy.js');
const { saleTitle } = await import('../../src/services/packages/sale/package-sale-checkout.js');

const seller = { node_id: 'aimeat-test-001-shop', url: 'https://shop.example', public_key: 'k'.repeat(43) + '=' };
const deps = {
    storage: { getNodeKey: async () => ({ publicKey: 'p'.repeat(43) + '=' }) },
    config: { nodeId: 'aimeat-test-001-place', baseUrl: 'https://place.example' },
    peers: new Map(),
} as unknown as Parameters<typeof placeOffers>[0];
const entries = [{ group_id: 'kit::vendor', sellers: [seller] }];

beforeEach(() => { saleRequest.mockReset(); forgetPlaceOffers(); });

describe('a seller that refuses this AIMEAT', () => {
    it('gives the row state unanswered with the refusal, and the next read asks again', async () => {
        saleRequest.mockResolvedValue({ ok: true, status: 403, body: { error: { code: 'PEER_PENDING', message: 'This node has not accepted your node yet.' } } });
        const first = await placeOffers(deps, 'aimeat-test-001-repo', entries);
        expect(first['kit::vendor']).toEqual({
            group_id: 'kit::vendor', state: 'unanswered', seller_node: seller.node_id,
            seller_error: { code: 'PEER_PENDING', message: 'This node has not accepted your node yet.' },
        });
        // Kept for no read: the seller is asked again, and its answer replaces the refusal.
        saleRequest.mockResolvedValue({ ok: true, status: 200, body: { data: { offers: [{ group_id: 'kit::vendor', state: 'on_sale' }] } } });
        const second = await placeOffers(deps, 'aimeat-test-001-repo', entries);
        expect(saleRequest).toHaveBeenCalledTimes(2);
        expect(second['kit::vendor']).toMatchObject({ state: 'on_sale', seller_node: seller.node_id });
    });

    it('gives the same when the seller does not answer at all', async () => {
        saleRequest.mockResolvedValue({ ok: false, status: 502, code: 'PEER_UNREACHABLE', message: 'shop.example did not answer.' });
        const out = await placeOffers(deps, 'aimeat-test-001-repo', entries);
        expect(out['kit::vendor']).toMatchObject({ state: 'unanswered', seller_error: { code: 'PEER_UNREACHABLE' } });
    });
});

describe('the name on the card page', () => {
    it('is the operator\'s title, else the package\'s own name, else the group id', () => {
        expect(saleTitle({ title: 'Kit Pro' }, { latest: { version: '1', name: 'kit', items: [], hash: 'h' } }, 'kit::vendor')).toBe('Kit Pro');
        expect(saleTitle({}, { latest: { version: '1', name: 'Kit', items: [], hash: 'h' } }, 'kit::vendor')).toBe('Kit');
        expect(saleTitle({}, { latest: null }, 'kit::vendor')).toBe('kit::vendor');
    });
});
