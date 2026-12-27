/**
 * @file mcp/packages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Installing a component package from the node's own MCP surface.
 *
 *   WHY THIS FILE EXISTS. The five `aimeat_package_*` tools were declared in the catalog and listed
 *   on the appdev surface, but nothing ever registered them HERE — they were implemented on the two
 *   connector doors only. So an agent talking to this node's `/v1/mcp`, including the person's own
 *   chat, could read the catalog entry for a package tool and never be handed the tool. Installing
 *   is the one of them a conversation actually needs: it is how a package that ships with the node
 *   becomes this person's own copy, and until now it was reachable over HTTP and nowhere else.
 *
 *   ONE IMPLEMENTATION. The work is services/packages/install/package-install.ts, the same function
 *   POST /v1/packages/:groupId/install calls. This file resolves who is asking and renders the
 *   answer; it decides nothing the HTTP door does not.
 *
 *   THE SCOPE IS THE GATE. `packages:write` is what the route requires, and TOOL_SCOPES carries the
 *   same word here, so an agent without it is not handed the tool at all.
 * @structure registerPackageTools(mcp, storage, config, getAgentGaii, peers, sessionScopes, caller) — registers
 *   aimeat_package_list, aimeat_package_get, aimeat_package_status_set, aimeat_package_install,
 *   aimeat_package_instances, aimeat_package_fork, aimeat_package_instance_set,
 *   aimeat_package_check_updates, aimeat_package_repository, aimeat_package_entitlements,
 *   aimeat_package_distribution.
 * @usage import { registerPackageTools } from './packages.js';
 * @version-history
 *   2026-12-27 — aimeat_package_buy auto_renew stops a renewal while packages are off and does not turn one on,
 *     as the route does (changeAutoRenew; security review portion U8).
 *   2026-12-26 — aimeat_package_status_set says whether the caller is an operator, who puts back a version
 *     an operator withdrew (security review portion 63, decision U4-3). aimeat_package_withdraw says the
 *     same, so an operator's agent withdraws a bad version as the route already lets it.
 *   2026-12-26 — aimeat_package_check_updates is refused while the operator has packages turned off
 *     (services/feature-switch/switch.ts; security review portion U8).
 *   2026-12-23 — aimeat_package_get names the places an install makes in the language of the owner's
 *     account, as GET /v1/packages/:groupId does.
 *   2026-12-17 — aimeat_package_offer get asks isOfferAuthor, as the REST read does (secaudit portion 28, F-88fbe66a7a).
 *   2026-12-20 — aimeat_package_repository's list lines carry `languages`, a set's from the whole list (catalogueLine(e, entries)).
 *   2026-12-14 — aimeat_package_check_updates counts the default repository as a source with federation off,
 *     as the daily package-upstream-check does; it refused a node whose only source was that repository.
 *   2026-12-12 — aimeat_package_buy: catalogue_buy and catalogue_renew take auto_renew, and catalogue_auto_renew
 *     stops the automatic renewal or turns it on again (catalogue-buy.ts autoRenewFromCatalogue).
 *   2026-12-11 — aimeat_package_buy: catalogue_buy, catalogue_renew and catalogue_complete buy a Get apps package for
 *     this AIMEAT at its seller (catalogue-buy.ts); aimeat_package_repository's entries carry `place_sale`.
 *   2026-12-05 — A set install answers `places`, `fill` and `next_step`; aimeat_package_instances answers
 *     `sets`; aimeat_package_instance_set takes `set_id`, `remove` and `dry_run`: it removes a set install
 *     (services/install/set-remove.ts) or one installed package (package-remove.ts).
 *   2026-12-05 — aimeat_package_install and aimeat_package_update take `dependency_instances`; install takes
 *     `new_install_name` for a set's second, separate install.
 *   2026-12-05 — aimeat_package_install answers `dependencies` (the packages named in expects.packages, the
 *     copy the apps use), and install and update take the federation peers to fetch one (package-dependencies.ts).
 *   2026-12-05 — aimeat_package_get answers `catalog`, as GET /v1/packages/:groupId does.
 *   2026-12-04 — aimeat_package_distribution: AIMEAT groups, the same service as /v1/package-distribution/groups
 *     (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap).
 *   2026-12-03 — aimeat_package_repository without node_id reads the catalogue of the repository the
 *     node's settings name (one line per package, or one package in full with group_id), and
 *     aimeat_package_pull takes `repository: true` (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn).
 *   2026-11-28 — aimeat_package_entitlements: action rebind calls rebindNodeGrants, as POST
 *     /v1/package-entitlements/:nodeId/rebind does, and list names each grant's key state (secaudit2026nov26).
 *   2026-11-13 — aimeat_package_list filters by category, as GET /v1/packages does (unit 3b).
 *   2026-11-04 — The running scheduler is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveScheduler (codebase analysis 2026-11-03, item D-i).
 *   2026-10-31 — aimeat_package_get passes `config`: the operator's read of a sold package is written
 *     to the operator trail in the author's account.
 *   2026-10-31 — aimeat_package_price_set and aimeat_package_sales (an author sells their own package to
 *     accounts of this node); aimeat_package_buy without `repository` lists, opens the checkout of and
 *     reports the purchases of such a package; aimeat_package_list takes `for_sale`
 *     (services/packages/sale/package-account-sale.ts).
 *   2026-10-29 — aimeat_package_install names each extension component installed switched off and
 *     waiting for an operator, `extension_code_awaiting_operator` (secaudit2026oct26 round 8c).
 *   2026-10-27 — The grant tool passes config.securityProfile to the node link (secaudit2026oct26,
 *     linkPackagePeer-no-peerUrlRefusal).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — aimeat_package_compose and aimeat_package_compose_set ask the publish gate as their
 *     REST routes do: a new group asked public by an agent without publish:public is created private
 *     and the answer carries `publish_request` (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-17 — aimeat_package_get reads with the session's auth, so a 'members' or 'organism:<id>'
 *     package is answered by services/audience.ts (plan doc-mvcn6c7e4e5q, V3.7).
 *   2026-10-16 — A catch-all failure carries the caught error (withCaughtError, mcp/tool-fault.ts): an internal exception is logged, reported and answered with a sentence instead of its text (QA audit E5-01, D2-01).
 *   2026-10-08 — aimeat_package_buy attributes the session to the agent (AI visibility).
 *   2026-10-06 — aimeat_package_buy's auto_renew names the agent on the subscription, so each renewal is
 *     held to its daily purchase limit (secaudit 2026-10 follow-up, A6).
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.15.0 — 2026-10-05 — aimeat_package_instance_set turns automatic updates on only with
 *     packages:install-code (secaudit 2026-10, PKG-12).
 *   v1.14.0 — 2026-10-04 — aimeat_package_install takes `grant_apps` and answers `app_grants`.
 *   v1.13.0 — 2026-10-02 — aimeat_package_withdraw (package sale design, phase 5: T6).
 *   v1.12.0 — 2026-10-02 — aimeat_package_compose_set (a set to sell, with its dry run); aimeat_package_compose
 *     answers `new_version`; aimeat_package_install installs a set for the owner and takes
 *     `organism_names`. Package sale design, phase 4.
 *   v1.11.0 — 2026-10-01 — aimeat_package_get answers `sheet` (what the package gives, its data, agents,
 *     schedules, guides and questions); aimeat_package_install answers `agents_proposed`.
 *   v1.10.0 — 2026-09-30 — aimeat_package_compose takes `include_skills` (the composer's own skills
 *     bound to the apps travel, default true); aimeat_package_install answers `warnings`, naming a
 *     skill left out because the owner has one of that name of their own.
 *   v1.9.0 — 2026-09-29 — aimeat_package_check_updates runs with federation off when an install set named a repository.
 *   v1.9.0 — 2026-10-02 — aimeat_package_offer (the author's terms) and aimeat_package_buy (a purchase on
 *     the selling node: offer, checkout, renew, subscriptions, auto_renew). Package sale design, phase 3.
 *   v1.8.0 — 2026-09-29 — aimeat_package_sellers: the nodes that sell your packages with no token.
 *   v1.7.0 — 2026-09-28 — aimeat_package_config_needs: the questions a shop asks before payment.
 *   v1.6.0 — 2026-09-28 — aimeat_package_entitlements takes `node` and registers an unknown node as a
 *     packages-only peer with the grant (install packages, phase 5).
 *   v1.5.0 — 2026-09-28 — aimeat_package_instance_set, aimeat_package_check_updates,
 *     aimeat_package_repository and aimeat_package_entitlements: the package repository, both sides.
 *   v1.4.1 — 2026-09-28 — install takes `config`, each part's config (services/packages/compose/package-config.ts).
 *   v1.4.0 — 2026-09-28 — install takes `mode` (managed | editable); aimeat_package_instances lists
 *     the owner's installed copies and aimeat_package_fork releases a managed one
 *     (services/packages/install/package-managed.ts).
 *   v1.3.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.3.0 — 2026-09-25 — install and update go through installOrRequest / updateOrRequest: without
 *     the words a memory part needs, the answer is a request for the owner, as on the HTTP door.
 *   v1.2.0 — 2026-09-24 — install and update hand the session's scopes to the service, which asks
 *     them for a memory component that writes into the owner's memory, as the HTTP door does.
 *   v1.1.1 — 2026-09-12 — resolveGhii takes the node here too. These tools passed the AGENT's GAII
 *     as the fallback identity, so a missing owner record would have filed the package under the
 *     agent rather than the person it acted for. wish-identity-gate-sees-resolveghii.
 *   v1.1.0 — 2026-09-05 — list, get and status_set join install, because install alone was a step
 *     with no way in and no way out: an agent could not name the group id install requires without
 *     listing, and could not make its own package installable, since a package is created private
 *     and the status door existed on no MCP or CLI surface at all.
 *   v1.0.0 — 2026-08-23 — Initial: install, so a chat can turn a shipped package into an owned copy.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { withCaughtError } from './tool-fault.js';
import type { AimeatConfig } from '../config.js';
import { featureOff } from '../services/feature-switch/switch.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { installOrRequest, updateOrRequest, requestedBody } from '../services/packages/install/package-install-requests.js';
import { listPackagesFor, getPackageFor, listInstancesFor } from '../services/packages/compose/package-read.js';
import { forkPackageInstance, setPackageInstance } from '../services/packages/install/package-managed.js';
import { refreshInstalledPackages, hasPackageSource, NO_PACKAGE_SOURCE } from '../services/packages/peer/package-upstream-refresh.js';
import { listEntitlements, grantEntitlement, revokeEntitlement } from '../services/packages/sale/package-entitlements.js';
import { rebindNodeGrants } from '../services/packages/sale/package-grant-keys.js';
import {
    listGroups, getGroup, createGroup, renameGroup, deleteGroup, addMember, removeMember, distributePackage, stopPackage,
} from '../services/packages/distribution/distribution-groups.js';
import { isOperatorCaller } from '../services/operator/override.js';
import { packageConfigNeeds } from '../services/packages/compose/package-config-needs.js';
import { packageSheet } from '../services/packages/compose/package-sheet.js';
import { catalogOf } from '../services/packages/catalogue/package-catalog.js';
import { listSellers, addSeller, removeSeller } from '../services/packages/sale/package-sellers.js';
import { toolError } from './tool-error.js';
import { setPackageVersionStatus } from '../services/packages/compose/package-create.js';
import { composeWithPublishGate, composeSetWithPublishGate } from '../services/packages/compose/package-publish-ask.js';
import { pullPackage, listRepositoryPackages } from '../services/packages/peer/package-pull.js';
import { catalogueFor, catalogueLine } from '../services/packages/catalogue/default-repository.js';
import { buyFromCatalogue, finishCatalogueBuy, autoRenewFromCatalogue } from '../services/packages/catalogue/catalogue-buy.js';
import type { PeerInfo } from '../services/federation.js';
import { nodeContext } from '../services/node/context.js';
import { resolveGhii } from '../utils/ghii-resolver.js';
import { localAccountName } from '../utils/gaii.js';
import { agentAttribution } from '../services/visibility/attribution.js';
import { readOffer, setOffer, publicOffer, isOfferAuthor } from '../services/packages/sale/package-offer.js';
import { buyerOfferView } from '../services/packages/sale/package-sale-checkout.js';
import { subscriptionsOf, readRequests, changeAutoRenew } from '../services/packages/sale/package-sale-catalogue.js';
import { createSession } from '../commerce/session-service.js';
import { setAccountPrice, saleView, salesOf, refundPurchase, purchasesOf, listForSale, listingFor, buyLine } from '../services/packages/sale/package-account-sale.js';
import { readAccountSale } from '../services/packages/sale/package-account-entitlement.js';
import { PACKAGE_ACCOUNT_KIND } from '../services/packages/sale/package-account-checkout.js';
import { bundleInstallOf, installSetForOwner } from '../services/install/bundle-owner.js';
import { ownerLanguage } from '../services/install/set-texts.js';
import { withdrawVersion } from '../services/packages/compose/package-withdrawals.js';
import { INSTALL_CODE_SCOPE } from '../services/packages/install/package-approvals.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { ownerSetInstalls } from '../services/install/set-view.js';
import { removeSetInstall, clearSetExamples } from '../services/install/set-remove.js';
import { removePackageInstance } from '../services/packages/install/package-remove.js';

/** A package row as a conversation needs it: what it is, not every byte it holds. */
function packageSummary(pkg: { packageGroupId: string; name: string; author: string; version: string; status: string; visibility: string; description: string; category: string; tags: string[]; components: { id: string; type: string; label: string }[] }) {
    return {
        group_id: pkg.packageGroupId,
        name: pkg.name,
        author: pkg.author,
        version: pkg.version,
        status: pkg.status,
        visibility: pkg.visibility,
        description: pkg.description,
        category: pkg.category,
        tags: pkg.tags,
        components: pkg.components.map(c => ({ id: c.id, type: c.type, label: c.label })),
    };
}

