/**
 * @file src/mcp/exchange.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP EXCHANGE marketplace tools (TARGET-045 over MCP): the agent-facing surface for the
 *   two-sided data-service market. Consumer side — browse OFFERINGs, read one in full (I/O schema +
 *   call-recipe + stats), ACCEPT a contract (mint a metered entitlement for the CALLER), list the
 *   caller's own contracts, pause/revoke one, post + browse NEEDs, and accept a bid. Provider side —
 *   bid on a need with an action the caller's extension owns, and see who holds contracts against an
 *   offering. Every tool mirrors the REST handlers in src/routes/exchange.ts + exchange-market.ts,
 *   calling the SAME services (exchange-market.ts, metered-entitlements.ts) — no new business logic.
 *   Pricing is ALWAYS authoritative from the provider action (resolveActionPricing), so a consumer can
 *   never undercut the provider. The consumer/requester identity is the caller's resolved GAII (never
 *   from input). Scope gates (exchange:read / exchange:write) are enforced by the per-session
 *   registration filter (catalog/scopes.ts) — stricter than the requireAuth-only REST routes on purpose.
 * @structure registerExchangeTools() — registers 10 tools on an McpServer instance
 * @usage
 *   import { registerExchangeTools } from './exchange.js';
 *   registerExchangeTools(mcp, storage, config, () => agentGaii);
 * @version-history
 *   2026-12-16 — aimeat_exchange_offerings, aimeat_exchange_offering_get, aimeat_exchange_accept and the
 *     contract view call the services their REST twins call (services/exchange/offering-read.ts,
 *     accept.ts) instead of copies: `ext` alone or `action` alone narrows the browse, the detail answers
 *     the agent-work and data-package recipes, `money_mode` and `pacing`, and a contract names its
 *     `callers` (security review portion 17, coherence C1, C2, C4, C6).
 *   2026-11-15 — aimeat_exchange_accept and aimeat_exchange_bid_accept ask the team approval gate (services/team/action-gate.ts, T7).
 *   2026-10-25 — aimeat_exchange_bid names the bidder's own extension through services/component-address.ts (own first) and keeps its stored name (owner namespaces wish, secaudit2026oct22).
 *     The legacy aimeat_exchange_accept finds the extension the same way and keys the contract by the stored name; the offering's call recipe encodes that name as one path segment and names the invoke tool's `extension_name` field.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   v1.6.1 — 2026-10-13 — aimeat_exchange_offering_get states an ext action's toll through
 *     extActionDeclaredToll, as the REST detail does.
 *   v1.6.0 — 2026-10-12 — aimeat_exchange_accept prices an extension action with resolveExtActionPricing,
 *     as REST does, so an action in the 4.0.0 form (its own tollMorsels) is contracted, not NOT_PRICED.
 *     aimeat_exchange_need_post refuses budget_unit "morsels" from 4.0.0 with MORSEL_PRICE_REMOVED, as
 *     POST /v1/exchange/needs does; it had stored it.
 *   v1.5.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa): offerings and contracts are presented as REST presents them
 *     (presentOffering, presentContractTerms), with `toll_morsels` and the morsel figures as deprecated
 *     mirrors until 4.0.0; the budget floor names pacing (budgetFloorText).
 *   2026-10-06 —aimeat_exchange_accept and aimeat_exchange_need_post register the catalog's schema
 *     (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.4.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.4.0 — 2026-08-01 — TARGET-058 Phase 4: aimeat_exchange_offering_get returns the offering
 *     descriptor's provenance record. A listing is prose — value proposition, SLA, data-quality
 *     claims — and a buyer's agent deciding whether to accept a contract should be able to tell a
 *     vendor's own words from a model's summary of them.
 *   v1.3.0 — 2026-07-27 — Contract-lifecycle reads target the CONTRACT explicitly (readContractForCall),
 *     so minting and the off-switch never act on a provider's grant.
 *   v1.2.0 — 2026-07-21 — need_post carries usage_intent; needs listings enriched with the requesting app's
 *     name/description (enrichNeeds) so a provider can judge who they'd serve.
 *   v1.1.0 — 2026-07-21 — accept by `offering_id` (ext-action AND app-tool kinds, via resolveOfferingPricing);
 *     offering_get surfaces the pinned app-tool interface schema + WebMCP call recipe (Gap 1 cross-app selling).
 *   v1.0.0 — 2026-07-20 — Initial EXCHANGE MCP surface (offerings/accept/contracts/off/needs/bid/consumers)
 */
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { localAccountName } from '../utils/gaii.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { readProvenance } from '../services/ai/provenance-result.js';
import {
    readContractForCall, listEntitlementsByConsumer, pauseEntitlement, revokeEntitlement,
} from '../services/metered/entitlements.js';
import {
    type Offering, type Need, type Bid,
    newNeedId, newBidId, getOffering, getOfferingWithMeta, matchOfferings,
    putNeed, getNeed, parseNeedSpec, listNeeds, putBid, getBid, acceptBid,
    offeringConsumers, enrichNeeds, presentOffering,
} from '../services/exchange/market.js';
import { offeringDetail, browseOfferings } from '../services/exchange/offering-read.js';
import { acceptContract, contractView } from '../services/exchange/accept.js';
import { legacyMorselFieldsLive, MORSEL_PRICE_FIELDS_REMOVED_IN } from '../config/pacing.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { findExtension } from '../services/component/address.js';

