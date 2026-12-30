/**
 * @file src/routes/package-sales.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Selling install packages node to node, with no token (install packages, phase 5).
 *   Jouni, 2026-09-29: the system must do this on its own.
 *
 *   ON THE REPOSITORY:
 *   - the author names the nodes that sell their packages (GET, PUT, DELETE /v1/package-sellers);
 *   - a seller node asks, signed with its own key (services/package-grants/package-sale-auth.ts), for a package's
 *     questions, and grants, ends or revokes a customer node's entitlement
 *     (/v1/federation/package-sales/...). The work is the same services the author's own endpoints
 *     call (package-config-needs.ts, package-entitlements.ts), acting for the package's author.
 *
 *   ON THE SELLING NODE (the shop's own node): its operator, or an agent of the operator holding the
 *   exact word operator:admin, asks its node to make the signed request (/v1/package-sales/...,
 *   services/packages/sale/package-sale-client.ts). A node signs as itself, so this is an operator act: any member
 *   who could make it would sell the author's packages in the node's name.
 * @structure registerPackageSaleRoutes(router, config, storage, peers)
 * @version-history
 *   2026-12-30 — A path parameter with a `%` in it is a text (routeText), not a 500 (security review portion 98).
 *   2026-12-27 — PUT .../auto-renew stops a renewal while packages are off and does not turn one on
 *     (changeAutoRenew; security review portion U8).
 *   2026-12-26 — POST /v1/federation/package-claims/:groupId answers a package that does not exist as a wrong
 *     code for one that does.
 *   2026-12-25 — GET /v1/packages/:groupId/offer answers all_terms, as the PUT and aimeat_package_offer do.
 *   2026-12-22 — DELETE /v1/federation/package-sales/:groupId/orders/:order: a seller node ends a refunded
 *     claim-code sale.
 *   2026-12-17 — GET /v1/packages/:groupId/offer answers the author by the offer and the package's author
 *     column alike (isOfferAuthor), so an offer an earlier erasure left under a released name is nobody's
 *     (secaudit portion 28, F-88fbe66a7a).
 *   2026-12-14 — GET /v1/package-sales/author-offer and DELETE /v1/package-sales/entitlements take
 *     repository_url and repository_public_key, as config-needs does, so the CLI and connector tool can
 *     name a repository this node does not know yet on every action.
 *   2026-11-05 — The seller doors declare the 'package-seller' credential strategy (sellerAct moved there
 *     unchanged) and the claim redemption the 'package-claimant' one (codebase analysis 2026-11-03,
 *     decision 2 of 2026-11-05).
 *   2026-10-27 — Claim redemption and the sale grant pass config.securityProfile to the node link
 *     (secaudit2026oct26, linkPackagePeer-no-peerUrlRefusal).
 *   v1.7.0 — 2026-10-06 — PUT .../auto-renew names the agent that turns automatic renewal on, so each
 *     renewal is held to its daily purchase limit (secaudit 2026-10 follow-up, A6).
 *   v1.6.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.5.0 — 2026-10-05 — A signed sale or claim must name this node as its audience and carry a nonce
 *     not seen before; a grant passes the repository role to grantEntitlement (secaudit 2026-10,
 *     PKG-8 and PKG-10).
 *   v1.4.0 — 2026-10-02 — The seller's signed offer read carries `latest` (what the version on sale can
 *     do); POST /v1/package-sales/catalogue/review records the operator's review (design phase 5).
 *   v1.3.0 — 2026-10-02 — The package sale (design phase 3). On the repository: the author's offer
 *     (GET, PUT /v1/packages/:groupId/offer), the seller's signed offer read and claim codes, the terms a
 *     grant names (`terms_id`), and a node redeeming a claim with its own key. On the selling node: its
 *     catalogue, the approval requests, a buyer's offer read and subscriptions (commerce:buy). On the buying node: the
 *     operator redeems a claim code.
 *   v1.2.0 — 2026-10-02 — A seller's signed revoke reaches only a grant it sold (NOT_YOUR_GRANT).
 *   v1.1.0 — 2026-09-29 — GET /v1/package-sales/config-needs takes repository_url and
 *     repository_public_key to link a repository first; aimeat-commercial found that only the MCP
 *     tool could, and the questions are read before the first sale.
 *   v1.0.0 — 2026-09-29 — Initial (install packages, phase 5: seller nodes).
 */