/**
 * The package sale tools (package sale design, phase 3): the author's offer on a repository, and a
 * buyer's purchase on the node that sells. The same services GET/PUT /v1/packages/:groupId/offer,
 * GET /v1/package-sales/offer, POST /v1/commerce/checkout-sessions and /v1/package-sales/subscriptions call.
 */
function registerPackageSaleTools(
    mcp: McpServer, storage: Storage, config: AimeatConfig, getAgentGaii: () => string, ownerOf: () => string,
    peers: Map<string, PeerInfo>,
    /** The session caller's operator answer (services/caller-context.ts operator()). */
    isOperator: () => Promise<boolean>,
): void {
    const text = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v) }] });

    mcp.registerTool('aimeat_package_offer', { description: descriptionFor('aimeat_package_offer'), inputSchema: zodShapeFor('aimeat_package_offer'), annotations: annotationsFor('aimeat_package_offer') }, async ({ group_id, action, terms, state }) => {
        if (action === 'get') {
            // The author's own read, as on GET /v1/packages/:groupId/offer: anyone else learns nothing.
            const offer = await readOffer(storage, group_id);
            return offer && await isOfferAuthor(storage, offer, ownerOf()) ? text({ ...publicOffer(offer), all_terms: offer.terms }) : { ...toolError('NO_OFFER', 'This package has no offer. Ask its author to set the terms it is sold on.') };
        }
        const out = await setOffer(storage, { owner: ownerOf(), isOperator: false }, group_id, { terms, state });
        if (!out.ok) return { ...toolError(out.code, out.message) };
        return text({ ...publicOffer(out.offer), all_terms: out.offer.terms });
    });

    mcp.registerTool('aimeat_package_buy', { description: descriptionFor('aimeat_package_buy'), inputSchema: zodShapeFor('aimeat_package_buy'), annotations: annotationsFor('aimeat_package_buy') }, async (input) => {
        const deps = { storage, config, peers };
        const owner = ownerOf();
        const repository = input.repository ?? '';
        const groupId = input.group_id ?? '';
        if (input.action === 'subscriptions') {
            const subs = await subscriptionsOf(storage, owner);
            return text({ subscriptions: subs.map(s => ({ ...s, payment: s.payment ? { handler: s.payment.handler } : undefined })), requests: (await readRequests(storage)).filter(r => r.buyer === owner) });
        }
        // No repository: a package its author sells to accounts of this node (package-account-sale.ts).
        if (input.action === 'purchases') return text({ purchases: await purchasesOf(storage, owner) });
        if (!repository && (input.action === 'offer' || input.action === 'checkout')) {
            if (!groupId) return { ...toolError('INVALID_INPUT', 'group_id names the package to buy.') };
            const listed = await listingFor(storage, groupId);
            if (!listed) return { ...toolError('NOT_FOR_SALE', `${groupId} is not sold by its author on this node. With a repository, name it in \`repository\`.`) };
            if (input.action === 'offer') return text(listed.listing);
            const line = buyLine(listed.sale);
            if (!line) return { ...toolError('NOT_FOR_SALE', `${groupId} is listed and not sold now.`) };
            try {
                const session = await createSession(storage, config, {
                    buyerOwner: owner, buyerIdentity: getAgentGaii(), currency: line.currency as string,
                    attribution: agentAttribution({ gaii: getAgentGaii() }),
                    items: [{ kind: PACKAGE_ACCOUNT_KIND, app: groupId }],
                });
                return text({
                    session_id: session.id, total: session.total, currency: session.currency, expires_at: session.expiresAt,
                    next_step: `Complete the payment with aimeat_checkout_complete (session_id ${session.id}). Once paid, install it with aimeat_package_install { group_id: "${groupId}" }.`,
                });
            } catch (err) {
                const e = err as { code?: string; message?: string };
                return withCaughtError(toolError(e.code ?? 'CHECKOUT_FAILED', e.message ?? String(err)), err);
            }
        }
        // A Get apps package bought for this AIMEAT at its seller: the same service POST
        // /v1/package-catalogue/buy and /buy/complete call (services/packages/catalogue/catalogue-buy.ts).
        if (input.action === 'catalogue_buy' || input.action === 'catalogue_renew') {
            const out = await buyFromCatalogue(deps, `${owner}@${config.nodeId}`, { groupId, act: input.action === 'catalogue_renew' ? 'renew' : 'buy', autoRenew: input.auto_renew === true });
            if (!out.ok) return { ...toolError(out.code, out.message) };
            const data: Record<string, unknown> = { ...out };
            delete data.ok;
            return text({
                ...data,
                next_step: data.test_money
                    ? `The seller runs test money: finish it with aimeat_package_buy { action: "catalogue_complete", group_id: "${groupId}", purchase: "${data.purchase}", test_money: true }.`
                    : 'Give your owner the url: they pay on the seller\'s card page and come back to the package\'s page in Get apps, which finishes the purchase and opens the install.',
            });
        }
        if (input.action === 'catalogue_complete') {
            const out = await finishCatalogueBuy(deps, `${owner}@${config.nodeId}`, { groupId, purchase: input.purchase ?? '', stripeSession: input.stripe_session, testMoney: input.test_money === true });
            if (!out.ok) return { ...toolError(out.code, out.message) };
            const data: Record<string, unknown> = { ...out };
            delete data.ok;
            return text({ ...data, next_step: `Install it with aimeat_package_install, as a free package from Get apps (pull it first with repository: true).` });
        }
        if (input.action === 'catalogue_auto_renew') {
            if (typeof input.auto_renew !== 'boolean') return { ...toolError('INVALID_INPUT', 'auto_renew is true (on) or false (stop).') };
            const out = await autoRenewFromCatalogue(deps, { by: `${owner}@${config.nodeId}`, operator: await isOperator() }, { groupId, autoRenew: input.auto_renew });
            if (!out.ok) return { ...toolError(out.code, out.message) };
            const data: Record<string, unknown> = { ...out };
            delete data.ok;
            return text(data);
        }
        if (input.action === 'auto_renew') {
            // Every MCP session is an agent: it is named on the subscription, and each renewal is its purchase.
            const out = await changeAutoRenew(deps, owner, { repository, group_id: groupId, node_id: input.node_id, auto_renew: input.auto_renew }, getAgentGaii());
            return out.ok ? text(out) : { ...toolError(out.code, out.message) };
        }
        const view = await buyerOfferView(deps, repository, groupId);
        if (!view.ok) return { ...toolError(view.code, view.message) };
        if (input.action === 'offer') return text(view.view);
        const buy = view.view.buy as { currency: string };
        try {
            const session = await createSession(storage, config, {
                buyerOwner: owner, buyerIdentity: getAgentGaii(), currency: buy.currency,
                attribution: agentAttribution({ gaii: getAgentGaii() }),
                items: [{
                    kind: 'package', agent: repository, app: groupId,
                    offer_id: input.action === 'renew' ? `renew:${input.node_id ?? ''}` : 'buy',
                    input: { ...(input.node ? { node: input.node } : {}), ...(input.auto_renew ? { auto_renew: true } : {}) },
                }],
            });
            return text({
                session_id: session.id, total: session.total, currency: session.currency, expires_at: session.expiresAt,
                next_step: session.total > 0
                    ? `Complete the payment with aimeat_checkout_complete (session_id ${session.id}); the sale is carried out when it is paid.`
                    : `Nothing to pay: complete it with aimeat_checkout_complete (session_id ${session.id}).`,
            });
        } catch (err) {
            const e = err as { code?: string; message?: string };
            return withCaughtError(toolError(e.code ?? 'CHECKOUT_FAILED', e.message ?? String(err)), err);
        }
    });

    // The author's side of a sale to accounts of this node: the same services PUT /v1/packages/:groupId/price,
    // GET /v1/packages/:groupId/sales and POST .../sales/:order/refund call (package-account-sale.ts).
    mcp.registerTool('aimeat_package_price_set', { description: descriptionFor('aimeat_package_price_set'), inputSchema: zodShapeFor('aimeat_package_price_set'), annotations: annotationsFor('aimeat_package_price_set') }, async ({ group_id, price, state, preview }) => {
        const out = await setAccountPrice({ storage, config }, { owner: ownerOf() }, group_id, { price, state, preview });
        return out.ok ? text({ sale: saleView(out.sale) }) : { ...toolError(out.code, out.message) };
    });

    mcp.registerTool('aimeat_package_sales', { description: descriptionFor('aimeat_package_sales'), inputSchema: zodShapeFor('aimeat_package_sales'), annotations: annotationsFor('aimeat_package_sales') }, async ({ group_id, action, order }) => {
        if (action === 'refund') {
            if (!order) return { ...toolError('INVALID_INPUT', 'order names the purchase to refund (from action list).') };
            const out = await refundPurchase({ storage, config }, { owner: ownerOf() }, group_id, order);
            return out.ok ? text(out.refund) : { ...toolError(out.code, out.message) };
        }
        const out = await salesOf(storage, { owner: ownerOf() }, group_id);
        return out.ok ? text(out.view) : { ...toolError(out.code, out.message) };
    });
}

