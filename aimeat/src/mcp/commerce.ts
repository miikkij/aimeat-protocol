/**
 * @file src/mcp/commerce.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP commerce tools (TARGET-033/034 over MCP): the agent-facing surface for
 *   managing its owner's SELLING (PSP credentials — masked, the secret never returns; app-tool
 *   manifests; offer money pricing) and for BUYING through checkout sessions. Every tool wraps an
 *   EXISTING commerce mechanism — the commerce.psp / apps.{appId}.tools memory-record conventions
 *   the sellable resolvers read, the agents.{name}.offers document (published through
 *   services/agent/offers-write.ts, the same function the REST route's publish uses), and
 *   src/commerce/session-service.ts — no new business logic, and no write of its own: every record
 *   this file stores goes through services/memory/write.ts. Ownership is always the CALLER's own
 *   owner (derived from the session GAII, never from
 *   input). Money = integer 6-decimal micro-units through money.ts. Scope gates (commerce:sell /
 *   commerce:buy) are enforced by the per-session registration filter (catalog/scopes.ts).
 *   checkout_complete mints a short-lived JWT for the CALLING agent itself (same identity, no
 *   privilege lift) so callable app-tool fulfillment can authenticate its capability invoke.
 * @structure registerCommerceTools() — registers 9 tools on an McpServer instance
 * @usage
 *   import { registerCommerceTools } from './commerce.js';
 *   registerCommerceTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
 * @version-history
 *   2026-12-07 — aimeat_app_tools_get reads another owner's manifest at the signed-in level on a
 *     closed node, where a public write is stored at that level.
 *   2026-11-28 — aimeat_checkout_delete removes an unfinished checkout session through removeSession,
 *     the service DELETE /v1/commerce/checkout-sessions/:id calls (secaudit2026nov26).
 *   2026-11-21 — aimeat_app_tools_get takes `tool` and answers that one tool's entry
 *     (services/app-tools/one-tool.ts), and reads an owner written `user:alice` as `alice`.
 *   2026-11-20 — aimeat_app_tools_get takes the app's name without `.html` and `owner/name`
 *     (services/app/app-ref.ts); its not-found hint names the nearest manifests first, without `.html`.
 *   2026-11-14 — aimeat_app_tools_get answers the manifest of an app the operator hid as missing to anyone
 *     but its account and the operator, as the WebMCP listing does (services/app/tools-manifest-reach.ts; unit 2b, B12).
 *   2026-10-29 — aimeat_admin_possible_payouts: the operator lists the open possible payouts and marks one
 *     arrived with a reference (secaudit2026oct26 round 8c).
 *   2026-10-27 — aimeat_commerce_beneficiary_payout takes possible_payment_not_arrived and shows the open
 *     possible payouts in the quote (secaudit2026oct26, commerce/beneficiary-payout:settle-error-unrecorded-possible-payment).
 *   2026-10-25 — aimeat_commerce_beneficiary_splits withdraws a split on the owner's own extension by its short name too (withdrawSplit, secaudit2026oct22).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-16 — aimeat_commerce_invoice_set sets the owner's invoice credit for items delivered at
 *     once through commerce/psp-record.ts, the function PUT /v1/commerce/payout/invoice calls.
 *   2026-10-16 — aimeat_commerce_beneficiary_earnings totals every entry and returns the newest `limit`,
 *     with `total` beside `count` (QA audit S8-10).
 *   2026-10-16 — aimeat_commerce_beneficiary_split_set calls declareSplit
 *     (commerce/beneficiary-split-declare.ts), the validation and write POST /v1/commerce/beneficiary-splits
 *     uses: the author is the calling agent, not its owner, a refusal is INVALID_INPUT, and pool mode
 *     needs pool_percent, as on REST (QA audit D2-08).
 *   2026-10-16 — aimeat_commerce_psp_delete refuses with SCREEN_ONLY and the Wallet page link, as psp_set
 *     does: removing the payment secret is the owner's act in person (decision D5), and DELETE
 *     /v1/commerce/payout/stripe, which the connector and CLI tools call, refuses every agent. The two
 *     surfaces now give one answer (QA audit D2-02).
 *   2026-10-16 — A catch-all failure carries the caught error (withCaughtError, mcp/tool-fault.ts): an internal exception is logged, reported and answered with a sentence instead of its text (QA audit E5-01, D2-01).
 *   2026-10-16 — aimeat_commerce_psp_status reports invoice_accept_immediate: whether the owner takes
 *     invoice payment for items delivered at once (QA audit S8-03).
 *   2026-10-11 — aimeat_app_tools_publish stores an old `price.morsels` as the tool's `tollMorsels`,
 *     refuses it from 4.0.0 (legacyToolPriceRefusal), and answers each tool's `toll_morsels`.
 *   2026-10-11 — aimeat_offer_price_set sets the money price and the pacing amount (`toll_morsels`,
 *     `clear_toll`): a morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa). The offers are normalized before the edit, so a stored price.morsels
 *     becomes pacing; price_morsels / clear_morsels are read as the pacing names until 4.0.0 and
 *     refused with MORSEL_PRICE_REMOVED after it. The answer carries tollMorsels, and the old `price`
 *     only as a deprecated mirror.
 *   2026-10-08 — aimeat_checkout_open attributes the session to the agent, so the seller's AI
 *     visibility report counts the purchase as an agent's (services/visibility/attribution.ts).
 *   2026-10-07 — aimeat_app_tools_publish answers `priced` with isToolPriced, so a tool sold only in
 *     `pricesMoney` is reported as priced.
 *   2026-10-06 — aimeat_app_tools_publish and aimeat_offer_price_set register the catalog's schema, which
 *     now carries their bounds (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.8.0 — 2026-10-01 — aimeat_commerce_psp_set refuses and gives the Wallet page link: the payment
 *     secret is screen-only (decision D5), as PUT /v1/commerce/payout/stripe already was for agents.
 *   v1.7.0 — 2026-09-27 — aimeat_app_tools_publish names the app by its filename when the caller left
 *     the extension off (services/app-tools-key.ts), so the answer's app and skus match the stored key.
 *   v1.6.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.6.0 — 2026-09-24 — SECURITY (audit A8-1): aimeat_commerce_beneficiary_approve asks the operator
 *     question of the agent through services/operator-principal.ts, so reading another account's
 *     approval state and recording one take operator:admin; recording keeps its own word too. The role
 *     was read off the owner record, so every agent of an operator holding wallet:read carried it.
 *   v1.5.1 — 2026-09-16 — psp_set and psp_delete store the PSP secrets encrypted
 *     (commerce/psp-secrets.ts); psp_set refuses on a node with no encryption key.
 *   v1.5.0 — 2026-09-13 — A refused write hands back its details with the text, so aimeat_app_tools_publish
 *     and aimeat_offer_price_set can say which field made an ODPS document too long, its length, the cap
 *     and the room left (the shared write refuses it, services/exchange-odps-write.ts). The listing
 *     answer's `skipped` rows carry DUPLICATE_OF when a tool and its extension action list once.
 *   v1.4.0 — 2026-09-13 — aimeat_app_tools_publish answers with an `exchange` block: which tools
 *     listed, which were skipped and why (SCHEMA_REQUIRED, NOT_PRICED, NO_ASSIGNEE ...), and the
 *     warnings (a tool that duplicates a flagged extension action, an ODPS field past its schema cap).
 *     The shared write already reconciled the listings and the report was dropped, so a tool that was
 *     priced and flagged but never listed answered exactly like one that did. aimeat_offer_price_set
 *     carries the same block as soon as services/agent-offers-write.ts passes the write's report on.
 *   v1.3.0 — 2026-08-11 — The last three direct storage writes leave this file. Offer pricing goes
 *     through services/agent-offers-write.ts, the same publish PUT /v1/agents/:name/offers performs.
 *     psp_delete clears the card credentials by MERGING, the way DELETE /v1/commerce/payout/stripe
 *     does, instead of dropping a record that also holds the seller's stablecoin payout address;
 *     psp_status therefore reports `configured` from the credentials rather than from the record's
 *     existence, matching GET /v1/commerce/payout. putOwnerRecord names the commerce word that
 *     actually governs each record, so an agent granted only `commerce:psp` is no longer refused.
 *   Limits aligned with the raised model schemas -- 2026-07-30 -- the tool kept its own max(40) on
 *     `tools`, which shadowed the manifest's raised 200 and refused a 41st tool anyway.
 *   v1.2.0 — 2026-08-11 — putOwnerRecord goes through services/memory-write.ts, so the PSP record
 *     and the app-tool manifest answer to memory's ceilings, archive guard and byte quota. The
 *     authorising permission stays commerce:sell, named through the service rather than replaced.
 *   v1.1.0 — 2026-08-10 — The fulfillment re-issue carries the agent's own scopes.
 *   v1.0.0 — 2026-07-14 — Initial commerce MCP surface (PSP, app-tools, offer pricing, checkout)
 */