function ownerOf(gaii: string): string {
    return localAccountName(gaii);
}

export function registerExchangeTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
): void {
    const agentGaii = getAgentGaii();
    const owner = localAccountName(agentGaii);
    // The consumer/requester identity is the CALLER's own resolved GAII (never from input), so a caller
    // can only accept/post/off/bid on their own behalf — the same guarantee resolveIdentity gives REST.
    const consumerGaii = agentGaii;

    const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
    const fail = (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true as const });

    // ── Browse offerings (supply) ──────────────────────────────────────────────
    mcp.registerTool(
        'aimeat_exchange_offerings',
        {
            description: descriptionFor('aimeat_exchange_offerings'),
            inputSchema: zodShapeFor('aimeat_exchange_offerings'),
            annotations: annotationsFor('aimeat_exchange_offerings'),
        },
        // The browse GET /v1/exchange/offerings answers (services/exchange/offering-read.ts): any filter
        // narrows. This copy listed the whole market for `ext` alone or `action` alone.
        async ({ q, ext, action, stats }) => ok(await browseOfferings({ storage, config }, {
            reconcileFor: consumerGaii, ext: ext ?? null, action: action ?? null, q: q ?? null, stats: !!stats,
        })),
    );

    // ── One offering in full (detail + I/O schema + call-recipe + stats) ────────
    mcp.registerTool(
        'aimeat_exchange_offering_get',
        {
            description: descriptionFor('aimeat_exchange_offering_get'),
            inputSchema: zodShapeFor('aimeat_exchange_offering_get'),
            annotations: annotationsFor('aimeat_exchange_offering_get'),
        },
        async ({ offering_id }) => {
            const found = await getOfferingWithMeta(storage, offering_id);
            if (!found) return fail(`NOT_FOUND: no such offering "${offering_id}"`);
            // TARGET-058: how the offering DESCRIPTOR was written. An offering is prose — value
            // proposition, SLA, data-quality claims — and prose on a marketplace is very often
            // model-written. A buyer's agent deciding whether to accept a contract should be able to
            // tell a vendor's own words from a model's summary of them. Absence means unstated.
            const provenance = await readProvenance(storage, config, found.aiProvenanceId);
            // The detail GET /v1/exchange/offerings/:id answers (services/exchange/offering-read.ts): the
            // call recipe of every kind, `money_mode` and the pacing. This copy knew two kinds, so an
            // agent-work or data-package offering answered the extension recipe, and it said no money mode.
            return ok({ ...(await offeringDetail({ storage, config }, found.offering)), ...provenance });
        },
    );

    // ── Accept a contract → mint a metered entitlement for the caller ───────────
    mcp.registerTool(
        'aimeat_exchange_accept',
        {
            description: descriptionFor('aimeat_exchange_accept'),
            // The catalog's schema, which now carries offering_id and these bounds (secaudit 2026-10 follow-up, Part B).
            inputSchema: zodShapeFor('aimeat_exchange_accept'),
            annotations: annotationsFor('aimeat_exchange_accept'),
        },
        async ({ offering_id, ext, action, contract_ref, cap_units, plan_id, app_id }) => {
            // Legacy without an offering: both ext and action, and a contract reference made here when
            // none is given (REST asks for one).
            if (!offering_id && (!ext || !action)) return fail('BAD_REQUEST: pass offering_id, or both ext and action');
            // The acceptance POST /v1/exchange/entitlements runs (services/exchange/accept.ts).
            const out = await acceptContract({ storage, config }, {
                consumerGaii, owner, offeringId: offering_id ?? null, ext: ext ?? null, action: action ?? null,
                contractRef: offering_id ? (contract_ref ?? null) : (contract_ref || `mcp:${randomUUID()}`),
                capUnits: cap_units !== undefined ? Math.floor(cap_units) : null, appId: app_id ?? null, planId: plan_id ?? null,
            });
            if (!out.ok) return fail(`${out.code}: ${out.message}`);
            return ok({ entitlement: contractView(config, out.entitlement) });
        },
    );

    // ── List the caller's own contracts (consumer side) ────────────────────────
    mcp.registerTool(
        'aimeat_exchange_contracts',
        {
            description: descriptionFor('aimeat_exchange_contracts'),
            inputSchema: zodShapeFor('aimeat_exchange_contracts'),
            annotations: annotationsFor('aimeat_exchange_contracts'),
        },
        async () => {
            const mine = await listEntitlementsByConsumer(storage, consumerGaii);
            // The view GET /v1/exchange/entitlements answers, `callers` included (services/exchange/accept.ts).
            return ok({ entitlements: mine.map(e => contractView(config, e)), count: mine.length });
        },
    );

    // ── Pause / revoke one of the caller's own contracts ───────────────────────
    mcp.registerTool(
        'aimeat_exchange_contract_off',
        {
            description: descriptionFor('aimeat_exchange_contract_off'),
            inputSchema: zodShapeFor('aimeat_exchange_contract_off'),
            annotations: annotationsFor('aimeat_exchange_contract_off'),
        },
        async ({ ext, action, mode }) => {
            const ent = await readContractForCall(storage, consumerGaii, ext, action);
            if (!ent || ownerOf(ent.consumerGaii) !== owner) {
                return fail('NOT_FOUND: no entitlement of yours for that capability');
            }
            const applied = mode === 'revoke'
                ? await revokeEntitlement(storage, consumerGaii, ext, action)
                : await pauseEntitlement(storage, consumerGaii, ext, action);
            return ok({ ext, action, mode, applied });
        },
    );

    // ── Browse needs (demand) ──────────────────────────────────────────────────
    mcp.registerTool(
        'aimeat_exchange_needs',
        {
            description: descriptionFor('aimeat_exchange_needs'),
            inputSchema: zodShapeFor('aimeat_exchange_needs'),
            annotations: annotationsFor('aimeat_exchange_needs'),
        },
        async ({ open, mine }) => {
            const needs = await enrichNeeds(storage, await listNeeds(storage, { openOnly: !!open, owner: mine ? owner : undefined }));
            return ok({ needs, count: needs.length });
        },
    );

    // ── Post a need ────────────────────────────────────────────────────────────
    mcp.registerTool(
        'aimeat_exchange_need_post',
        {
            description: descriptionFor('aimeat_exchange_need_post'),
            // The catalog's schema, which now carries usage_intent and these bounds (secaudit 2026-10 follow-up, Part B).
            inputSchema: zodShapeFor('aimeat_exchange_need_post'),
            annotations: annotationsFor('aimeat_exchange_need_post'),
        },
        async ({ description, app_id, ext, action, spec, usage_intent, budget_unit, budget_cap, autonomy }) => {
            // The refusal POST /v1/exchange/needs answers: a morsel budget is a 3.x unit name, removed in
            // MORSEL_PRICE_FIELDS_REMOVED_IN. This tool stored it on 4.0.0 while the route refused it.
            if (budget_unit === 'morsels' && !legacyMorselFieldsLive()) {
                return fail(`MORSEL_PRICE_REMOVED: a budget in morsels was removed in ${MORSEL_PRICE_FIELDS_REMOVED_IN}. Morsels set the pace of use and are not a price: set the budget in money. Each offering states its own pacing amount.`);
            }
            const now = new Date().toISOString();
            const need: Need = {
                needId: newNeedId(),
                requesterGaii: consumerGaii,
                requesterOwner: owner,
                appId: app_id,
                ext: ext || null, action: action || null,
                description,
                spec: parseNeedSpec(spec),
                usageIntent: usage_intent || null,
                budgetUnit: budget_unit ?? null, budgetCap: budget_cap !== undefined ? Math.floor(budget_cap) : null,
                autonomy: autonomy === 'auto' ? 'auto' : 'supervised',
                state: 'open', createdAt: now, updatedAt: now,
            };
            await putNeed(storage, need);
            // Surface offerings that already satisfy it (accept directly, no bid needed).
            const matches = await matchOfferings(storage, { ext: need.ext, action: need.action, text: need.description });
            return ok({ need, matches: matches.slice(0, 10).map(o => presentOffering(config, o)) });
        },
    );

    // ── Bid on a need (provider) ───────────────────────────────────────────────
    mcp.registerTool(
        'aimeat_exchange_bid',
        {
            description: descriptionFor('aimeat_exchange_bid'),
            inputSchema: zodShapeFor('aimeat_exchange_bid'),
            annotations: annotationsFor('aimeat_exchange_bid'),
        },
        async ({ need_id, ext, action, plan_id, note, offering_id }) => {
            const n = await getNeed(storage, need_id);
            if (!n) return fail(`NOT_FOUND: no such need "${need_id}"`);
            if (n.state !== 'open') return fail(`NEED_CLOSED: need is ${n.state}`);
            // The bidder's own first (services/component/address.ts); the bid keeps the stored name.
            const extRec = await findExtension(storage, ext, owner, 'manage');
            if (!extRec || extRec.installedBy !== owner) return fail('FORBIDDEN: bid only with an action your extension owns');
            ext = extRec.name;
            if (!extRec.actions.find(a => a.id === action)) return fail(`NOT_FOUND: action "${action}" not found on "${ext}"`);
            const bid: Bid = {
                bidId: newBidId(), needId: n.needId,
                bidderGhii: consumerGaii, bidderOwner: owner,
                offeringId: offering_id || null, ext, action,
                planId: plan_id || null, note: note ?? '',
                state: 'open', createdAt: new Date().toISOString(),
            };
            await putBid(storage, bid);
            return ok({ bid });
        },
    );

    // ── Accept a bid → mint the entitlement (requester side) ───────────────────
    mcp.registerTool(
        'aimeat_exchange_bid_accept',
        {
            description: descriptionFor('aimeat_exchange_bid_accept'),
            inputSchema: zodShapeFor('aimeat_exchange_bid_accept'),
            annotations: annotationsFor('aimeat_exchange_bid_accept'),
        },
        async ({ need_id, bid_id, cap_units }) => {
            const n = await getNeed(storage, need_id);
            if (!n || n.requesterOwner !== owner) return fail('NOT_FOUND: no such need of yours');
            const bid = await getBid(storage, n.needId, bid_id);
            if (!bid || bid.state !== 'open') return fail('NOT_FOUND: no such open bid');

            // The rest of the acceptance is services/exchange/market.ts: resolve the capability,
            // price it, carry the spend already on an existing contract, create the entitlement with
            // the action's own pacing toll, then move the bid and the need. Written out here, this
            // copy had lost the toll — the same capability burned morsels per call through one door
            // and ran free through the other, on what the consumer thinks is one contract.
            const out = await acceptBid({ storage, config }, {
                needId: n.needId, bidId: bid.bidId, consumerGaii, owner,
                capUnits: cap_units !== undefined ? Math.floor(cap_units) : null,
            });
            if (!out.ok) return fail(`${out.code}: ${out.message}`);
            return ok({ entitlement_id: out.entitlementId, ext: out.ext, action: out.action, unit: out.unit, pricing: out.pricing });
        },
    );

    // ── Provider lineage: who holds contracts against my offering ──────────────
    mcp.registerTool(
        'aimeat_exchange_consumers',
        {
            description: descriptionFor('aimeat_exchange_consumers'),
            inputSchema: zodShapeFor('aimeat_exchange_consumers'),
            annotations: annotationsFor('aimeat_exchange_consumers'),
        },
        async ({ offering_id }) => {
            const o: Offering | null = await getOffering(storage, offering_id);
            if (!o || o.providerOwner !== owner) return fail('NOT_FOUND: no such offering of yours');
            const consumers = await offeringConsumers(storage, o);
            return ok({ offeringId: o.offeringId, consumers, count: consumers.length });
        },
    );
}
