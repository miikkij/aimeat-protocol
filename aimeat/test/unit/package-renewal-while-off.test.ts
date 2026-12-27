/**
 * @file test/unit/package-renewal-while-off.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A buyer of a package update service while the operator has packages turned off. The daily
 *   renewal goes on, because the service was bought, so the buyer must be able to read it and to stop it: on
 *   this node (REST and the MCP tool) and from another node, which has no other way than its signed request.
 *   A new purchase is refused, and so is automatic renewal turned on, with the setting's name (security
 *   review portion U8, F-869a10c7e8).
 *
 *   With the real routers behind the switch, real storage and signed requests; only the card provider, the
 *   repository's answers and the bookkeeping of the sale are replaced.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-renewal-while-off.test.ts
 * @version-history
 *   2026-12-27 — Initial (security review portion U8, F-869a10c7e8).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type Router } from 'express';

vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    saleGrant: async () => ({ ok: true, status: 200, body: { data: { entitlement: { nodeId: 'x' } } } }),
    saleOffer: async () => ({ ok: true, status: 200, body: { data: OFFER } }),
}));
const card = vi.hoisted(() => ({ id: 'com.stripe.checkout', currencies: ['EUR'], collect: vi.fn(), chargeSaved: vi.fn(), refund: vi.fn() }));
vi.mock('../../src/commerce/payment-handlers.js', async (orig) => ({
    ...(await orig<Record<string, unknown>>()), getPaymentHandler: () => card, listPaymentHandlers: () => [card],
}));
vi.mock('../../src/commerce/session-service.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), bookSessionlessSale: async () => undefined }));

import { provenanceUnitNode, NODE_ID, type Answer, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { flaggedMounts } from '../../src/server-bootstrap/flagged-mount.js';
import { SWITCHED_ROUTES } from '../../src/server-bootstrap/switched-routes.js';
import { packagesRouter } from '../../src/routes/packages.js';
import { packageCatalogueRouter } from '../../src/routes/packages/catalogue.js';
import * as cat from '../../src/services/packages/sale/package-sale-catalogue.js';
import { runAutoRenewals } from '../../src/services/packages/sale/package-renewals.js';
import { packageSellableResolver } from '../../src/services/packages/sale/package-sale-checkout.js';
import { placeBuyer, PLACE_PURCHASE_PURPOSE } from '../../src/services/packages/sale/package-place-purchase.js';
import { signedSaleHeaders } from '../../src/services/package-grants/package-sale-auth.js';
import { registerPackageTools } from '../../src/mcp/packages.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';

const REPO = 'aimeat-test-001-repo';
const GROUP = 'kit::vendor';
const PLACE = 'aimeat-carol-001-home';
const BOB_NODE = 'aimeat-bob-001-home';
const RENEWAL = { amount: 500_000, currency: 'EUR', period_days: 30 };
const OFFER = {
    group_id: GROUP, author: 'vendor', state: 'on_sale', all_terms: [], latest: { version: '1.0.0', items: [], hash: 'h1' },
    terms: { id: 't1', grant: 'payment', price: { amount: 1_000_000, currency: 'EUR' }, updates: { included_days: 30, renewal: RENEWAL }, channel: 'stable' },
};
const REFUSED = { code: 'FEATURE_DISABLED', details: { setting: 'AIMEAT_PACKAGES_ENABLED' } };
let node: ProvenanceUnitNode;
let bob: string;
let place: SqliteStorage;
let placeKey: { publicKey: string; privateKey: string };

beforeAll(async () => {
    node = await provenanceUnitNode((config, storage) => {
        const app = express();
        const flagged = flaggedMounts(app, config);
        flagged.mountSwitch('packages', SWITCHED_ROUTES.packages, () => [packageCatalogueRouter(config, storage), packagesRouter(config, storage, new Map())]);
        flagged.finish();
        return [app as unknown as Router];
    }, { packagesEnabled: true });
    await node.owner('alice');
    bob = await node.owner('bob');
    place = new SqliteStorage(':memory:');
    placeKey = await generateKeyPair();
    await place.setNodeKey(placeKey.publicKey, placeKey.privateKey);
    await cat.setCatalogueEntry(node.storage, { owner: 'alice' }, { repository: REPO, group_id: GROUP, price: { amount: 1_000_000, currency: 'EUR' }, renewal: RENEWAL, seller_of_record: 'alice', state: 'on_sale' } as never);
    await cat.recordReview(node.storage, REPO, GROUP, { version: '1.0.0', capabilities_hash: 'h1', at: new Date().toISOString(), by: 'op' } as never);
}, 60_000);
afterAll(async () => { place.close(); await node.close(); });

async function holds(buyer: string, nodeId: string, auto_renew: boolean): Promise<void> {
    const now = new Date().toISOString();
    await cat.claimNodeHolder(node.storage, REPO, GROUP, nodeId, buyer);
    await cat.putSubscription(node.storage, {
        repository: REPO, group_id: GROUP, node_id: nodeId, node_key: placeKey.publicKey, buyer, terms_id: 't1', renewal: RENEWAL,
        updates_until: new Date(Date.now() + 86_400_000).toISOString(), auto_renew,
        payment: { handler: 'com.stripe.checkout', customer: 'cus', payment_method: 'pm' }, last_order: `cs_${buyer}_${now}`, createdAt: now, updatedAt: now,
    } as never);
}
beforeEach(() => {
    node.config.packagesEnabled = true;
    card.chargeSaved.mockReset();
    card.chargeSaved.mockImplementation(async () => ({ trackingCode: `pi_${Math.random()}` }));
    card.refund.mockResolvedValue({ outcome: 'refunded' });
});

const line = { repository: REPO, group_id: GROUP };
const bobSets = (auto_renew: boolean) => node.call('/v1/package-sales/subscriptions/auto-renew', { method: 'PUT', token: bob, body: { ...line, node_id: BOB_NODE, auto_renew } });
async function placeAsks(what: string, extra: Record<string, unknown>): Promise<Answer> {
    const path = `/v1/federation/package-place/${what}`;
    const body = { node_id: PLACE, url: 'https://carol.example', public_key: placeKey.publicKey, repository: REPO, ...extra };
    const headers = await signedSaleHeaders(place as never, { nodeId: PLACE } as never, NODE_ID, 'POST', path, body, PLACE_PURCHASE_PURPOSE);
    return node.call(path, { method: 'POST', body, headers });
}
const placeSets = (auto_renew: boolean) => placeAsks('auto-renew', { group_id: GROUP, auto_renew });
async function agentAsks(input: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
    const agent = `claude#bob@${NODE_ID}`;
    type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
    const handlers = new Map<string, Handler>();
    const keep = (name: string, ...rest: unknown[]) => { handlers.set(name, rest.at(-1) as Handler); };
    registerPackageTools({ tool: keep, registerTool: keep, registerResource: () => undefined } as never, node.storage, node.config, () => agent, new Map(), ['commerce:buy'],
        () => agentSessionCaller(agent, 'bob', ['commerce:buy'], NODE_ID, node.storage));
    const out = await handlers.get('aimeat_package_buy')!({ ...line, ...input });
    return { text: out.content[0]!.text, isError: out.isError };
}
const subscription = (buyer: string, nodeId: string) => cat.subscriptionFor(node.storage, buyer, REPO, GROUP, nodeId);
const chargesOfTheDay = async () => { await runAutoRenewals({ storage: node.storage, config: node.config, peers: new Map() }); return card.chargeSaved.mock.calls.length; };

describe('an automatic renewal is stopped while packages are off, and the card is not charged', () => {
    beforeEach(async () => {
        await holds('bob', BOB_NODE, false);
        await holds(placeBuyer(PLACE), PLACE, false);
    });

    it('by a person of this node, who reads what they hold first', async () => {
        await holds('bob', BOB_NODE, true);
        node.config.packagesEnabled = false;
        const mine = await node.call('/v1/package-sales/subscriptions', { token: bob });
        expect(mine.body.data?.subscriptions, JSON.stringify(mine.body).slice(0, 300)).toMatchObject([{ node_id: BOB_NODE, auto_renew: true }]);
        const stop = await bobSets(false);
        expect({ stop: stop.status, charged: await chargesOfTheDay() }, JSON.stringify(stop.body).slice(0, 300)).toEqual({ stop: 200, charged: 0 });
    });

    it('by another node for the card it keeps here, which reads the state first', async () => {
        await holds(placeBuyer(PLACE), PLACE, true);
        node.config.packagesEnabled = false;
        const offers = await placeAsks('offers', { group_ids: [GROUP] });
        expect(offers.body.data?.offers?.[0]?.held, JSON.stringify(offers.body).slice(0, 400)).toMatchObject({ auto_renew: true });
        const stop = await placeSets(false);
        expect({ stop: stop.status, charged: await chargesOfTheDay() }, JSON.stringify(stop.body).slice(0, 300)).toEqual({ stop: 200, charged: 0 });
    });

    it('by an agent of the buyer, over MCP', async () => {
        await holds('bob', BOB_NODE, true);
        node.config.packagesEnabled = false;
        expect((await agentAsks({ action: 'subscriptions' })).text).toContain(BOB_NODE);
        const stop = await agentAsks({ action: 'auto_renew', node_id: BOB_NODE, auto_renew: false });
        expect(stop.isError, stop.text).toBeFalsy();
        expect(await chargesOfTheDay()).toBe(0);
    });

    it('KEPT: a renewal nobody stopped goes on while packages are off', async () => {
        await holds('bob', BOB_NODE, true);
        node.config.packagesEnabled = false;
        expect(await chargesOfTheDay()).toBe(1);
    });
});

describe('while packages are off nothing new begins, and the answer names the setting', () => {
    beforeEach(async () => {
        await holds('bob', BOB_NODE, false);
        await holds(placeBuyer(PLACE), PLACE, false);
    });

    it('automatic renewal is not turned on: REST, another node, MCP and Get apps; with packages on it is', async () => {
        node.config.packagesEnabled = false;
        const rest = await bobSets(true);
        const elsewhere = await placeSets(true);
        const getApps = await node.call('/v1/package-catalogue/auto-renew', { method: 'POST', token: bob, body: { group_id: GROUP, auto_renew: true } });
        for (const [who, a] of [['REST', rest], ['another node', elsewhere], ['Get apps', getApps]] as const) {
            expect(a.status, who).toBe(503);
            expect(a.body.error, who).toMatchObject(REFUSED);
        }
        for (const input of [{ action: 'auto_renew', node_id: BOB_NODE }, { action: 'catalogue_auto_renew' }]) {
            const out = await agentAsks({ ...input, auto_renew: true });
            expect(out.isError, input.action).toBe(true);
            expect(out.text).toMatch(/FEATURE_DISABLED[\s\S]*AIMEAT_PACKAGES_ENABLED/);
        }
        expect([(await subscription('bob', BOB_NODE))?.auto_renew, (await subscription(placeBuyer(PLACE), PLACE))?.auto_renew]).toEqual([false, false]);

        node.config.packagesEnabled = true;
        expect([(await bobSets(true)).status, (await placeSets(true)).status]).toEqual([200, 200]);
    });

    it('a purchase is refused; the next period of a held one is still paid by hand, without keeping the card', async () => {
        node.config.packagesEnabled = false;
        const bought = await placeAsks('purchases', { group_id: 'other::vendor', return_url: 'https://carol.example/back' });
        expect(bought.status).toBe(503);
        expect(bought.body.error).toMatchObject(REFUSED);
        const keepsCard = await placeAsks('purchases', { group_id: GROUP, act: 'renew', auto_renew: true, return_url: 'https://carol.example/back' });
        expect(keepsCard.body.error).toMatchObject(REFUSED);
        const byHand = await placeAsks('purchases', { group_id: GROUP, act: 'renew', return_url: 'https://carol.example/back' });
        expect(byHand.body.error?.code, 'it reaches the seller\'s own checks').not.toBe('FEATURE_DISABLED');

        const resolve = (offer_id: string, input?: Record<string, unknown>) => packageSellableResolver(new Map())
            .resolve(node.storage, node.config, { kind: 'package', agent: REPO, app: GROUP, offer_id, ...(input ? { input } : {}) } as never, 'bob');
        await expect(resolve('buy')).rejects.toMatchObject(REFUSED);
        await expect(resolve(`renew:${BOB_NODE}`, { auto_renew: true })).rejects.toMatchObject(REFUSED);
        expect(await resolve(`renew:${BOB_NODE}`)).toMatchObject({ unitPrice: RENEWAL.amount });
    });
});
