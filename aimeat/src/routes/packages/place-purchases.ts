/**
 * @file src/routes/packages/place-purchases.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The selling node's endpoints for an AIMEAT place that buys a package for its own node
 *   (services/packages/sale/package-place-purchase.ts; app catalogue task B5). The place signs every
 *   request with the key its body names, as a claim is signed (the 'package-claimant' credential
 *   strategy with `anyNode`), and the body's `node_id`, `url` and `public_key` are the place. Whether
 *   that key is the place's own is the repository's card check to answer when the grant is made; a
 *   grant refused there refunds the payment.
 *
 *     POST /v1/federation/package-place/offers                      what this node sells the place
 *     POST /v1/federation/package-place/purchases                   open a purchase and its card page
 *     POST /v1/federation/package-place/purchases/:id/complete      the person came back from the card page
 *     POST /v1/federation/package-place/auto-renew                  stop the automatic renewal, or turn it on again
 *
 *   And the operator's own: GET and PUT /v1/package-sales/seller-profile, who the node sells as.
 * @structure registerPackagePlaceRoutes(router, config, storage, peers)
 * @version-history
 *   2026-12-27 — A refusal carries its details: the setting's name while packages are off.
 *   v1.1.0 — 2026-12-12 — POST /v1/federation/package-place/auto-renew (setPlaceAutoRenew).
 *   v1.0.0 — 2026-12-11 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 */