import { routeText } from '../utils/uri-decode.js';
import type { Router, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { requireAuth, requireScope, requireLocalSession, requireOperatorPrincipal } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { callerOf } from '../middleware/caller.js';
import { OPERATOR_ADMIN_SCOPE } from '../utils/scope-coverage.js';
import { isOperatorCaller, operatorOverride } from '../services/operator/override.js';
import { CLAIM_PURPOSE } from '../services/package-grants/package-sale-auth.js';
import { listSellers, addSeller, removeSeller } from '../services/packages/sale/package-sellers.js';
import { acceptCredential, credentialOf } from '../auth/credential-strategies.js';
import { grantEntitlement, revokeEntitlement, type PackageEntitlement } from '../services/packages/sale/package-entitlements.js';
import { packageConfigNeeds } from '../services/packages/compose/package-config-needs.js';
import { saleConfigNeeds, saleGrant, saleRevoke, saleClaim, saleOffer, claimPackageHere } from '../services/packages/sale/package-sale-client.js';
import { readOffer, setOffer, publicOffer, termsById, offerCapabilities, isOfferAuthor } from '../services/packages/sale/package-offer.js';
import { createClaim, redeemClaim, endOrder } from '../services/packages/sale/package-claims.js';
import {
    readCatalogue, setCatalogueEntry, readRequests, subscriptionsOf, changeAutoRenew,
} from '../services/packages/sale/package-sale-catalogue.js';
import { buyerOfferView, decideSaleRequest, reviewSale } from '../services/packages/sale/package-sale-checkout.js';
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function registerPackageSaleRoutes(
    router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>,
): void {
    // ── The repository: who sells an author's packages ─────────────────────────────────────────
    router.get('/v1/package-sellers', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
        res.json(success(config.nodeId, { sellers: await listSellers(storage, req.auth!.owner), repository_role: config.packageRepository }));
    });

    router.put('/v1/package-sellers/:nodeId', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const out = await addSeller({ storage, peers, config }, { owner: req.auth!.owner }, { nodeId: req.params.nodeId as string, node: body.node, note: body.note });
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { seller: out.seller, peer_registered: out.peerRegistered, repository_role: config.packageRepository }));
    });

    router.delete('/v1/package-sellers/:nodeId', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
        const out = await removeSeller(storage, { owner: req.auth!.owner }, req.params.nodeId as string);
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { removed: true }));
    });

    // ── The repository: the terms a package is sold on (services/packages/sale/package-offer.ts) ─────────────
    // The author's own read. Only a private package has an offer, so a read open to anyone would tell
    // a stranger that the package exists and who wrote it; a seller reads it signed, a buyer through
    // the selling node. Anyone else gets the answer a package with no offer gets.
    router.get('/v1/packages/:groupId/offer', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
        const groupId = routeText(req.params.groupId);
        const offer = await readOffer(storage, groupId);
        // The author by the offer and the package's author column alike (isOfferAuthor; F-88fbe66a7a).
        if (!offer || (!(await isOfferAuthor(storage, offer, req.auth!.owner)) && !(await operatorOverride(storage, config, req.auth,
            { ownerOf: offer.author, area: 'package', action: 'read-offer', subject: groupId })))) {
            res.status(404).json(error(config.nodeId, 'NO_OFFER', 'This package has no offer. Ask its author to set the terms it is sold on.'));
            return;
        }
        res.json(success(config.nodeId, { ...publicOffer(offer), all_terms: offer.terms }));
    });

    router.put('/v1/packages/:groupId/offer', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const out = await setOffer(storage, { owner: req.auth!.owner, isOperator: await isOperatorCaller(storage, req.auth) },
            routeText(req.params.groupId), { terms: body.terms, state: body.state });
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { ...publicOffer(out.offer), all_terms: out.offer.terms }));
    });

    // ── The repository: a seller node's signed requests ────────────────────────────────────────
    // The package's author, when the signed request comes from one of the author's seller nodes: the
    // 'package-seller' credential strategy (src/auth/credential-strategies-node.ts, was sellerAct here).
    const sellerDeps = { storage, config, peers };

    router.get('/v1/federation/package-sales/:groupId/config-needs', acceptCredential('package-seller', sellerDeps), async (req, res) => {
        const act = credentialOf(req, 'package-seller');
        const out = await packageConfigNeeds(storage, config, { owner: act.author, isOperator: false }, act.groupId);
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, {
            group_id: out.group_id, version: out.version, bundle: out.bundle, name: out.name,
            questions: out.questions, defaults: out.defaults, problems: out.problems,
        }));
    });

    // The author's offer, read by a seller node: every terms entry, so a renewal can name the terms
    // its buyer accepted (services/packages/sale/package-offer.ts).
    router.get('/v1/federation/package-sales/:groupId/offer', acceptCredential('package-seller', sellerDeps), async (req, res) => {
        const act = credentialOf(req, 'package-seller');
        const offer = await readOffer(storage, act.groupId);
        if (!offer) { res.status(404).json(error(config.nodeId, 'NO_OFFER', 'The author of this package has not set the terms it is sold on. Ask them to set an offer first.')); return; }
        // `latest`: what the version on sale can do, which the seller reviews before it sells it.
        res.json(success(config.nodeId, { ...publicOffer(offer), all_terms: offer.terms, latest: await offerCapabilities(storage, config, act.groupId) }));
    });

    // A one-time code for a sale whose customer node does not exist yet (services/packages/sale/package-claims.ts).
    router.put('/v1/federation/package-sales/:groupId/claims', acceptCredential('package-seller', sellerDeps), async (req, res) => {
        const act = credentialOf(req, 'package-seller');
        const body = (req.body ?? {}) as Record<string, unknown>;
        const terms = await termsSnapshot(act.groupId, body.terms_id);
        if (terms && 'code' in terms) { res.status(terms.status).json(error(config.nodeId, terms.code, terms.message)); return; }
        const out = await createClaim(storage, { groupId: act.groupId, seller: act.seller, updatesUntil: body.updates_until, channel: body.channel, note: body.note, terms: terms ?? undefined });
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { claim_code: out.claim_code, expires_at: out.expires_at }));
    });

    // The payment of a claim-code sale went back: the seller node ends the order (package-place-refund.ts).
    router.delete('/v1/federation/package-sales/:groupId/orders/:order', acceptCredential('package-seller', sellerDeps), async (req, res) => {
        const act = credentialOf(req, 'package-seller');
        const out = await endOrder(storage, { author: act.author, seller: act.seller, groupId: act.groupId, order: str(req.params.order) });
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { codes_ended: out.codes, revoked: out.nodes }));
    });

    // A node redeems a claim code, signed with the key its body names: proof that it holds the key it
    // asks to be registered under. Not a seller's request: the 'package-claimant' credential strategy.
    router.post('/v1/federation/package-claims/:groupId', acceptCredential('package-claimant', { config, purpose: CLAIM_PURPOSE }), async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const { nodeId, publicKey } = credentialOf(req, 'package-claimant');
        const who = { nodeId };
        const groupId = routeText(req.params.groupId);
        const pkg = (await storage.listVersions(groupId, 1, 0)).versions[0];
        // A package that does not exist has no claim, so redeemClaim answers it as a wrong code for one that does.
        const out = await redeemClaim({ storage, peers, timeoutMs: config.federationTimeoutMs, thisNodeId: config.nodeId, peerCap: config.packagePeerCap, repository: config.packageRepository, securityProfile: config.securityProfile }, {
            groupId, author: pkg?.author ?? '', code: body.code, nodeId: who.nodeId, node: { url: str(body.url), public_key: publicKey },
        });
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { entitlement: out.entitlement, peer_registered: out.peerRegistered === true, peer_pending: out.peerPending === true }));
    });

    /** The author's terms a sale names by `terms_id`, as the entitlement keeps them, or a refusal. */
    async function termsSnapshot(groupId: string, termsId: unknown): Promise<PackageEntitlement['terms'] | { status: number; code: string; message: string } | null> {
        if (termsId === undefined || termsId === null || termsId === '') return null;
        const t = termsById(await readOffer(storage, groupId), String(termsId));
        if (!t) return { status: 404, code: 'TERMS_NOT_FOUND', message: `The offer has no terms "${String(termsId)}".` };
        return { offerTermsId: t.id, price: t.price, renewal: t.updates.renewal, acceptedAt: new Date().toISOString() };
    }

    router.put('/v1/federation/package-sales/:groupId/entitlements/:nodeId', acceptCredential('package-seller', sellerDeps), async (req, res) => {
        const act = credentialOf(req, 'package-seller');
        const body = (req.body ?? {}) as Record<string, unknown>;
        const terms = await termsSnapshot(act.groupId, body.terms_id);
        if (terms && 'code' in terms) { res.status(terms.status).json(error(config.nodeId, terms.code, terms.message)); return; }
        const note = `sold by ${act.seller}${typeof body.note === 'string' && body.note ? `: ${body.note}` : ''}`;
        const out = await grantEntitlement(storage, { owner: act.author, isOperator: false }, {
            groupId: act.groupId, nodeId: req.params.nodeId as string,
            updatesUntil: body.updates_until, channel: body.channel, note, node: body.node, terms: terms ?? undefined,
        }, peers, { timeoutMs: config.federationTimeoutMs, seller: act.seller, thisNodeId: config.nodeId, peerCap: config.packagePeerCap, repository: config.packageRepository, securityProfile: config.securityProfile });
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { entitlement: out.entitlement, peer_registered: out.peerRegistered === true, peer_pending: out.peerPending === true }));
    });

    router.delete('/v1/federation/package-sales/:groupId/entitlements/:nodeId', acceptCredential('package-seller', sellerDeps), async (req, res) => {
        const act = credentialOf(req, 'package-seller');
        const out = await revokeEntitlement(storage, { owner: act.author, isOperator: false }, act.groupId, req.params.nodeId as string, act.seller);
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { revoked: true }));
    });

    // ── The selling node: its operator asks it to sign and send ────────────────────────────────
    const operatorOnly = [requireAuth(), requireLocalSession(), requireOperatorPrincipal(storage, OPERATOR_ADMIN_SCOPE)];
    const deps = { storage, config, peers };
    const forward = (res: Response, out: Awaited<ReturnType<typeof saleGrant>>): void => {
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        // The repository's own envelope, as it answered: a refusal there reaches the caller unchanged.
        res.status(out.status).json(out.body);
    };

    // `repository_url` and `repository_public_key` link a repository this node does not know yet, as
    // the grant's `repository` object does: the questions are read before the first sale.
    // The same on the two other reads by query: the author's offer and the revoke (aimeat_package_sale
    // offers repository_link on every action, and the node MCP tool uses it on every action).
    const repositoryOf = (q: Record<string, unknown>): unknown => {
        const url = str(q.repository_url);
        const key = str(q.repository_public_key);
        return url || key ? { node_id: str(q.repository), url, public_key: key } : str(q.repository);
    };
    router.get('/v1/package-sales/config-needs', ...operatorOnly, async (req, res) => {
        forward(res, await saleConfigNeeds(deps, repositoryOf(req.query), str(req.query.group_id)));
    });

    router.put('/v1/package-sales/entitlements', ...operatorOnly, async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        forward(res, await saleGrant(deps, body.repository, str(body.group_id), str(body.node_id), body));
    });

    router.delete('/v1/package-sales/entitlements', ...operatorOnly, async (req, res) => {
        forward(res, await saleRevoke(deps, repositoryOf(req.query), str(req.query.group_id), str(req.query.node_id)));
    });

    // The author's terms, read as a seller before this node prices the package (services/packages/sale/package-offer.ts).
    router.get('/v1/package-sales/author-offer', ...operatorOnly, async (req, res) => {
        forward(res, await saleOffer(deps, repositoryOf(req.query), str(req.query.group_id)));
    });

    // A claim code for a sale the shop makes outside this node's checkout (services/packages/sale/package-claims.ts).
    router.put('/v1/package-sales/claims', ...operatorOnly, async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        forward(res, await saleClaim(deps, body.repository, str(body.group_id), body));
    });

    // ── The selling node: what it sells, at its own price (services/packages/sale/package-sale-catalogue.ts) ──
    router.get('/v1/package-sales/catalogue', ...operatorOnly, async (_req, res) => {
        res.json(success(config.nodeId, { entries: await readCatalogue(storage) }));
    });

    router.put('/v1/package-sales/catalogue', ...operatorOnly, async (req, res) => {
        const out = await setCatalogueEntry(storage, { owner: req.auth!.owner }, (req.body ?? {}) as Record<string, unknown>);
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { entry: out.entry }));
    });

    // The operator reviews what the version on sale can do; new sales open while it stays that.
    router.post('/v1/package-sales/catalogue/review', ...operatorOnly, async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const out = await reviewSale(deps, req.auth!.owner, str(body.repository), str(body.group_id));
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { entry: out.entry, reviewed: out.latest }));
    });

    router.get('/v1/package-sales/requests', ...operatorOnly, async (_req, res) => {
        res.json(success(config.nodeId, { requests: await readRequests(storage) }));
    });

    router.post('/v1/package-sales/requests/:id/decision', ...operatorOnly, async (req, res) => {
        const out = await decideSaleRequest(deps, req.params.id as string, req.body?.decision);
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, { request: out.request }));
    });

    // ── The selling node: a buyer, signed in here, reads what they would buy and what they hold ──
    // The node reads the author's terms for the buyer, node to node: the buyer never has an account
    // on the repository (Jouni, 2026-10-01).
    // commerce:buy, the word aimeat_package_buy asks, so an agent reaches the same thing on both doors.
    const signedIn = [requireAuth(), requireLocalSession(), requireScope('commerce:buy')];
    router.get('/v1/package-sales/offer', ...signedIn, async (req, res) => {
        const out = await buyerOfferView(deps, str(req.query.repository), str(req.query.group_id));
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, out.view, [{ description: 'Buy it', method: 'POST', url: '/v1/commerce/checkout-sessions' }]));
    });

    router.get('/v1/package-sales/subscriptions', ...signedIn, async (req, res) => {
        const mine = await subscriptionsOf(storage, req.auth!.owner);
        const requests = (await readRequests(storage)).filter(r => r.buyer === req.auth!.owner);
        res.json(success(config.nodeId, { subscriptions: mine.map(s => ({ ...s, payment: s.payment ? { handler: s.payment.handler } : undefined })), requests }));
    });

    router.put('/v1/package-sales/subscriptions/auto-renew', ...signedIn, async (req, res) => {
        // An agent that turns it on is named on the subscription: each renewal is its purchase.
        const who = callerOf(req, config.nodeId, storage);
        const out = await changeAutoRenew(deps, req.auth!.owner, (req.body ?? {}) as Record<string, unknown>,
            who.kind === 'agent' ? who.principal : null);
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details)); return; }
        res.json(success(config.nodeId, { auto_renew: out.auto_renew, updates_until: out.updates_until }));
    });

    // ── The buying node: its operator redeems a claim code with this node's own key ──────────────
    router.post('/v1/package-claims', ...operatorOnly, async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        forward(res, await claimPackageHere(deps, body.repository, str(body.group_id), str(body.code)));
    });
}
