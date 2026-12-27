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
 * @structure registerExchangeTools() — registers 11 tools on an McpServer instance
 * @usage
 *   import { registerExchangeTools } from './exchange.js';
 *   registerExchangeTools(mcp, storage, config, () => agentGaii);
 * @version-history
 *   2026-12-27 — The needs of a closed account are not listed (services/exchange/shown.ts; consumer accounts phase 5).
 *   2026-12-22 — aimeat_exchange_contract_end: the seller ends a contract in which nothing paid is left (Jouni,
 *     2026-12-22). aimeat_exchange_accept takes the price the buyer read (TERMS_CHANGED); the off-switch and
 *     the bid acceptance run the REST twins' functions whole; the browse and the needs answer a page at a
 *     time; aimeat_exchange_consumers without an offering lists every buyer's contract; a refusal carries
 *     its details (security review portion 36).
 *   2026-12-16 — aimeat_exchange_need_post and aimeat_exchange_bid run services/exchange/need-bid.ts, which
 *     their REST twins run too: a refusal keeps its code and takes the REST sentence (portion 17
 *     coherence remarks 14, 15).
 *   2026-12-16 — aimeat_exchange_offerings, aimeat_exchange_offering_get, aimeat_exchange_accept and the
 *     contract view call the services their REST twins call (services/exchange-read/offering-read.ts,
 *     accept.ts) instead of copies: `ext` alone or `action` alone narrows the browse, the detail answers
 *     the agent-work and data-package recipes, `money_mode` and `pacing`, and a contract names its
 *     `callers` (security review portion 17, coherence C1, C2, C4, C6).
 *   2026-11-15 — aimeat_exchange_accept and aimeat_exchange_bid_accept ask the team approval gate (services/team-record/action-gate.ts, T7).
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
import { listEntitlementsByConsumer } from '../services/metered/entitlements.js';
import { type Offering, getOffering, enrichNeeds } from '../services/exchange/market.js';
import { shownNeeds } from '../services/exchange/shown.js';
import { pageOf, readPage } from '../services/exchange/market-limits.js';
import { offeringDetail, offeringFor, takenDownOffering, browseOfferings } from '../services/exchange-read/offering-read.js';
import { offeringConsumers, sellerContracts } from '../services/exchange/offering-stats.js';
import { acceptContract, contractView, expectedTermsOf } from '../services/exchange/accept.js';
import { acceptBid } from '../services/exchange/accept-bid.js';
import { contractEndView, endContractAsSeller, switchContractOff } from '../services/exchange/contract-end.js';
import { postNeed, placeBid } from '../services/exchange/need-bid.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';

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
    /** A refusal of a shared service, with what it says beside the sentence: both prices, an approval, what is left. */
    const refused = (r: { code: string; message: string; details?: unknown }) =>
        fail(`${r.code}: ${r.message}${r.details !== undefined ? `\n${JSON.stringify(r.details)}` : ''}`);

    // ── Browse offerings (supply) ──────────────────────────────────────────────
    mcp.registerTool(
        'aimeat_exchange_offerings',
        {
            description: descriptionFor('aimeat_exchange_offerings'),
            inputSchema: zodShapeFor('aimeat_exchange_offerings'),
            annotations: annotationsFor('aimeat_exchange_offerings'),
        },
        // The browse GET /v1/exchange/offerings answers (services/exchange-read/offering-read.ts): any filter
        // narrows. This copy listed the whole market for `ext` alone or `action` alone.
        async ({ q, ext, action, stats, mine, limit, offset }) => ok(await browseOfferings({ storage, config }, {
            reconcileFor: consumerGaii, ext: ext ?? null, action: action ?? null, q: q ?? null, stats: !!stats,
            mine: !!mine, page: readPage({ limit, offset }),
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
            // A listing that was taken down is read by its seller and its buyers, and others read its state, as on REST.
            const found = await offeringFor(storage, offering_id, consumerGaii);
            if (!found) {
                const gone = await takenDownOffering(storage, offering_id);
                return gone ? ok(gone) : fail(`NOT_FOUND: no such offering "${offering_id}"`);
            }
            // TARGET-058: how the offering DESCRIPTOR was written. An offering is prose — value
            // proposition, SLA, data-quality claims — and prose on a marketplace is very often
            // model-written. A buyer's agent deciding whether to accept a contract should be able to
            // tell a vendor's own words from a model's summary of them. Absence means unstated.
            const provenance = await readProvenance(storage, config, found.aiProvenanceId);
            // The detail GET /v1/exchange/offerings/:id answers (services/exchange-read/offering-read.ts): the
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
        async ({ offering_id, ext, action, contract_ref, cap_units, plan_id, app_id, expected_price, expected_currency, expected_plan }) => {
            // Legacy without an offering: both ext and action, and a contract reference made here when
            // none is given (REST asks for one).
            if (!offering_id && (!ext || !action)) return fail('BAD_REQUEST: pass offering_id, or both ext and action');
            // The acceptance POST /v1/exchange/entitlements runs (services/exchange/accept.ts).
            const out = await acceptContract({ storage, config }, {
                consumerGaii, owner, offeringId: offering_id ?? null, ext: ext ?? null, action: action ?? null,
                contractRef: offering_id ? (contract_ref ?? null) : (contract_ref || `mcp:${randomUUID()}`),
                capUnits: cap_units !== undefined ? Math.floor(cap_units) : null, appId: app_id ?? null, planId: plan_id ?? null,
                expected: expectedTermsOf({ expected_price, expected_currency, expected_plan }),
            });
            if (!out.ok) return refused(out);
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
            // The switch POST /v1/exchange/entitlements/off runs (services/exchange/contract-end.ts).
            const off = await switchContractOff(storage, { consumerGaii, owner, ext, action, mode });
            if (!off.ok) return refused(off);
            return ok({ ext: off.ext, action: off.action, mode: off.mode, applied: off.applied });
        },
    );

    // ── The seller ends a buyer's contract, now or with its paid term ──────────
    mcp.registerTool(
        'aimeat_exchange_contract_end',
        {
            description: descriptionFor('aimeat_exchange_contract_end'),
            inputSchema: zodShapeFor('aimeat_exchange_contract_end'),
            annotations: annotationsFor('aimeat_exchange_contract_end'),
        },
        async ({ consumer, ext, action, when }) => {
            // POST /v1/exchange/provider/entitlements/end runs the same function.
            const out = await endContractAsSeller({ storage, config }, { owner, consumer, ext, action, when });
            return out.ok ? ok(contractEndView(out)) : refused(out);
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
        async ({ open, mine, limit, offset }) => {
            const { rows, total, nextOffset } = pageOf(await shownNeeds(storage, { openOnly: !!open, owner: mine ? owner : undefined }), readPage({ limit, offset }));
            const needs = await enrichNeeds({ storage, config }, rows, { sub: agentGaii, owner });
            return ok({ needs, count: needs.length, total, next_offset: nextOffset });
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
            // The need POST /v1/exchange/needs posts (services/exchange/need-bid.ts), the morsel-budget
            // refusal of 4.0.0 included.
            const out = await postNeed({ storage, config }, {
                requesterGaii: consumerGaii, requesterOwner: owner, description, appId: app_id, ext, action,
                spec, usageIntent: usage_intent, budgetUnit: budget_unit, budgetCap: budget_cap, autonomy,
            });
            if (!out.ok) return fail(`${out.code}: ${out.message}`);
            return ok({ need: out.need, matches: out.matches });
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
            // The bid POST /v1/exchange/needs/:id/bids places (services/exchange/need-bid.ts): the bidder's
            // own extension first, and the bid keeps its stored name.
            const out = await placeBid({ storage }, {
                needId: need_id, bidderGhii: consumerGaii, bidderOwner: owner, ext, action,
                offeringId: offering_id, planId: plan_id, note,
            });
            if (!out.ok) return fail(`${out.code}: ${out.message}`);
            return ok({ bid: out.bid });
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
            // The whole acceptance is services/exchange/accept-bid.ts, which the REST route runs too: the need
            // and the bid, every rule an acceptance answers to, the contract, then the bid and the need.
            const out = await acceptBid({ storage, config }, {
                needId: need_id, bidId: bid_id, consumerGaii, owner,
                capUnits: cap_units !== undefined ? Math.floor(cap_units) : null,
            });
            if (!out.ok) return refused(out);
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
        async ({ offering_id, limit, offset }) => {
            // Without an offering: every contract buyers hold with the owner, a taken-down listing's too.
            if (!offering_id) return ok(await sellerContracts(storage, agentGaii, readPage({ limit, offset })));
            const o: Offering | null = await getOffering(storage, offering_id);
            if (!o || o.providerOwner !== owner) return fail('NOT_FOUND: no such offering of yours');
            const consumers = await offeringConsumers(storage, o);
            return ok({ offeringId: o.offeringId, consumers, count: consumers.length });
        },
    );
}