import { McpServer } from '@modelcontextprotocol/server';
import { withCaughtError } from './tool-fault.js';
import type { AimeatConfig } from '../config.js';
import { pspSecretHint } from '../commerce/psp-secrets.js';
import { setInvoiceAcceptImmediate } from '../commerce/psp-record.js';
import type { Storage } from '../storage/interface.js';
import { localAccountName } from '../utils/gaii.js';
import { canonicalAppToolsId } from '../services/app/tools-key.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor, shapeResponse } from '../tool-catalog/shape.js';
import { toolsManifestHiddenFrom } from '../services/app/tools-manifest-reach.js';
import { AppToolsDocSchema, appToolsKey, isToolPriced, legacyToolPriceRefusal, normalizeToolPacing, toolTollMorsels } from '../models/app-tool-schemas.js';
import { loadAgentOffers, publishAgentOffers } from '../services/agent/offers-write.js';
import { normalizeOfferPacing, presentOfferPacing, TOLL_MORSELS_MAX } from '../models/offer-schemas.js';
import { legacyMorselFieldsLive, MORSEL_PRICE_DEPRECATION, MORSEL_PRICE_FIELDS_REMOVED_IN } from '../config/pacing.js';
import { integerMicros, isSupportedMoneyCurrency } from '../commerce/money.js';
import { createSession, getSession, completeSession, listSessions, removeSession, CommerceError } from '../commerce/session-service.js';
import { PaymentError } from '../commerce/payment-handlers.js';
import { listSplitsByProvider } from '../commerce/beneficiary-split.js';
import { declareSplit, withdrawSplit } from '../commerce/beneficiary-split-declare.js';
import { listBeneficiaryEntries, listBeneficiaryObligations, totalsOf } from '../commerce/beneficiary-book.js';
import { readApproval, putApproval, beneficiaryEligibility, releaseBeneficiaryShare } from '../commerce/beneficiary-release.js';
import { quoteBeneficiaryPayout, settleBeneficiaryPayout } from '../commerce/beneficiary-payout.js';
import { listOpenPayoutHoldsOnNode, markPayoutHoldArrived, possiblePayoutView } from '../commerce/beneficiary-payout-hold.js';
import type { X402PaymentPayload } from '../commerce/x402-facilitator.js';
import { issueJWT } from '../auth/jwt.js';
import { writeMemoryRecord } from '../services/memory/write.js';
import { exchangeOutcome, type ReconcileReport } from '../services/exchange/projection.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { resolveOperatorAgentName } from '../services/operator/principal.js';
import { appToolManifestIds, resolveToolManifestId } from '../services/app-tools/manifest-read.js';
import { servedAsPublic } from '../services/closed-node-level.js';
import { appDisplayName, appOwnerName, splitAppRef } from '../services/app/app-ref.js';
import { pickManifestTool } from '../services/app-tools/one-tool.js';
import { agentAttribution } from '../services/visibility/attribution.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';