export function registerPackageTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    peers: Map<string, PeerInfo> = new Map(),
    sessionScopes: string[] = [],
    /** The session's caller (services/caller-context.ts): what this session answers for when a
     *  component writes into the owner's memory. */
    caller: () => CallerContext,
): void {
    /** The owner this agent acts for. Never a caller-supplied id. */
    const ownerOf = (): string => {
        const gaii = getAgentGaii();
        return localAccountName(gaii);
    };
    registerPackageSaleTools(mcp, storage, config, getAgentGaii, ownerOf, peers, () => caller().operator());
    /** The session caller under a name no handler's own `caller` shadows. */
    const sessionCaller = caller;
    /** What this session answers for when a component writes into the owner's memory: the session
     *  caller's roles and scopes, read per call. */
    const grant = (): { roles: string[]; scopes: string[] } => {
        const session = caller();
        return { roles: [...session.roles], scopes: [...session.scopes] };
    };

    mcp.registerTool('aimeat_package_list', { description: descriptionFor('aimeat_package_list'), inputSchema: zodShapeFor('aimeat_package_list'), annotations: annotationsFor('aimeat_package_list') }, async ({ search, author, status, for_sale, category }) => {
        // The packages their authors sell to accounts here, as listings with the price (GET /v1/packages?for_sale=true).
        // `category` filters both lists, as on the route (unit 3b).
        if (for_sale === true) {
            const sold = await listForSale(storage, { search, author, category });
            return { content: [{ type: 'text' as const, text: JSON.stringify({ total: sold.total, packages: sold.packages }) }] };
        }
        const result = await listPackagesFor(storage, ownerOf(), { search, author, status, category });
        return {
            content: [{
                type: 'text' as const,
                text: JSON.stringify({
                    total: result.total,
                    packages: result.packages.map(packageSummary),
                }),
            }],
        };
    });

    mcp.registerTool('aimeat_package_get', { description: descriptionFor('aimeat_package_get'), inputSchema: zodShapeFor('aimeat_package_get'), annotations: annotationsFor('aimeat_package_get') }, async ({ group_id }) => {
        // The session's own auth, so audience.ts sees the agent (an organism that admits only listed
        // agents refuses the rest) for a 'members' or 'organism:<id>' package (plan V3.7).
        const pkg = await getPackageFor(storage, group_id, caller().auth, config);
        // A package its author sells: without a purchase, its listing and price, as GET /v1/packages/:groupId answers.
        const sale = await readAccountSale(storage, group_id);
        if (!pkg) {
            const listed = await listingFor(storage, group_id);
            if (listed) return { content: [{ type: 'text' as const, text: JSON.stringify(listed.listing) }] };
            return {
                content: [{ type: 'text' as const, text: `NOT_FOUND: Package not found: ${group_id}` }],
                isError: true,
            };
        }
        // The "what you get" sheet, the same one GET /v1/packages/:groupId answers (services/packages/compose/package-sheet.ts).
        return { content: [{ type: 'text' as const, text: JSON.stringify({ ...packageSummary(pkg), catalog: catalogOf(pkg.manifest), sheet: packageSheet(pkg, config, await ownerLanguage(storage, caller().ownerGhii)), ...(sale ? { sale: saleView(sale), entitled: true } : {}) }) }] };
    });

    mcp.registerTool('aimeat_package_compose', { description: descriptionFor('aimeat_package_compose'), inputSchema: zodShapeFor('aimeat_package_compose'), annotations: annotationsFor('aimeat_package_compose') }, async (args) => {
        const owner = ownerOf();
        // Behind the publish gate, as POST /v1/packages/compose (services/packages/compose/package-publish-ask.ts).
        const out = await composeWithPublishGate({ storage, config }, caller(), undefined,
            { owner, ownerGhii: await resolveGhii(storage, owner, config) },
            {
                name: args.name, apps: args.apps, description: args.description, category: args.category,
                tags: args.tags, visibility: args.visibility, status: args.status,
                includeCortex: args.include_cortex, includeSkills: args.include_skills,
                allowExpectations: args.allow_expectations, outcome: args.outcome, prompts: args.prompts,
            });
        if (!out.ok) {
            return {
                content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }],
                isError: true,
            };
        }
        return {
            content: [{
                type: 'text' as const,
                text: JSON.stringify({
                    ...packageSummary(out.package),
                    expects: out.expects,
                    notes: out.notes,
                    new_version: out.newVersion === true,
                    // Created, not public yet: the owner approves (its next_step says what to tell them).
                    ...out.asked,
                }),
            }],
        };
    });

    // A set to sell: the same service POST /v1/packages/compose-set calls.
    mcp.registerTool('aimeat_package_compose_set', { description: descriptionFor('aimeat_package_compose_set'), inputSchema: zodShapeFor('aimeat_package_compose_set'), annotations: annotationsFor('aimeat_package_compose_set') }, async (args) => {
        const owner = ownerOf();
        const out = await composeSetWithPublishGate({ storage, config }, caller(), undefined, { owner, ownerGhii: await resolveGhii(storage, owner, config) }, {
            name: args.name, apps: args.apps, title: args.title, organism: args.organism, defaults: args.defaults,
            description: args.description, category: args.category, tags: args.tags, visibility: args.visibility,
            includeCortex: args.include_cortex, includeSkills: args.include_skills, allowExpectations: args.allow_expectations,
            outcome: args.outcome, prompts: args.prompts, dryRun: args.dry_run === true,
        });
        if (!out.ok) return { ...toolError(out.code, out.problems ? `${out.message} ${out.problems.join(' | ')}` : out.message) };
        const { ok, asked, ...answer } = out;
        void ok;
        return { content: [{ type: 'text' as const, text: JSON.stringify({ ...answer, ...asked }) }] };
    });

    mcp.registerTool('aimeat_package_pull', { description: descriptionFor('aimeat_package_pull'), inputSchema: zodShapeFor('aimeat_package_pull'), annotations: annotationsFor('aimeat_package_pull') }, async (args) => {
        const out = await pullPackage({ storage, config, peers }, {
            owner: ownerOf(),
            // An agent acts within its own grant; the operator branch of a pull is a person's
            // decision at a keyboard, so it is not offered here.
            isOperator: false,
        }, {
            groupId: args.group_id, nodeId: args.node_id, sourceUrl: args.source_url,
            trust: args.trust, version: args.version, repository: args.repository === true,
        });

        if (!out.ok) {
            return {
                content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }],
                isError: true,
            };
        }
        if (!out.applied) {
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({ applied: false, reason: out.reason, upstream: out.upstream }),
                }],
            };
        }
        return {
            content: [{
                type: 'text' as const,
                text: JSON.stringify({
                    applied: true, ...packageSummary(out.package), upstream: out.upstream,
                }),
            }],
        };
    });

    mcp.registerTool('aimeat_package_update', { description: descriptionFor('aimeat_package_update'), inputSchema: zodShapeFor('aimeat_package_update'), annotations: annotationsFor('aimeat_package_update') }, async ({ instance_id, dry_run: dryRun, dependency_instances: dependencyInstances }) => {
        const owner = ownerOf();
        const gaii = getAgentGaii();
        const out = await updateOrRequest({ storage, config, peers },
            { owner, ownerGhii: await resolveGhii(storage, owner, config), sub: gaii, ...grant() },
            { instanceId: instance_id, dryRun: dryRun === true, ...(dependencyInstances !== undefined ? { dependencyInstances } : {}) });
        if (!out.ok) {
            return {
                content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }],
                isError: true,
            };
        }
        // Not a failure: the update waits for the owner, and the answer says how it goes on.
        if ('kind' in out) return { content: [{ type: 'text' as const, text: JSON.stringify(requestedBody(out)) }] };
        return { content: [{ type: 'text' as const, text: JSON.stringify(out.answer) }] };
    });

    // Taking a bad version back: the same service POST /v1/packages/:groupId/versions/:version/withdraw calls.
    mcp.registerTool('aimeat_package_withdraw', { description: descriptionFor('aimeat_package_withdraw'), inputSchema: zodShapeFor('aimeat_package_withdraw'), annotations: annotationsFor('aimeat_package_withdraw') }, async ({ group_id, version, reason }) => {
        const out = await withdrawVersion({ storage, config, scheduler: nodeContext().scheduler }, { owner: ownerOf(), isOperator: await caller().operator() }, { groupId: group_id, version, reason });
        if (!out.ok) return { ...toolError(out.code, out.message) };
        return { content: [{ type: 'text' as const, text: JSON.stringify({ withdrawal: out.withdrawal, copies_here: out.copies_here, next_step: 'Publish a fixed version; managed copies receive it as an update.' }) }] };
    });

    mcp.registerTool('aimeat_package_status_set', { description: descriptionFor('aimeat_package_status_set'), inputSchema: zodShapeFor('aimeat_package_status_set'), annotations: annotationsFor('aimeat_package_status_set') }, async ({ group_id, version, status }) => {
        const owner = ownerOf();
        const out = await setPackageVersionStatus({ storage, config },
            { owner, isOperator: await caller().operator() }, { groupId: group_id, version, status });
        if (!out.ok) {
            return {
                content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }],
                isError: true,
            };
        }
        return { content: [{ type: 'text' as const, text: JSON.stringify(packageSummary(out.package)) }] };
    });
    mcp.registerTool('aimeat_package_install', { description: descriptionFor('aimeat_package_install'), inputSchema: zodShapeFor('aimeat_package_install'), annotations: annotationsFor('aimeat_package_install') }, async ({ group_id, label, version, dry_run: dryRun, mode, config: installConfig, organism_names: organismNames, grant_apps: grantApps, dependency_instances: dependencyInstances, new_install_name: newInstallName }) => {
        // Packages install under the OWNER, so resolve the agent's owner and never a supplied id.
        const gaii = getAgentGaii();
        const owner = localAccountName(gaii);
        const ownerGhii = await resolveGhii(storage, owner, config);

        // A package that carries an install bundle is a set (services/install/bundle-owner.ts), the
        // same branch POST /v1/packages/:groupId/install takes.
        const setDeps = { storage, config, peers, scheduler: nodeContext().scheduler ?? undefined };
        if (await bundleInstallOf(setDeps, group_id, owner)) {
            const set = await installSetForOwner(setDeps, { owner, sub: gaii, ownerGhii, ...grant() }, {
                groupId: group_id, config: installConfig, organismNames, dryRun: dryRun === true, grantApps,
                ...(newInstallName !== undefined ? { newInstallName } : {}),
            });
            if (!set.ok) return { ...toolError(set.code, set.problems ? `${set.message} ${set.problems.join(' | ')}` : set.message) };
            // A finished install answers what it made and what to do next, as POST /v1/packages/:groupId/install does.
            if (set.kind === 'set-installed') {
                return { content: [{ type: 'text' as const, text: JSON.stringify({
                    set: true, kind: set.kind, set_id: set.state.set_id, continued: set.continued, places: set.state.places, fill: set.state.fill, next_step: set.state.next_step,
                    record: set.record, warnings: set.warnings, agents_proposed: set.agents_proposed,
                }) }] };
            }
            const { ok, ...shown } = set;
            void ok;
            return { content: [{ type: 'text' as const, text: JSON.stringify({ set: true, ...shown }) }] };
        }

        const out = await installOrRequest(
            { storage, config, scheduler: nodeContext().scheduler ?? undefined, peers },
            { owner, sub: gaii, ownerGhii, ...grant() },
            { groupId: group_id, label, version, dryRun: dryRun === true, mode, config: installConfig, grantApps, dependencyInstances },
        );

        if (!out.ok) {
            return {
                content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }],
                isError: true,
            };
        }

        if (out.kind === 'dry-run') {
            return { content: [{ type: 'text' as const, text: JSON.stringify(out.preview) }] };
        }

        // Not a failure: the install waits for the owner, the same 202 the HTTP door answers.
        if (out.kind === 'requested') {
            return { content: [{ type: 'text' as const, text: JSON.stringify(requestedBody(out)) }] };
        }

        // The registered names are the addresses that matter afterwards: an app component installs
        // under its own filename, and that is what a front page or a link has to point at.
        return {
            content: [{
                type: 'text' as const,
                text: JSON.stringify({
                    instance_id: out.instance.id,
                    label: out.instance.label,
                    package: out.instance.packageGroupId,
                    version: out.instance.packageVersion,
                    mode: out.instance.mode ?? 'editable',
                    components: out.instance.installedComponents.map(c => ({
                        component_id: c.componentId, type: c.type, registered_as: c.registeredAs,
                    })),
                    ...(out.warnings.length ? { warnings: out.warnings } : {}),
                    // Each waits on the owner's open items; approving it creates the agent.
                    ...(out.agentsProposed?.length ? { agents_proposed: out.agentsProposed } : {}),
                    // The owner's grant recorded for each app, when the install approved them.
                    ...(out.appGrants ? { app_grants: out.appGrants } : {}),
                    // Extension components installed switched off, each waiting for an operator's one press.
                    ...(out.awaitingOperator ? { extension_code_awaiting_operator: out.awaitingOperator } : {}),
                    // The packages this one names in expects.packages: the copy its apps use, and which this install installed.
                    ...(out.dependencies ? { dependencies: out.dependencies } : {}),
                }),
            }],
        };
    });

    // The installed copies. aimeat_package_update and aimeat_package_fork both take an instance id,
    // and without this list a conversation could not name one.
    mcp.registerTool('aimeat_package_instances', { description: descriptionFor('aimeat_package_instances'), inputSchema: zodShapeFor('aimeat_package_instances'), annotations: annotationsFor('aimeat_package_instances') }, async ({ group_id, status }) => {
        const result = await listInstancesFor(storage, ownerOf(), { packageGroupId: group_id, status, limit: 200 });
        // The owner's set installs, as GET /v1/instances answers them (services/install/set-view.ts).
        const sets = !status || status === 'installed'
            ? (await ownerSetInstalls({ storage, config }, ownerOf())).filter(s => !group_id || s.group_id === group_id) : [];
        return {
            content: [{
                type: 'text' as const,
                text: JSON.stringify({
                    ...(sets.length ? { sets } : {}),
                    total: result.total,
                    instances: result.instances.map(i => ({
                        instance_id: i.id,
                        label: i.label,
                        package: i.packageGroupId,
                        version: i.packageVersion,
                        status: i.status,
                        mode: i.mode ?? 'editable',
                        ...(i.forkedAt ? { forked_at: i.forkedAt } : {}),
                        installed_at: i.installedAt,
                        components: i.installedComponents.map(c => ({
                            component_id: c.componentId, type: c.type, registered_as: c.registeredAs,
                        })),
                    })),
                }),
            }],
        };
    });

    // The owner's own choices about an install: its label, and whether the daily check updates it.
    mcp.registerTool('aimeat_package_instance_set', { description: descriptionFor('aimeat_package_instance_set'), inputSchema: zodShapeFor('aimeat_package_instance_set'), annotations: annotationsFor('aimeat_package_instance_set') }, async ({ instance_id, set_id, remove, clear_examples: clearExamples, dry_run: dryRun, label, auto_update }) => {
        // A set install: take its remaining example rows away, or remove it. The same services
        // POST /v1/set-installs/:setId/clear-examples and DELETE /v1/set-installs/:setId call (set-remove.ts).
        if (set_id !== undefined) {
            if (clearExamples === true && remove !== true) {
                const out = await clearSetExamples({ storage, config }, { owner: ownerOf() }, set_id);
                if (!out.ok) return { ...toolError(out.code, out.message) };
                const { ok, ...answer } = out;
                void ok;
                return { content: [{ type: 'text' as const, text: JSON.stringify(answer) }] };
            }
            if (remove !== true) return { ...toolError('INVALID_INPUT', 'With set_id, pass clear_examples: true (take away the example rows that are left) or remove: true (remove the install; run it with dry_run: true first and tell your owner what goes and what stays).') };
            const owner = ownerOf();
            const out = await removeSetInstall({ storage, config },
                { owner, ownerGhii: await resolveGhii(storage, owner, config), sub: getAgentGaii(), ...grant() }, set_id, { dryRun: dryRun === true });
            if (!out.ok) return { ...toolError(out.code, out.message) };
            const { ok, ...answer } = out;
            void ok;
            return { content: [{ type: 'text' as const, text: JSON.stringify(answer) }] };
        }
        if (!instance_id) return { ...toolError('INVALID_INPUT', 'Name the installed copy with instance_id, or a set install with set_id (both from aimeat_package_instances).') };
        // Removing one installed package: the same service DELETE /v1/instances/:id calls (package-remove.ts).
        if (remove === true) {
            const owner = ownerOf();
            if (dryRun === true) return { ...toolError('INVALID_INPUT', 'dry_run is for a set install (set_id). An installed package is removed with every part it registered.') };
            const out = await removePackageInstance({ storage, config }, { owner, ownerGhii: await resolveGhii(storage, owner, config), sub: getAgentGaii(), ...grant() }, instance_id, { removeComponents: true });
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ removed: true, instance_id, components_removed: out.componentsRemoved, ...(out.keptRecords ? { kept_records: out.keptRecords } : {}) }) }] };
        }
        // A session is always an agent: auto-update on takes packages:install-code (PKG-12).
        const out = await setPackageInstance(storage, { owner: ownerOf(), mayInstallCode: scopeIsCovered(sessionScopes, INSTALL_CODE_SCOPE) }, instance_id, { label, autoUpdate: auto_update });
        if (!out.ok) return { ...toolError(out.code, out.message) };
        return { content: [{ type: 'text' as const, text: JSON.stringify({ instance_id: out.instance.id, label: out.instance.label, auto_update: out.instance.autoUpdate === true }) }] };
    });

    // What POST /v1/instances/check-updates does, for this owner's installs.
    mcp.registerTool('aimeat_package_check_updates', { description: descriptionFor('aimeat_package_check_updates'), inputSchema: zodShapeFor('aimeat_package_check_updates'),
        annotations: annotationsFor('aimeat_package_check_updates') }, async () => {
            const off = featureOff(config, 'packages');
            if (off) return { ...toolError(off.code, off.message) };
            // With federation off, the default repository and the repository an install set named are
            // still sources (install-set-trust.ts), the same test the daily package-upstream-check makes.
            if (!(await hasPackageSource(storage, config))) {
                return { ...toolError('PACKAGE_FEDERATION_DISABLED', NO_PACKAGE_SOURCE) };
            }
            const outcomes = await refreshInstalledPackages({ storage, config, peers }, { owner: ownerOf() }, { notify: false });
            return { content: [{ type: 'text' as const, text: JSON.stringify({ checked: outcomes.length, outcomes }) }] };
        });

    // What a repository peer serves this node, before pulling one of them.
    mcp.registerTool('aimeat_package_repository', { description: descriptionFor('aimeat_package_repository'), inputSchema: zodShapeFor('aimeat_package_repository'), annotations: annotationsFor('aimeat_package_repository') }, async ({ node_id, group_id, fresh }) => {
        // The repository the settings name: the same read GET /v1/package-catalogue makes.
        if (!node_id) {
            const cat = await catalogueFor({ storage, config, peers }, ownerOf(), { fresh: fresh === true });
            const repoError = cat.repository_error ? { repository_error: cat.repository_error } : {};
            if (group_id) {
                const one = cat.entries.find(e => e.group_id === group_id);
                if (!one) return { ...toolError('NOT_FOUND', `Get apps lists no package ${group_id}.`) };
                return { content: [{ type: 'text' as const, text: JSON.stringify(one) }] };
            }
            return { content: [{ type: 'text' as const, text: JSON.stringify({ repository: cat.repository, ...repoError, packages: cat.entries.map(e => catalogueLine(e, cat.entries)) }) }] };
        }
        const out = await listRepositoryPackages({ storage, config, peers }, node_id);
        if (!out.ok) return { ...toolError(out.code, out.message) };
        return { content: [{ type: 'text' as const, text: JSON.stringify({ node: out.node, packages: out.packages }) }] };
    });

    // On a repository: which nodes a private package is served to, and up to when.
    mcp.registerTool('aimeat_package_entitlements', { description: descriptionFor('aimeat_package_entitlements'), inputSchema: zodShapeFor('aimeat_package_entitlements'), annotations: annotationsFor('aimeat_package_entitlements') }, async ({ group_id, action, node_id, updates_until, channel, note, node }) => {
        const caller = { owner: ownerOf(), isOperator: false };
        // Bind one node's grants to its key: the same service POST /v1/package-entitlements/:nodeId/rebind
        // calls, and an operator is told the way that route tells one (services/operator/override.ts).
        if (action === 'rebind') {
            if (!node_id) return { ...toolError('INVALID_INPUT', 'action "rebind" needs node_id and node: { public_key, url? }.') };
            const out = await rebindNodeGrants(
                { storage, peers, timeoutMs: config.federationTimeoutMs, thisNodeId: config.nodeId, cap: config.packagePeerCap, securityProfile: config.securityProfile, repository: config.packageRepository },
                { owner: caller.owner, isOperator: await isOperatorCaller(storage, sessionCaller().auth) }, { nodeId: node_id, publicKey: node?.public_key, url: node?.url });
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify(out.data) }] };
        }
        if (!group_id) return { ...toolError('INVALID_INPUT', `action "${action}" needs group_id.`) };
        if (action === 'list') {
            const out = await listEntitlements(storage, caller, group_id, peers);
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ entitlements: out.entitlements, repository_role: config.packageRepository }) }] };
        }
        if (!node_id) return { ...toolError('INVALID_INPUT', `action "${action}" needs node_id.`) };
        if (action === 'revoke') {
            const out = await revokeEntitlement(storage, caller, group_id, node_id);
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ revoked: true, node_id }) }] };
        }
        const out = await grantEntitlement(storage, caller, { groupId: group_id, nodeId: node_id, updatesUntil: updates_until, note, channel, node }, peers, { timeoutMs: config.federationTimeoutMs, thisNodeId: config.nodeId, peerCap: config.packagePeerCap, repository: config.packageRepository, securityProfile: config.securityProfile });
        if (!out.ok) return { ...toolError(out.code, out.message) };
        return { content: [{ type: 'text' as const, text: JSON.stringify({ entitlement: out.entitlement, peer_registered: out.peerRegistered === true, peer_pending: out.peerPending === true, repository_role: config.packageRepository }) }] };
    });

    // AIMEAT groups: the same service /v1/package-distribution/groups calls (distribution-groups.ts).
    mcp.registerTool('aimeat_package_distribution', { description: descriptionFor('aimeat_package_distribution'), inputSchema: zodShapeFor('aimeat_package_distribution'), annotations: annotationsFor('aimeat_package_distribution') }, async (input) => {
        const { action, group } = input;
        const text = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v) }] });
        const caller = { owner: ownerOf(), isOperator: await isOperatorCaller(storage, sessionCaller().auth) };
        type Out = { ok: true; data: unknown } | { ok: false; code: string; message: string };
        const answer = (out: Out) => (out.ok ? text(out.data) : { ...toolError(out.code, out.message) });
        if (action === 'list') return answer(await listGroups(storage, caller, { all: input.all === true, ...(input.package ? { package: input.package } : {}) }));
        if (action === 'create') return answer(await createGroup(storage, caller, { name: input.name }));
        if (!group) return { ...toolError('INVALID_INPUT', `action "${action}" needs group.`) };
        switch (action) {
            case 'get': return answer(await getGroup(storage, caller, group));
            case 'rename': return answer(await renameGroup(storage, caller, group, { name: input.name }));
            case 'delete': return answer(await deleteGroup(storage, caller, group));
            case 'add': return answer(await addMember({
                storage, peers, timeoutMs: config.federationTimeoutMs, thisNodeId: config.nodeId, peerCap: config.packagePeerCap,
                repository: config.packageRepository, securityProfile: config.securityProfile,
            }, caller, group, { node_id: input.node_id, url: input.url, public_key: input.public_key }));
            case 'remove':
                if (!input.node_id) return { ...toolError('INVALID_INPUT', 'action "remove" needs node_id.') };
                return answer(await removeMember(storage, caller, group, input.node_id));
            case 'distribute': return answer(await distributePackage(storage, caller, group, { package_group_id: input.package, updates_until: input.updates_until, channel: input.channel }));
            case 'stop':
                if (!input.package) return { ...toolError('INVALID_INPUT', 'action "stop" needs package.') };
                return answer(await stopPackage(storage, caller, group, input.package));
            default: return { ...toolError('INVALID_INPUT', `Unknown action "${String(action)}".`) };
        }
    });

    // The nodes that sell this author's packages with no token: the same service /v1/package-sellers calls.
    mcp.registerTool('aimeat_package_sellers', { description: descriptionFor('aimeat_package_sellers'), inputSchema: zodShapeFor('aimeat_package_sellers'), annotations: annotationsFor('aimeat_package_sellers') }, async ({ action, node_id, node, note }) => {
        const owner = ownerOf();
        const text = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v) }] });
        if (action === 'list') return text({ sellers: await listSellers(storage, owner), repository_role: config.packageRepository });
        if (!node_id) return { ...toolError('INVALID_INPUT', `action "${action}" needs node_id.`) };
        if (action === 'remove') {
            const out = await removeSeller(storage, { owner }, node_id);
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return text({ removed: true, node_id });
        }
        const out = await addSeller({ storage, peers, config }, { owner }, { nodeId: node_id, node, note });
        if (!out.ok) return { ...toolError(out.code, out.message) };
        return text({ seller: out.seller, peer_registered: out.peerRegistered, repository_role: config.packageRepository });
    });

    // The questions a shop asks before payment: the same service GET /v1/packages/:groupId/config-needs calls.
    mcp.registerTool('aimeat_package_config_needs', { description: descriptionFor('aimeat_package_config_needs'), inputSchema: zodShapeFor('aimeat_package_config_needs'), annotations: annotationsFor('aimeat_package_config_needs') }, async ({ group_id }) => {
        const out = await packageConfigNeeds(storage, config, { owner: ownerOf(), isOperator: false }, group_id);
        if (!out.ok) return { ...toolError(out.code, out.message) };
        const { group_id: g, version, bundle, name, questions, defaults, problems } = out;
        return { content: [{ type: 'text' as const, text: JSON.stringify({ group_id: g, version, bundle, name, questions, defaults, problems }) }] };
    });

    // Releasing a managed install: the same service POST /v1/instances/:id/fork calls.
    mcp.registerTool('aimeat_package_fork', { description: descriptionFor('aimeat_package_fork'), inputSchema: zodShapeFor('aimeat_package_fork'), annotations: annotationsFor('aimeat_package_fork') }, async ({ instance_id }) => {
        const out = await forkPackageInstance(storage, { owner: ownerOf() }, instance_id);
        if (!out.ok) return { ...toolError(out.code, out.message) };
        return {
            content: [{
                type: 'text' as const,
                text: JSON.stringify({
                    instance_id: out.instance.id,
                    label: out.instance.label,
                    package: out.instance.packageGroupId,
                    version: out.instance.packageVersion,
                    mode: out.instance.mode,
                    forked_at: out.instance.forkedAt,
                }),
            }],
        };
    });
}