import type { Router, Request, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { requireAuth, requireLocalSession, requireOperatorPrincipal } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { OPERATOR_ADMIN_SCOPE } from '../../utils/scope-coverage.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { CommerceError } from '../../commerce/errors.js';
import { TEST_MONEY_HANDLER_ID } from '../../commerce/test-money-handler.js';
import {
    PLACE_PURCHASE_PURPOSE, MAX_OFFERS, placeOffers, openPlacePurchase, completePlacePurchase, setPlaceAutoRenew, type PlaceNode,
} from '../../services/packages/sale/package-place-purchase.js';
import { readSellerProfile, setSellerProfile } from '../../services/packages/sale/package-seller-profile.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The place every request names: the node that signs it (checked by the credential strategy). */
const PlaceFields = {
    node_id: z.string().min(1).max(INPUT_LIMITS.id),
    url: z.string().max(INPUT_LIMITS.url),
    public_key: z.string().min(1).max(INPUT_LIMITS.url),
};
const PlaceOffersSchema = z.object({ ...PlaceFields, repository: z.string().min(1).max(INPUT_LIMITS.id), group_ids: z.array(z.string().min(1).max(300)).min(1).max(MAX_OFFERS) });
const PlacePurchaseSchema = z.object({
    ...PlaceFields, url: z.string().min(1).max(INPUT_LIMITS.url), repository: z.string().min(1).max(INPUT_LIMITS.id), group_id: z.string().min(1).max(300),
    act: z.enum(['buy', 'renew']).optional(), by: z.string().max(INPUT_LIMITS.name).optional(), return_url: z.string().min(1).max(INPUT_LIMITS.url), auto_renew: z.boolean().optional(),
});
const PlaceCompleteSchema = z.object({
    ...PlaceFields, stripe_session: z.string().max(INPUT_LIMITS.id).optional(), handler: z.string().max(INPUT_LIMITS.id).optional(), instrument: z.string().max(INPUT_LIMITS.id).optional(),
});
const PlaceAutoRenewSchema = z.object({
    ...PlaceFields, repository: z.string().min(1).max(INPUT_LIMITS.id), group_id: z.string().min(1).max(300), auto_renew: z.boolean(),
});
const text300 = z.string().max(300).nullable().optional();
const SellerProfileSchema = z.object({
    account: z.string().max(INPUT_LIMITS.id).optional(), legal_name: z.string().min(1).max(300), business_id: text300, address: text300,
    contact_email: text300, terms_url: z.string().min(1).max(500), refund_terms_url: z.string().max(500).nullable().optional(),
});

export function registerPackagePlaceRoutes(
    router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>,
): void {
    const deps = { storage, config, peers };
    const limit = rateLimit({ windowMs: 60_000, max: 60, keyBy: 'ip' });
    // Each route names the credential itself ('package-claimant' with anyNode), so the route gates read it.
    const nodeOf = (req: Request): PlaceNode => {
        const { nodeId, publicKey } = credentialOf(req, 'package-claimant');
        return { node_id: nodeId, public_key: publicKey, url: str((req.body as Record<string, unknown>)?.url) };
    };
    const fail = (res: Response, err: unknown): void => {
        if (err instanceof CommerceError) { res.status(err.statusCode).json(error(config.nodeId, err.code, err.message, err.statusCode, err.details)); return; }
        const e = err as { code?: string; status?: number; message?: string };
        res.status(e.status ?? 500).json(error(config.nodeId, e.code ?? 'INTERNAL_ERROR', e.message ?? 'The purchase could not be handled.'));
    };

    router.post('/v1/federation/package-place/offers', limit, acceptCredential('package-claimant', { config, purpose: PLACE_PURCHASE_PURPOSE, anyNode: true }), validateBody(PlaceOffersSchema, config.nodeId), async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const groups = Array.isArray(body.group_ids) ? body.group_ids.filter((g): g is string => typeof g === 'string' && g.length <= 300) : [];
        if (!str(body.repository) || !groups.length || groups.length > MAX_OFFERS) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `Give repository and group_ids (1 to ${MAX_OFFERS}).`));
            return;
        }
        try {
            res.json(success(config.nodeId, { seller_node: config.nodeId, offers: await placeOffers(deps, nodeOf(req), str(body.repository), groups) }));
        } catch (err) { fail(res, err); }
    });

    router.post('/v1/federation/package-place/purchases', limit, acceptCredential('package-claimant', { config, purpose: PLACE_PURCHASE_PURPOSE, anyNode: true }), validateBody(PlacePurchaseSchema, config.nodeId), async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const node = nodeOf(req);
        const act = body.act === 'renew' ? 'renew' : body.act === 'buy' || body.act === undefined ? 'buy' : null;
        if (!act || !str(body.repository) || !str(body.group_id) || !node.url || !str(body.return_url)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Give url, repository, group_id, return_url and act (buy or renew).'));
            return;
        }
        try {
            const out = await openPlacePurchase(deps, {
                node, repository: str(body.repository), groupId: str(body.group_id), act, by: str(body.by),
                returnUrl: str(body.return_url), autoRenew: body.auto_renew === true,
            });
            res.status(201).json(success(config.nodeId, {
                purchase: out.purchase, url: out.url, amount: out.amount, currency: out.currency,
                ...(out.testMoney ? { test_money: true } : {}),
            }));
        } catch (err) { fail(res, err); }
    });

    router.post('/v1/federation/package-place/purchases/:id/complete', limit, acceptCredential('package-claimant', { config, purpose: PLACE_PURCHASE_PURPOSE, anyNode: true }), validateBody(PlaceCompleteSchema, config.nodeId), async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const testMoney = body.handler === TEST_MONEY_HANDLER_ID;
        try {
            const out = await completePlacePurchase(storage, config, req.params.id as string, testMoney ? body.instrument : str(body.stripe_session), {
                handler: testMoney ? TEST_MONEY_HANDLER_ID : undefined, nodeId: nodeOf(req).node_id, peers,
            });
            res.json(success(config.nodeId, { status: out.status, already: out.already, result: out.result }));
        } catch (err) { fail(res, err); }
    });

    router.post('/v1/federation/package-place/auto-renew', limit, acceptCredential('package-claimant', { config, purpose: PLACE_PURCHASE_PURPOSE, anyNode: true }), validateBody(PlaceAutoRenewSchema, config.nodeId), async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        try {
            const out = await setPlaceAutoRenew(deps, { node: nodeOf(req), repository: str(body.repository), groupId: str(body.group_id), autoRenew: body.auto_renew === true });
            res.json(success(config.nodeId, out));
        } catch (err) { fail(res, err); }
    });

    // ── The operator: who this node sells as ─────────────────────────────────────────────────
    const operatorOnly = [requireAuth(), requireLocalSession(), requireOperatorPrincipal(storage, OPERATOR_ADMIN_SCOPE)];
    router.get('/v1/package-sales/seller-profile', ...operatorOnly, async (req, res) => {
        const account = str(req.query.account) || req.auth!.owner;
        res.json(success(config.nodeId, { account, profile: await readSellerProfile(storage, account) }));
    });
    router.put('/v1/package-sales/seller-profile', ...operatorOnly, validateBody(SellerProfileSchema, config.nodeId), async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const account = str(body.account) || req.auth!.owner;
        try {
            res.json(success(config.nodeId, { account, profile: await setSellerProfile(storage, account, body) }));
        } catch (err) {
            const e = err as { code?: string; message?: string };
            res.status(e.code === 'INVALID_INPUT' ? 400 : 500).json(error(config.nodeId, e.code ?? 'INTERNAL_ERROR', e.message ?? String(err)));
        }
    });
}