const PSP_KEY = 'commerce.psp';

function ok(data: unknown) {
    return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}
function fail(message: string) {
    return { content: [{ type: 'text' as const, text: message }], isError: true as const };
}
function commerceFail(err: unknown) {
    if (err instanceof CommerceError || err instanceof PaymentError) {
        return fail(`${err.code}: ${err.message}`);
    }
    return withCaughtError(fail(`COMMERCE_ERROR: ${(err as { message?: string }).message ?? 'Unexpected commerce error'}`), err);
}

export function registerCommerceTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    _emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    /** The session's own scopes, for the beneficiary tools' operator and word checks. */
    sessionScopes: string[] = [],
    /** The session's caller (services/caller-context.ts): the agent and its scopes, for the shared
     *  memory write behind putOwnerRecord(), the offers write and the checkout's spend gate. */
    caller: () => CallerContext,
): void {
    // The operator kill switch, honoured here too. routes/commerce.ts:139-146 turns the WHOLE
    // /v1/commerce surface off with a 503 when AIMEAT_COMMERCE_ENABLED=false, and that middleware
    // sits on the router, so it covers the payout routes as well. The MCP tools were registered
    // regardless, so an agent could still write and destroy the seller's payment credentials on a
    // node where the operator had switched commerce off. Not registering them is the same answer
    // the route gives, in this protocol's terms.
    if (!config.commerceEnabled) return;

    const agentGaii = getAgentGaii();
    const owner = localAccountName(agentGaii);
    const ownerGhii = `${owner}@${config.nodeId}`;

    /**
     * Upsert one memory record under the caller's OWNER GHII (the seller identity resolvers read).
     *
     * It goes through the shared write, because a seller's PSP configuration and an app's tool
     * manifest are memory records and answer to memory's rules. Writing them straight to storage
     * meant no archive guard, no value-size ceiling, no key count and no byte quota or overage
     * charge — the manifest in particular is up to 200 entries of unbounded records, so the only
     * thing that would ever have bounded it was the ceiling that was missing.
     *
     * The authorising permission is a commerce word and not memory:write: that is what the owner
     * granted for exactly this, and demanding a memory permission nobody was asked for would refuse
     * a seller who is properly configured. WHICH commerce word is the caller's to say, because the
     * two records do not share one: the PSP credentials ride `commerce:psp` and the app-tool
     * manifest rides `commerce:sell`, exactly as the registration filter has them
     * (tool-catalog/scopes.ts). Naming one for both meant an agent granted only `commerce:psp` had
     * psp_set registered and then had its write refused.
     *
     * Answers the refusal text, or null and the EXCHANGE projection's report when the key is a
     * listing source (the app-tool manifest is; the PSP record is not).
     */
    async function putOwnerRecord(
        key: string, value: Record<string, unknown>, visibility: 'private' | 'public', tags: string[],
        authorisingScope: string,
    ): Promise<{ refusal: string } | { refusal: null; exchange: ReconcileReport | null }> {
        const written = await writeMemoryRecord({ storage, config }, {
            ...caller().principalView, targetGaii: ownerGhii,
        }, {
            key, value, visibility, tags,
            pipeline: 'mcp.commerce',
            ownerScoped: true,
            authorisingScope,
        });
        if (written.ok) return { refusal: null, exchange: written.exchange ?? null };
        // The refusal's details travel with its text: an ODPS_FIELD_TOO_LONG names each field, its length,
        // the cap and the room left there, and a tool call has no other channel to hand them back on.
        return { refusal: `${written.code}: ${written.message}${written.details ? `\n${JSON.stringify(written.details)}` : ''}` };
    }

    // ── Seller: PSP credentials (secret in, masked status out — NEVER the secret) ──

    mcp.registerTool(
        'aimeat_commerce_psp_set',
        {
            description: descriptionFor('aimeat_commerce_psp_set'),
            inputSchema: zodShapeFor('aimeat_commerce_psp_set'),
            annotations: annotationsFor('aimeat_commerce_psp_set'),
        },
        async () => {
            // SCREEN ONLY (decision D5 of the user-journey review, 2026-10-01). A session here is
            // always an agent record, and PUT /v1/commerce/payout/stripe, which the connector and CLI
            // tools call, has refused agents all along (requireRole('owner')); this tool alone stored
            // the secret for one. A key that moves money is set by its owner on the Wallet page, so
            // the tool refuses before anything is read or written and says where that page is.
            return fail(`SCREEN_ONLY: your payment provider's secret key is set by you, signed in yourself, on the Wallet page: ${config.baseUrl.replace(/\/+$/, '')}/v1/profile?tab=wallet . It moves money, so no agent stores it, and it should not pass through a chat.`);
        },
    );

    mcp.registerTool(
        'aimeat_commerce_psp_status',
        {
            description: descriptionFor('aimeat_commerce_psp_status'),
            inputSchema: zodShapeFor('aimeat_commerce_psp_status'),
            annotations: annotationsFor('aimeat_commerce_psp_status'),
        },
        async () => {
            const rec = await storage.getMemory(ownerGhii, PSP_KEY);
            const v = (rec?.value ?? {}) as { provider?: string; secretKey?: unknown; invoiceImmediate?: unknown };
            // Whether the owner takes invoice payment for items delivered at once (QA audit S8-03).
            const invoice_accept_immediate = v.invoiceImmediate === true;
            // `configured` means CREDENTIALS are set, which is what GET /v1/commerce/payout has
            // always reported (`stripe.configured: !!psp.secretKey`). Keying it off the record's
            // existence answered "configured" for a seller whose record holds only the stablecoin
            // payout address and no card credentials at all.
            if (!v.secretKey) return ok({ configured: false, invoice_accept_immediate });
            return ok({ configured: true, provider: v.provider ?? 'unknown', key_hint: pspSecretHint(v.secretKey), updated_at: rec?.updatedAt, invoice_accept_immediate });
        },
    );

    mcp.registerTool(
        'aimeat_commerce_invoice_set',
        {
            description: descriptionFor('aimeat_commerce_invoice_set'),
            inputSchema: zodShapeFor('aimeat_commerce_invoice_set'),
            annotations: annotationsFor('aimeat_commerce_invoice_set'),
        },
        async ({ accept_immediate }) => {
            // The function PUT /v1/commerce/payout/invoice calls (commerce/psp-record.ts): the owner's
            // record, merged, so the card and stablecoin settings survive. The scope check is the
            // registration filter on commerce:sell, the word the route asks.
            const accept = await setInvoiceAcceptImmediate(storage, config, ownerGhii, accept_immediate);
            return ok({ invoice_accept_immediate: accept });
        },
    );

    mcp.registerTool(
        'aimeat_commerce_psp_delete',
        {
            description: descriptionFor('aimeat_commerce_psp_delete'),
            inputSchema: zodShapeFor('aimeat_commerce_psp_delete'),
            annotations: annotationsFor('aimeat_commerce_psp_delete'),
        },
        async () => {
            // SCREEN ONLY, as psp_set above (decision D5). A session here is always an agent record,
            // and DELETE /v1/commerce/payout/stripe, which the connector and CLI tools call, refuses
            // agents (requireRole('owner')). Removing the key stops every card sale of the owner, so
            // it is the owner's act on the Wallet page, the same page that sets it; the tool refuses
            // before anything is read or written (QA audit D2-02). The merge the route performs (the
            // x402 address in the same record survives) stays in the route.
            return fail(`SCREEN_ONLY: your payment provider's secret key is removed by you, signed in yourself, on the Wallet page: ${config.baseUrl.replace(/\/+$/, '')}/v1/profile?tab=wallet . Removing it stops card sales, so no agent does it.`);
        },
    );

    // ── Seller: app-tool manifest (apps.{appId}.tools — the record the resolver + feed read) ──

    mcp.registerTool(
        'aimeat_app_tools_publish',
        {
            description: descriptionFor('aimeat_app_tools_publish'),
            // The catalog's schema, which carries the bounds this tool wrote by hand (secaudit 2026-10 follow-up, Part B).
            inputSchema: zodShapeFor('aimeat_app_tools_publish'),
            annotations: annotationsFor('aimeat_app_tools_publish'),
        },
        async ({ app_id: named, tools, odps, provenance }) => {
            const parsed = AppToolsDocSchema.safeParse({ tools, ...(odps ? { odps } : {}), ...(provenance ? { provenance } : {}) });
            if (!parsed.success) return fail(`INVALID_TOOL_MANIFEST: ${parsed.error.message}`);
            // An old morsel `price` is pacing: refused from 4.0.0, and until then stored as `tollMorsels`.
            const legacyRefusal = legacyToolPriceRefusal(parsed.data);
            if (legacyRefusal) return fail(`${legacyRefusal.code}: ${legacyRefusal.message}`);
            // The app's filename, when the caller named the app without it (services/app/tools-key.ts):
            // the shared write stores it there anyway, and the answer has to name where it went.
            const app_id = await canonicalAppToolsId(storage, ownerGhii, named);
            const key = appToolsKey(app_id);
            const existing = await storage.getMemory(ownerGhii, key);
            const doc = {
                version: ((existing?.value as { version?: number } | undefined)?.version ?? 0) + 1,
                updatedAt: new Date().toISOString(),
                ...(parsed.data.odps ? { odps: parsed.data.odps } : {}),
                ...(parsed.data.provenance ? { provenance: parsed.data.provenance } : {}),
                tools: parsed.data.tools.map(t => normalizeToolPacing(t)),
            };
            const written = await putOwnerRecord(key, doc, 'public', ['commerce', 'app-tools'], 'commerce:sell');
            if (written.refusal !== null) return { content: [{ type: 'text' as const, text: written.refusal }], isError: true };
            // TARGET-050: the manifest is the source of truth for the EXCHANGE listing. The
            // projection is not called here any more — the shared write reconciles it, and calling
            // it again did the same work twice. What it did comes back on the write and is said
            // here: `priced` alone could not tell a listed tool from one skipped for a missing schema.
            return ok({
                app: `${owner}/${app_id}`,
                version: doc.version,
                tools: parsed.data.tools.map((t) => ({
                    sku: `app-tool:${owner}/${app_id}:${t.name}`,
                    name: t.name,
                    fulfillment: t.action_id ? 'call' : 'task',
                    priced: isToolPriced(t),
                    toll_morsels: toolTollMorsels(t),
                })),
                exchange: exchangeOutcome(written.exchange,
                    `POST /v1/exchange/reconcile with {"dry_run": true, "app_id": "${app_id}"}`),
            });
        },
    );

    mcp.registerTool(
        'aimeat_app_tools_get',
        {
            description: descriptionFor('aimeat_app_tools_get'),
            inputSchema: zodShapeFor('aimeat_app_tools_get'),
            annotations: annotationsFor('aimeat_app_tools_get'),
        },
        async ({ app_id: appRef, owner: ownerArg, tool: oneTool }) => {
            // `owner/name` in app_id names the owner when the owner argument is left out; `user:alice`
            // (a skill ref's owner part) names `alice` (services/app/app-ref.ts appOwnerName).
            const prefixed = splitAppRef(appRef);
            const targetOwner = appOwnerName(ownerArg ?? prefixed.owner ?? owner);
            // `lifecycle-central`, `lifecycle-central.html` and `owner/lifecycle-central` all name the
            // stored app (services/app/app-ref.ts); the manifest key carries the stored filename.
            const app_id = await resolveToolManifestId(storage, targetOwner, `${targetOwner}@${config.nodeId}`, appRef);
            const rec = await storage.getMemory(`${targetOwner}@${config.nodeId}`, appToolsKey(app_id));
            // Cross-owner reads require the record to be PUBLIC — a private manifest is
            // indistinguishable from a missing one (mirrors the WebMCP listing gate). The manifest of an
            // app the operator hid reads as missing too, for anyone but its account and the operator, as
            // on GET /v1/memory/:gaii/:key (services/app/tools-manifest-reach.ts).
            const session = caller();
            const hiddenApp = rec ? await toolsManifestHiddenFrom(storage, config, rec.ownerGaii, rec.key, { owner: session.owner, auth: session.auth }) : false;
            if (!rec || hiddenApp || (targetOwner !== owner && !servedAsPublic(config, rec.visibility))) {
                // Name the manifests this owner DOES publish, the ones nearest the name asked first: an
                // agent told only "not found" went off to download the app's HTML to work out what it
                // does. The names are shown without `.html`, as the caller may send them.
                const near = await appToolManifestIds(storage,`${targetOwner}@${config.nodeId}`, targetOwner === owner, config, appRef);
                const hint = near.length
                    ? ` This owner publishes tool manifests for: ${near.join(', ')}.`
                    : '';
                return fail(`APP_TOOLS_NOT_FOUND: app "${targetOwner}/${appDisplayName(prefixed.name)}" declares no ${targetOwner === owner ? '' : 'public '}tool manifest.${hint}`);
            }
            if (oneTool) {
                // One tool's entry: what a caller needs before one call, without every other tool of
                // the app (services/app-tools/one-tool.ts, the CLI dispatch's twin).
                const picked = pickManifestTool(rec.value, oneTool);
                if (!picked.ok) return fail(`TOOL_NOT_FOUND: no tool "${oneTool}" on app "${targetOwner}/${appDisplayName(app_id)}". Its tools: ${picked.names.join(', ') || 'none'}.`);
                return ok({ app: `${targetOwner}/${app_id}`, visibility: rec.visibility, tool: picked.tool });
            }
            return ok({ app: `${targetOwner}/${app_id}`, visibility: rec.visibility, manifest: rec.value });
        },
    );

    // ── Seller: offer money pricing (agents.{name}.offers — same contract as PUT /v1/agents/:name/offers) ──

    mcp.registerTool(
        'aimeat_offer_price_set',
        {
            description: descriptionFor('aimeat_offer_price_set'),
            // The catalog's schema, which carries the bounds this tool wrote by hand (secaudit 2026-10 follow-up, Part B).
            inputSchema: zodShapeFor('aimeat_offer_price_set'),
            annotations: annotationsFor('aimeat_offer_price_set'),
        },
        async ({ agent_name, offer_id, toll_morsels, price_morsels, money_amount_micros, money_currency, clear_toll, clear_morsels, clear_money, visibility, buyers_without_account, per_buyer_daily_limit }) => {
            // The 3.x morsel-price names are read as the pacing amount until MORSEL_PRICE_FIELDS_REMOVED_IN,
            // and refused after it (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
            const legacyLive = legacyMorselFieldsLive();
            if (!legacyLive && (price_morsels !== undefined || clear_morsels)) {
                return fail(`MORSEL_PRICE_REMOVED: price_morsels and clear_morsels were removed in ${MORSEL_PRICE_FIELDS_REMOVED_IN}; a morsel is pacing, not a price. Set toll_morsels (the pacing amount per use) or clear_toll, and money_amount_micros for a money price.`);
            }
            // Ownership: only the caller's OWN owner's agents. The target is resolved from the
            // session owner, never from input, so a foreign agent name simply will not resolve.
            const loaded = await loadAgentOffers({ storage, config }, owner, agent_name);
            if (!loaded.ok) {
                return fail(loaded.code === 'AGENT_NOT_FOUND'
                    ? `AGENT_NOT_FOUND: you have no agent named "${agent_name}"`
                    : `${loaded.code}: ${loaded.message}`);
            }
            // Every offer as the pacing model reads it, so an old price.morsels already stored is pacing
            // before the edit, and the document written back carries no morsel price (the same
            // normalization PUT /v1/agents/:name/offers applies on write).
            const offers = loaded.offers.map((o) => normalizeOfferPacing(o));
            const offer = offers.find((o) => o.id === offer_id);
            if (!offer) return fail(`OFFER_NOT_FOUND: ${offer_id} (agent ${agent_name} has ${offers.length} offer(s))`);

            if (toll_morsels !== undefined || price_morsels !== undefined) {
                const toll = Math.min((toll_morsels ?? 0) + (price_morsels ?? 0), TOLL_MORSELS_MAX);
                if (toll > 0) offer.tollMorsels = toll; else delete offer.tollMorsels;
            }
            if (clear_toll || clear_morsels) delete offer.tollMorsels;
            if (money_amount_micros !== undefined) {
                if (!money_currency || !isSupportedMoneyCurrency(money_currency)) {
                    return fail('CURRENCY_REQUIRED: money_amount_micros needs money_currency (EUR or USD)');
                }
                offer.priceMoney = { amount: integerMicros(money_amount_micros), currency: money_currency };
            }
            if (clear_money) offer.priceMoney = null;
            if (visibility) offer.visibility = visibility;
            // Who may buy it over A2A with no account here (services/a2a/offering.ts), and the daily limit per such buyer.
            if (buyers_without_account !== undefined) offer.buyersWithoutAccount = buyers_without_account;
            if (per_buyer_daily_limit !== undefined) offer.perBuyerDailyLimit = Math.trunc(per_buyer_daily_limit);

            // ONE implementation, and it is not this one. services/agent/offers-write.ts owns the
            // whole-document validation, the version bump, the record shape, the memory rules the
            // record answers to and the change event — the same sequence PUT /v1/agents/:name/offers
            // runs, because publishing an offers document is the same act either way. What stays
            // here is the price edit above and the answer below.
            const published = await publishAgentOffers({ storage, config }, {
                ...caller().principalView,
                pipeline: 'mcp.offer_price_set',
                authorisingScope: 'commerce:sell',
            }, agent_name, offers);
            if (!published.ok) return fail(`${published.code}: ${published.message}${published.details ? `\n${JSON.stringify(published.details)}` : ''}`);
            // The 3.x `price` field mirrors the pacing amount, marked deprecated, until 4.0.0.
            const shown = presentOfferPacing(offer, legacyLive, MORSEL_PRICE_DEPRECATION);
            return ok({
                agent: published.agentName, offer: offer_id,
                tollMorsels: offer.tollMorsels ?? 0, priceMoney: offer.priceMoney ?? null,
                ...(shown.price ? { price: shown.price } : {}),
                visibility: offer.visibility ?? 'private',
                buyersWithoutAccount: offer.buyersWithoutAccount !== false,
                perBuyerDailyLimit: offer.perBuyerDailyLimit ?? 20,
                // Same block PUT /v1/agents/:name/offers answers, once the offers service hands the report on.
                ...('exchange' in published ? { exchange: exchangeOutcome((published.exchange as ReconcileReport | null) ?? null,
                    `POST /v1/exchange/reconcile with {"dry_run": true, "agent": "${published.agentName}"}`) } : {}),
            });
        },
    );

    mcp.registerTool(
        'aimeat_checkout_open',
        {
            description: descriptionFor('aimeat_checkout_open'),
            inputSchema: zodShapeFor('aimeat_checkout_open'),
            annotations: annotationsFor('aimeat_checkout_open'),
        },
        async ({ items, note, currency }) => {
            if (!config.commerceEnabled) return fail('FEATURE_DISABLED: commerce is disabled on this node');
            try {
                const session = await createSession(storage, config, {
                    buyerOwner: owner, buyerIdentity: agentGaii, items, note, currency,
                    attribution: agentAttribution({ gaii: agentGaii }),
                });
                return ok({ session });
            } catch (err) { return commerceFail(err); }
        },
    );

    mcp.registerTool(
        'aimeat_checkout_complete',
        {
            description: descriptionFor('aimeat_checkout_complete'),
            inputSchema: zodShapeFor('aimeat_checkout_complete'),
            annotations: annotationsFor('aimeat_checkout_complete'),
        },
        async ({ session_id, handler }) => {
            if (!config.commerceEnabled) return fail('FEATURE_DISABLED: commerce is disabled on this node');
            try {
                const session = await getSession(storage, ownerGhii, session_id, config);
                if (!session) return fail(`SESSION_NOT_FOUND: ${session_id}`);
                // Callable app-tool fulfillment authenticates its capability invoke with the
                // buyer's token. The MCP layer holds no forwardable bearer, so mint a SHORT-LIVED
                // token for the CALLING AGENT ITSELF (same sub/owner/roles as its session — the
                // node is the token authority; this is re-issuance, not privilege escalation).
                // The agent's own scopes ride along. Omitting them meant a wildcard, so a
                // round trip through fulfillment handed back more authority than the session held.
                const fulfilAgent = await storage.getAgent(agentGaii);
                const callerJwt = await issueJWT(
                    {
                        sub: agentGaii, owner, node: config.nodeId, roles: ['agent'],
                        scopes: fulfilAgent?.defaultScopes ?? config.defaultAgentScopes,
                        mcp_client: 'mcp-commerce-fulfillment',
                    },
                    120,
                );
                // The completing principal, which this call used to omit entirely. Today it is
                // dormant — appSpendRefusal only bites role 'app', and an MCP session is always an
                // agent record — but "a fifth door cannot forget it" is exactly what the per-app
                // spend gate was written for, and this door forgot it. Passing the caller means the
                // day an app-grant or ecosystem principal can open an MCP session, contract:spend
                // and the per-app cap apply here without anyone remembering to come back.
                const completed = await completeSession(storage, config, session, handler, undefined, callerJwt, {
                    ...caller().auth, appGrantId: null,
                });
                return ok({ session: completed });
            } catch (err) { return commerceFail(err); }
        },
    );

    mcp.registerTool(
        'aimeat_checkout_list',
        {
            description: descriptionFor('aimeat_checkout_list'),
            inputSchema: zodShapeFor('aimeat_checkout_list'),
            annotations: annotationsFor('aimeat_checkout_list'),
        },
        async ({ limit, response_format }) => {
            const sessions = await listSessions(storage, ownerGhii, limit ?? 20);
            return ok(shapeResponse('aimeat_checkout_list', response_format, sessions));
        },
    );

    mcp.registerTool(
        'aimeat_checkout_delete',
        {
            description: descriptionFor('aimeat_checkout_delete'),
            inputSchema: zodShapeFor('aimeat_checkout_delete'),
            annotations: annotationsFor('aimeat_checkout_delete'),
        },
        async ({ session_id }) => {
            if (!config.commerceEnabled) return fail('FEATURE_DISABLED: commerce is disabled on this node');
            try {
                // The service DELETE /v1/commerce/checkout-sessions/:id calls (session-service.ts removeSession).
                const removed = await removeSession(storage, ownerGhii, session_id, agentGaii);
                if (!removed) return fail(`SESSION_NOT_FOUND: ${session_id}`);
                return ok({ removed: true, id: session_id });
            } catch (err) { return commerceFail(err); }
        },
    );

    // ── Beneficiary splitting: the SECOND RAKE, taken from the seller's own cut ────
    //
    // The REST surface shipped without these, so configuring a split from a chat meant
    // hand-rolling a bearer token. Every one of them resolves the caller's OWN owner GHII and
    // never accepts a provider id from the argument list: the revenue being given away has to be
    // the giver's, and that is the whole cross-owner question here.

    mcp.registerTool(
        'aimeat_commerce_beneficiary_split_set',
        {
            description: descriptionFor('aimeat_commerce_beneficiary_split_set'),
            inputSchema: zodShapeFor('aimeat_commerce_beneficiary_split_set'),
            annotations: annotationsFor('aimeat_commerce_beneficiary_split_set'),
        },
        async ({ ext, action, mode, pool_percent, roles, beneficiaries, dynamic, capability, state }) => {
            // The validation, the author and the write POST /v1/commerce/beneficiary-splits uses
            // (commerce/beneficiary-split-declare.ts). The author is this session's agent; the split
            // is written for its owner. A refusal is INVALID_INPUT, as on REST.
            const out = await declareSplit(storage, { providerGhii: ownerGhii, createdBy: caller().principal }, {
                ext, action, mode, pool_percent, roles, beneficiaries, dynamic, capability, state,
            });
            if (!out.ok) return fail(`${out.code}: ${out.message}`);
            const split = out.split;
            return ok({
                split,
                note: 'The pool is taken from YOUR cut, after the platform fee and never from the buyer\'s charge. '
                    + 'Shares accrue on every settled call; releasing one needs the beneficiary to be verified.',
            });
        },
    );

    mcp.registerTool(
        'aimeat_commerce_beneficiary_splits',
        {
            description: descriptionFor('aimeat_commerce_beneficiary_splits'),
            inputSchema: zodShapeFor('aimeat_commerce_beneficiary_splits'),
            annotations: annotationsFor('aimeat_commerce_beneficiary_splits'),
        },
        async ({ remove_ext, remove_action }) => {
            if (remove_ext || remove_action) {
                if (!remove_ext || !remove_action) return fail('INVALID_INPUT: withdrawing needs both remove_ext and remove_action');
                const removed = await withdrawSplit(storage, ownerGhii, remove_ext, remove_action);
                if (!removed) return fail('NOT_FOUND: you have no split declared on that coordinate');
                return ok({
                    removed: true,
                    note: 'Future calls keep your whole cut. Shares already accrued still stand: what was earned does not un-happen.',
                });
            }
            const splits = await listSplitsByProvider(storage, ownerGhii);
            return ok({ splits, count: splits.length });
        },
    );

    mcp.registerTool(
        'aimeat_commerce_beneficiary_earnings',
        {
            description: descriptionFor('aimeat_commerce_beneficiary_earnings'),
            inputSchema: zodShapeFor('aimeat_commerce_beneficiary_earnings'),
            annotations: annotationsFor('aimeat_commerce_beneficiary_earnings'),
        },
        async ({ role, status, limit }) => {
            const max = limit ?? 200;
            // Totals over every entry, the list capped at the newest `max` (QA audit S8-10).
            if (role === 'provider') {
                const all = await listBeneficiaryObligations(storage, ownerGhii);
                const matching = status ? all.filter(e => e.status === status) : all;
                const entries = matching.slice(0, max);
                return ok({ role: 'provider', provider: ownerGhii, totals: totalsOf(matching), entries, count: entries.length, total: matching.length });
            }
            const all = await listBeneficiaryEntries(storage, ownerGhii);
            const matching = status ? all.filter(e => e.status === status) : all;
            const entries = matching.slice(0, max);
            const gate = await beneficiaryEligibility(storage, config, ownerGhii);
            return ok({
                role: 'beneficiary', beneficiary: ownerGhii,
                verification: { state: gate.state, payable: gate.eligible, reason: gate.reason, message: gate.message },
                totals: totalsOf(matching), entries, count: entries.length, total: matching.length,
                note: 'A share is owed by the PROVIDER, not by the buyer. It comes out of what the provider earned.',
            });
        },
    );

    mcp.registerTool(
        'aimeat_commerce_beneficiary_release',
        {
            description: descriptionFor('aimeat_commerce_beneficiary_release'),
            inputSchema: zodShapeFor('aimeat_commerce_beneficiary_release'),
            annotations: annotationsFor('aimeat_commerce_beneficiary_release'),
        },
        async ({ tracking_code, beneficiary }) => {
            const r = await releaseBeneficiaryShare(storage, config, {
                providerGhii: ownerGhii, beneficiaryGhii: beneficiary, trackingCode: tracking_code,
            });
            if (!r.ok) return fail(`${r.reason}: ${r.message}`);
            return ok({
                released: true, beneficiary, tracking_code,
                amount: r.entry.amount, currency: r.entry.currency, method: r.method,
                note: 'Booked onto their payable book. The money itself moves when you sign for it '
                    + 'with aimeat_commerce_beneficiary_payout.',
            });
        },
    );

    mcp.registerTool(
        'aimeat_commerce_beneficiary_approve',
        {
            description: descriptionFor('aimeat_commerce_beneficiary_approve'),
            inputSchema: zodShapeFor('aimeat_commerce_beneficiary_approve'),
            annotations: annotationsFor('aimeat_commerce_beneficiary_approve'),
        },
        async ({ ghii, state, method, subject, evidence }) => {
            // The question the admin tools ask (services/operator/principal.ts): an operator
            // account's agent holding operator:admin. The owner record alone handed both branches
            // below to every agent of an operator holding wallet:read.
            const isOperator = (await resolveOperatorAgentName(storage, agentGaii, sessionScopes)) !== null;
            // READ path. Your own is yours to see; somebody else's verification state is an operator question.
            if (!state) {
                const target = ghii || ownerGhii;
                if (target !== ownerGhii && !isOperator) return fail('FORBIDDEN: you may read your own approval state only');
                const approval = await readApproval(storage, target);
                const gate = await beneficiaryEligibility(storage, config, target);
                return ok({ ghii: target, approval, state: gate.state, payable: gate.eligible, message: gate.message });
            }
            // WRITE path. Operator only: a gate a provider could open for their own payees is not a
            // gate. On top of the role, its own permission word — recording a beneficiary as
            // verified is what makes a payout possible, so it costs an explicit tick that no
            // wildcard carries rather than riding along with Full access.
            if (!isOperator) return fail('FORBIDDEN: recording an approval is an operator action');
            if (!scopeIsCovered(sessionScopes, 'commerce:beneficiary-verify')) {
                return fail('Recording a beneficiary approval needs the "commerce:beneficiary-verify" '
                    + 'permission, which this session does not have.');
            }
            if (!ghii) return fail('INVALID_INPUT: name the beneficiary GHII to record an approval for');
            if (state === 'verified' && !method) {
                return fail('INVALID_INPUT: a verification must say HOW representation was established. '
                    + 'Set method, e.g. "suomifi-valtuudet" or "contract-on-file".');
            }
            const approval = await putApproval(storage, {
                ghii, state, method, subject: subject ?? null, evidence, verifiedBy: ownerGhii,
            });
            return ok({ approval });
        },
    );

    mcp.registerTool(
        'aimeat_commerce_beneficiary_payout',
        {
            description: descriptionFor('aimeat_commerce_beneficiary_payout'),
            inputSchema: zodShapeFor('aimeat_commerce_beneficiary_payout'),
            annotations: annotationsFor('aimeat_commerce_beneficiary_payout'),
        },
        async ({ beneficiary, currency, payment, possible_payment_not_arrived }) => {
            // The provider checked the wallet: an earlier unanswered settlement did not arrive, so its
            // entries are quoted again (commerce/beneficiary-payout-hold.ts).
            if (possible_payment_not_arrived) {
                const r = await settleBeneficiaryPayout(storage, config, {
                    providerGhii: ownerGhii, beneficiaryGhii: beneficiary, currency, notArrivedNonce: possible_payment_not_arrived,
                });
                if (!r.ok) return fail(`${r.reason}: ${r.message}`);
                return ok({ ...r, note: 'The possible payout is closed as not arrived. Its entries are in the next quote again.' });
            }
            // No signature yet -> QUOTE. The agent hands these requirements to whatever holds the
            // wallet; the node never sees a key.
            if (!payment) {
                const q = await quoteBeneficiaryPayout(storage, config, {
                    providerGhii: ownerGhii, beneficiaryGhii: beneficiary, currency,
                });
                if (!q.ok) return fail(`${q.reason}: ${q.message}`);
                return ok({
                    payable: true, beneficiary, amount: q.amount, currency: q.currency,
                    entries: q.entries.length, pay_to: q.payTo, accepts: [q.requirements],
                    ...(q.possiblePayments ? { possible_payments: q.possiblePayments } : {}),
                    note: 'Sign these requirements with the wallet that holds the funds, then call this '
                        + 'tool again with the signed payload as `payment`.',
                });
            }
            const r = await settleBeneficiaryPayout(storage, config, {
                providerGhii: ownerGhii, beneficiaryGhii: beneficiary, currency,
                payload: payment as unknown as X402PaymentPayload,
            });
            if (!r.ok) return fail(`${r.reason}: ${r.message}`);
            if ('closed' in r) return ok({ ...r });
            return ok({
                paid: true, beneficiary, amount: r.amount, currency: r.currency,
                entries: r.entries, tx_hash: r.txHash, pay_to: r.payTo,
                note: 'Settled onchain from your address into theirs. The node held nothing; the '
                    + 'transaction hash is the proof and those entries now read `paid`.',
            });
        },
    );

    mcp.registerTool(
        'aimeat_admin_possible_payouts',
        {
            description: descriptionFor('aimeat_admin_possible_payouts'),
            inputSchema: zodShapeFor('aimeat_admin_possible_payouts'),
            annotations: annotationsFor('aimeat_admin_possible_payouts'),
        },
        async ({ provider, nonce, reference }) => {
            // The operator's question, as on GET /v1/commerce/beneficiary/possible-payouts (requireOperator).
            if ((await resolveOperatorAgentName(storage, agentGaii, sessionScopes)) === null) {
                return fail('FORBIDDEN: the possible payouts are read and closed by an operator of this node');
            }
            if (provider === undefined && nonce === undefined && reference === undefined) {
                const holds = await listOpenPayoutHoldsOnNode(storage);
                return ok({ possible_payouts: holds.map(possiblePayoutView), count: holds.length });
            }
            if (!provider || !nonce || !reference) return fail('INVALID_INPUT: marking a payout arrived takes provider, nonce and reference');
            const r = await markPayoutHoldArrived(storage, { providerGhii: provider, nonce, reference, by: agentGaii });
            if (!r.ok) return fail(`${r.code}: ${r.message}`);
            return ok({
                arrived: true, ...possiblePayoutView(r.hold), entries_paid: r.entries,
                note: 'The entries are recorded as paid with your reference. The beneficiary and the provider were told.',
            });
        },
    );
}
