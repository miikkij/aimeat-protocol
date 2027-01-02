/**
 * @file src/mcp/exchange-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The GENERIC "act on EXCHANGE" MCP tools — the operations that had no MCP surface, so any
 *   MCP client (Claude chat, another agent, a fleet) can do what a bespoke runtime tool did, NOT just one.
 *   These are the app/agent-layer moat's primitives, exposed generically:
 *     - aimeat_app_tool_invoke — CALL an app's offered function (e.g. getCompanyBrief) through your metered
 *       contract. The generic "one app calls another app's tool" channel: contract authorises it, the node
 *       meters + rakes, the provider's upstream keys stay server-side. Mirrors POST /v1/apps/:o/:f/webmcp/tools/:t.
 *     - aimeat_exchange_work / _work_deliver / _work_list — the async AGENT-WORK surface (start a task under a
 *       contract; the provider delivers → settle-on-delivery; list your items either side). Mirrors /v1/exchange/work*.
 *     - aimeat_exchange_proposals / _proposal_decide — RENEGOTIATION (list the proposals you're party to; accept
 *       → supersede, decline, or withdraw). Mirrors GET /v1/exchange/proposals + /:id/{accept,decline,withdraw}.
 *   Every tool acts as the CALLER's own resolved GAII (never from input) and reaches the SAME metered
 *   chokepoint (authoriseMeteredCall) as the REST routes — no new business logic, no undercut, node stays
 *   the trust boundary. The chokepoint returns a decision rather than writing HTTP, so these tools render
 *   it as MCP text instead of fabricating an Express response to get at it.
 * @structure registerExchangeRunTools() — registers 6 tools (app-tool invoke · work start/deliver/list · proposals/decide)
 * @usage
 *   import { registerExchangeRunTools } from './exchange-run.js';
 *   registerExchangeRunTools(mcp, storage, config, () => agentGaii, () => sessionToken, scopes, caller);
 * @version-history
 *   2027-01-02 — aimeat_exchange_proposal_decide shows a pacing contract's `toll_morsels`; `unit` and
 *     `price_per_call` stay beside it for one release (Core PACE-05).
 *   2026-12-30 — aimeat_exchange_work_list takes `work_id`: one item whole (security review portion 98, V8-4).
 *   2026-12-27 — A refused input names the fields of an app that opens for some only to a caller who may read them.
 *   2026-12-26 — aimeat_app_tool_invoke answers APP_TOOLS_NOT_FOUND for an app the operator hid, except to
 *     its own account, the operator, a member and a contract holder (security review portion 62, F-6f5f7b3ddc).
 *   2026-12-26 — aimeat_app_tool_invoke finds no tools of an app only its owner opens, unless the owner asks.
 *   2026-12-25 — A free tool's pacing reads the extension its capability means (commerce/app-tool-catalog.ts).
 *   2026-12-22 — A proposal says what a new price ends (`gives_up`), the decision answers `replaced_plan`, a
 *     refusal carries its approval, and the notices go through services/exchange/notice.ts, as on REST
 *     (security review portion 36, coherence C4 and C12; F-0a86fbf23e).
 *   2026-12-22 — aimeat_exchange_proposal_decide runs decideProposal (services/exchange/proposals.ts), as the
 *     three REST routes do: one decision ends a proposal, and one made on an earlier contract answers
 *     CONTRACT_CHANGED (security review portion 36: F-f979f0818b, F-f9beb1c15d).
 *   2026-12-16 — aimeat_exchange_work runs services/exchange/work-start.ts, which POST /v1/exchange/work runs
 *     too, and aimeat_exchange_proposals answers proposalView (services/exchange/proposals.ts), the view of
 *     GET /v1/exchange/proposals. A refusal keeps its code; its sentence is the REST one (portion 17
 *     coherence remarks 12, 17).
 *   2026-12-16 — aimeat_app_tool_invoke runs the metered path of its REST twin
 *     (services/app-tools/metered-invoke.ts) with the session's roles and scopes, so an agent's metered call
 *     is recorded as the agent's and writes the account events REST writes; aimeat_exchange_work_deliver
 *     runs services/exchange/work-deliver.ts, which POST /v1/exchange/work/:id/deliver runs too (security
 *     review portion 17, coherence C3, C5). Takes the session's caller.
 *   2026-12-08 — aimeat_app_tool_invoke refuses a tool of an app in operator custody (APP_IN_CUSTODY).
 *   2026-12-07 — aimeat_app_tool_invoke passes the node config to the manifest read, so a closed node
 *     finds a manifest stored at the signed-in level.
 *   2026-11-28 — aimeat_app_tool_invoke tells paceFreeToolUse whether the session is the shared anonymous
 *     principal, so a paced tool answers AUTH_REQUIRED to it as the REST twin does; the session's
 *     anonymous refusal was never reached (secaudit2026nov26).
 *   2026-11-21 — aimeat_app_tool_invoke checks the input through checkAppToolInputOrRefuse
 *     (services/app/tool-input-refusal.ts): the refusal lists the accepted fields and the app's bound
 *     skills and is recorded on the tool's usage coordinate. The owner may be written `user:alice`.
 *   2026-11-20 — aimeat_app_tool_invoke takes the app's name without `.html` and `owner/name`
 *     (services/app-record/app-ref.ts); its not-found hint names the nearest manifests first, without `.html`.
 *   2026-11-14 — aimeat_app_tool_invoke reads the manifest through loadPublicToolManifest
 *     (services/app-tools-record/manifest-read.ts), which POST .../webmcp/tools/:tool asks too (unit 2b, B14).
 *   2026-10-31 — aimeat_app_tool_invoke resolves the binding of a contracted or granted call inside the
 *     chokepoint (productRefusal), before it charges: TOOL_NOT_INVOKABLE and CAPABILITY_NOT_FOUND came
 *     back after the settle with no refund, and a mis-bound capability was charged and refunded
 *     (secaudit 2026-10-31 inv-05).
 *   2026-10-27 — aimeat_exchange_proposal_decide answers CONTRACT_ENDED for a revoked contract (secaudit2026oct26).
 *   2026-10-25 — The members-only question reads a bare tool binding as the app owner's own extension (owner namespaces wish, secaudit2026oct22).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-20 — aimeat_app_tool_invoke refuses an `action_id` whose capability the app's owner does
 *     not own (CAPABILITY_NOT_OWNED_BY_APP), as its REST twin now does: the manifest names a bare id
 *     in a node-wide registry, so another owner's capability ran here with the manifest's
 *     lockedInput deciding the arguments (secaudit 2026-10).
 *   2026-10-25 — aimeat_exchange_work_deliver delivers work the A2A door opened as its REST twin does:
 *     paid through x402, with no metering and no local notice; unpaid, refused A2A_UNPAID and never
 *     charged to a local contract (secaudit2026oct22, self-asserted-gaii-settled-as-local-consumer).
 *   2026-10-18 — aimeat_exchange_work_deliver claims the work before it settles (claimWorkForDelivery),
 *     so two deliveries at the same moment charge once; the second is WORK_NOT_OPEN
 *     (wish-rahapolkujen-kilpatilanteet).
 *   2026-10-11 — A refusal for want of morsels names the daily allowance and the pacing pack, as REST does.
 *   2026-10-11 — aimeat_app_tool_invoke charges a free tool's pacing amount before the call (paceFreeToolUse,
 *     the REST twin's function), gives it back when the call throws, and answers `pacing` with the result
 *     (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
 *   2026-10-08 — aimeat_exchange_work_deliver asks provenanceDeclarationRefusal BEFORE it settles: a
 *     declaration the session may not make threw after the buyer was charged, left the work open, and
 *     a retry charged again. The session's scopes reach both provenance calls. The work view is the
 *     shared one in services/exchange-work.ts and embeds the delivery's private record, which the
 *     buyer could not resolve from the bare id (aiprov D6).
 *   2026-10-06 — Unpriced cross-owner app tools use the REST price predicate and an unpriced
 *     internal pass. Existing contract refusals and action-level prices remain enforced.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.8.0 — 2026-10-01 — aimeat_exchange_run refuses MEMBERS_ONLY before it settles a tool whose backing
 *     extension serves members only, as its REST twin does.
 *   v1.7.2 — 2026-09-26 — aimeat_exchange_work refuses SELF_WORK and SAME_OWNER_WORK when the caller and
 *     the agent that does the work belong to the same owner, before it reads the contract: the rule
 *     for every endpoint and MCP tool that creates work, from services/work-parties.ts
 *     (secaudit 2026-09, R4 5).
 *   v1.7.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.7.0 — 2026-09-24 — The notice to the other party of an exchange is the node's own message, so
 *     it does not count against the sending account's message limit (services/message-send-limit.ts).
 *   v1.6.1 — 2026-09-24 — The scopes travel as the capability service's authority object; an agent
 *     session is never the owner in person.
 *   v1.6.0 — 2026-09-24 — Takes the session's scopes, and aimeat_app_tool_invoke hands them to the
 *     capability service, so a tool bound to a capability over a remote MCP tool asks for mcp:use.
 *   v1.5.0 — 2026-09-19 — aimeat_app_tool_invoke checks the input against the tool's published
 *     schema before metering, and a refusal names every missing field at once.
 *   v1.4.0 — 2026-08-30 — aimeat_app_tool_invoke asks the chokepoint BEFORE looking for an
 *     entitlement, which is what its REST twin has done since webmcp.ts v1.3.0. This door kept the
 *     pre-check that fix removed, and a pre-check reads as prudent while being the whole defect: an
 *     owner holds no contract with themselves, so their own tool answered over HTTP and refused
 *     NO_CONTRACT from a chat session. The owner-free rule is decided in metered-access.ts step 1,
 *     before any entitlement lookup, so asking it first is what makes the two doors agree. The
 *     binding then falls back to the app owner's current one when there is nothing pinned, the way
 *     the REST twin already did. e2e-money-audit walks both doors for the provider now, together.
 *   v1.3.0 — 2026-08-01 — TARGET-058 Phase 8b. aimeat_exchange_work_deliver accepts an
 *     `ai_provenance` declaration and stamps the delivered output. This is the thing the buyer paid
 *     for, so the record travels ON the work item (`ai_provenance_id`) rather than only by hash —
 *     the consumer's own listing is where they will look.
 *   v1.2.0 — 2026-07-28 — Calls the metered chokepoint directly. The capture-only mock Express
 *     Response existed only because the gate insisted on writing HTTP; a decision is a value.
 *   v1.1.0 — 2026-07-27 — The app-tool invoke carries the internal pass. Without it the loopback met the
 *     raw paywall and settled the same contract a second time — one call, two charges.
 *   v1.0.0 — 2026-07-21 — Initial: generic app-tool invoke + agent-work + renegotiation over MCP (parity with
 *     the REST routes so every MCP client, not only crewaimeat, can act on EXCHANGE).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { localAccountName } from '../utils/gaii.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import {
    type AgentWork, listWorkByConsumer, listWorkByProvider, workOf, workView, workViews,
} from '../services/exchange/work.js';
import { deliverWork } from '../services/exchange/work-deliver.js';
import { startWork } from '../services/exchange/work-start.js';
import { decideProposal, listProposalsForOwner, proposalViews } from '../services/exchange/proposals.js';
import { givenUpView } from '../services/exchange/accept.js';
import { presentContractTerms } from '../services/exchange/market.js';
import { oldNamesAnswered } from '../services/morsel/pacing-names.js';
import { sendExchangeNotice } from '../services/exchange/notice.js';
import { takeDesignations } from '../commerce/beneficiary-designation.js';
import { recordCallDuration } from '../services/telemetry/call-timing.js';
import { applyLockedInput, isToolPriced } from '../models/app-tool-schemas.js';
import { appToolManifestIds } from '../services/app-tools/manifest-hint.js';
import { loadPublicToolManifest, resolveToolManifestId } from '../services/app-tools-record/manifest-read.js';
import { appToolClosedByHide } from '../services/app-tools/hidden-app.js';
import { invokeMeteredAppTool, appToolBindingFor } from '../services/app-tools/metered-invoke.js';
import { APP_IN_CUSTODY, APP_IN_CUSTODY_MESSAGE } from '../services/app-record/custody-gate.js';
import { appDisplayName, appOwnerName } from '../services/app-record/app-ref.js';
import { checkAppToolInputOrRefuse } from '../services/app/tool-input-refusal.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho } from '../services/ai/provenance-result.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { paceFreeToolUse } from '../commerce/app-tool-catalog.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { insufficientMorselsMessage } from '../commerce/pacing-pack.js';
import { pacingReceipt } from '../services/metered/settlement.js';
import { mintInternalPass } from '../services/extension-access/internal-pass.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';

export function registerExchangeRunTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    getToken: () => string | undefined,
    /** What this session holds. An app tool bound to a capability over a remote MCP tool asks for
     *  mcp:use in it, as the REST twin does. */
    scopes: string[],
    /** The session's caller (mcp/register-all.ts): its roles and scopes go with a metered app-tool call.
     *  Left out (a suite's own server), the agent session caller is built the way register-all builds it. */
    callerOfSession?: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();
    const owner = localAccountName(agentGaii);
    const callerGaii = agentGaii;
    const caller = callerOfSession ?? (() => agentSessionCaller(getAgentGaii(), '', scopes ?? [], config.nodeId, storage));

    const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
    const fail = (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true as const });

    /** A refusal of a shared service, with what it says beside the sentence: an approval's id and address. */
    const refused = (r: { code: string; message: string; details?: unknown }) =>
        fail(`${r.code}: ${r.message}${r.details !== undefined ? `\n${JSON.stringify(r.details)}` : ''}`);
    /** Tell the other party of a work event in their messages, as the REST routes do (services/exchange/notice.ts). */
    const notify = (to: string, subject: string, body: string): Promise<void> =>
        sendExchangeNotice({ storage, config }, { kind: 'work', from: owner, to, subject, body });

    // The one wire shape of a work item (services/exchange/work.ts), shared with the REST routes. It
    // embeds the delivery's record, which is private, so the buyer can read it.
    const view = (w: AgentWork) => workView(storage, config, w);

    // ── aimeat_app_tool_invoke — call an app's offered tool through your metered contract ──────────────
    mcp.registerTool(
        'aimeat_app_tool_invoke',
        {
            description: descriptionFor('aimeat_app_tool_invoke'),
            inputSchema: zodShapeFor('aimeat_app_tool_invoke'),
            annotations: annotationsFor('aimeat_app_tool_invoke'),
        },
        async ({ owner: appOwner, app: appRef, tool, input }) => {
            // `user:alice` (the owner part of a skill ref) names the account `alice` too.
            const ownerName = appOwnerName(appOwner);
            // `lifecycle-central`, `lifecycle-central.html` and `owner/lifecycle-central` all name the
            // stored app (services/app-record/app-ref.ts); everything below keys on the stored filename.
            const app = await resolveToolManifestId(storage, ownerName, `${ownerName}@${config.nodeId}`, appRef);
            // The read POST .../webmcp/tools/:tool asks (services/app-tools-record/manifest-read.ts).
            const manifest = await loadPublicToolManifest(storage, config, ownerName, app, callerGaii);
            // An app the operator hid answers as an absent one to a caller who holds nothing for the
            // tool, as on the REST twin (services/app-tools/hidden-app.ts).
            if (manifest.state === 'absent' || await appToolClosedByHide({ storage, config }, {
                ownerName, filename: app, toolName: tool, caller: { identity: callerGaii, meteredAs: callerGaii, auth: caller().auth },
            })) {
                // Naming what this owner actually publishes turns a dead end into a one-step correction,
                // instead of sending the caller off to read the app's source to guess.
                const near = await appToolManifestIds(storage, `${ownerName}@${config.nodeId}`, false, config, appRef);
                const hint = near.length ? ` This owner publishes tool manifests for: ${near.join(', ')}.` : '';
                return fail(`APP_TOOLS_NOT_FOUND: app "${ownerName}/${appDisplayName(appRef)}" declares no tool manifest.${hint}`);
            }
            if (manifest.state === 'malformed') return fail(`INVALID_TOOL_MANIFEST: app "${ownerName}/${app}" tool manifest is malformed`);
            if (manifest.state === 'custody') return fail(`${APP_IN_CUSTODY}: ${APP_IN_CUSTODY_MESSAGE}`);
            const toolDef = manifest.tools.find(t => t.name === tool);
            if (!toolDef) return fail(`TOOL_NOT_FOUND: no tool "${tool}" on app "${ownerName}/${app}"`);

            // Checked against the tool's published schema BEFORE anything is metered, and every
            // problem named at once (services/app/internal/tool-input.ts).
            const toolInput = applyLockedInput(toolDef, (input ?? {}) as Record<string, unknown>);
            const inputCheck = await checkAppToolInputOrRefuse({ storage, config }, {
                ownerName, filename: app, tool: toolDef, input: toolInput, callerGaii, session: caller().auth,
            });
            if (!inputCheck.ok) return fail(`INVALID_INPUT: ${inputCheck.message}`);

            const coordExt = `apptool:${ownerName}/${app}`;
            const ref = { ownerName, filename: app, toolName: tool, tool: toolDef };

            // The metered path its REST twin runs (services/app-tools/metered-invoke.ts), asked with this
            // session: who the app serves, the decision, the binding, the call, the account events and the
            // beneficiary split. This copy asked the decision without the session, so an agent's metered
            // call was recorded as its owner's own, and it wrote no account event.
            //
            // ASKED BEFORE CHECKING WHETHER A RIGHT EXISTS: an owner has no contract with themselves, and
            // the chokepoint decides owner-free before it looks for an entitlement (metered/access.ts step 1).
            const session = caller().auth;
            const metered = await invokeMeteredAppTool({ storage, config }, {
                ...ref, toolInput, callerGaii, meteredCaller: callerGaii,
                session: { roles: session.roles, scopes: session.scopes, appGrantId: null },
                token: getToken() ?? '', authority: { scopes },
            });
            if (metered.kind === 'refused') return fail(`${metered.code}: ${metered.message}`);
            if (metered.kind === 'done') return ok(metered.body);

            // No right: a priced tool needs a contract; a free one runs paced, as on the REST twin.
            if (isToolPriced(toolDef)) {
                return fail(`NO_CONTRACT: accept a contract for "${ownerName}/${app}/${tool}" first (aimeat_exchange_accept with its offering_id)`);
            }
            const b = await appToolBindingFor({ storage, config }, ref)(null);
            if ('code' in b) return fail(`${b.code}: ${b.message}`);
            const { cap, providerGhii } = b;

            // A tool with no money price and no contract runs free in money but is paced: its pacing
            // amount is charged before the call, as on the REST twin (commerce/app-tool-catalog.ts).
            // The shared anonymous principal is refused a paced use, as on the REST twin (routes/webmcp.ts).
            const paced = await paceFreeToolUse({ config, storage, caller: callerGaii, anonymous: isAnonymousPrincipal({ sub: callerGaii, owner }), ownerName, appId: app, tool: toolDef, cap });
            if (paced.kind === 'insufficient') return fail(`INSUFFICIENT_MORSELS: ${insufficientMorselsMessage(config, paced.toll)}`);
            if (paced.kind === 'anonymous') return fail('AUTH_REQUIRED: sign in to use this tool');

            try {
                const { invokeCapability } = await import('../services/capabilities/invoke.js');
                const startedAt = Date.now();
                // As on the REST route, a missing contract permits only an unpriced tool. That pass
                // retires sibling app-tool prices, while the action's own price still applies.
                const invoked = await invokeCapability(config, storage, cap, toolInput,
                    callerGaii, getToken() ?? '', 'normal', mintInternalPass(coordExt, tool, paced.pass), { scopes });
                // Measured, so the provider can propose a service commitment from evidence (services/telemetry/call-timing.ts).
                recordCallDuration(storage, providerGhii, coordExt, tool, Date.now() - startedAt);
                // Nothing settled, so nothing is shared; the designation block is still not the buyer's.
                const shared = takeDesignations(invoked.result);
                return ok({
                    app: `${ownerName}/${app}`, tool, iface_version: null, metered: false, result: shared.result,
                    ...(paced.charge && paced.charge.morsels > 0 ? { pacing: pacingReceipt(paced.charge) } : {}),
                });
            } catch (err) {
                await paced.charge?.reverse();
                const e = err as { code?: string; message?: string };
                return fail(`${e.code ?? 'TOOL_INVOKE_FAILED'}: ${e.message ?? 'tool invocation failed (you were refunded)'}`);
            }
        },
    );

    // ── aimeat_exchange_work — start a task under an agent-work contract (consumer) ────────────────────
    mcp.registerTool(
        'aimeat_exchange_work',
        {
            description: descriptionFor('aimeat_exchange_work'),
            inputSchema: zodShapeFor('aimeat_exchange_work'),
            annotations: annotationsFor('aimeat_exchange_work'),
        },
        async ({ offering_id, input, note }) => {
            // The start POST /v1/exchange/work runs (services/exchange/work-start.ts): the offering, the
            // parties rule of every endpoint that creates work, the active contract and the stored item.
            const out = await startWork({ storage, config }, {
                offeringId: offering_id, consumerGaii: callerGaii, consumerOwner: owner, input, note,
            });
            if (!out.ok) return fail(`${out.code}: ${out.message}`);
            const work = out.work;
            await notify(work.providerOwner, 'EXCHANGE — new agent work started',
                `${owner} started a "${work.taskType}" task for your agent ${out.agentName} (work ${work.workId}). Deliver it to get paid.`);
            return ok({ work: await view(work) });
        },
    );

    // ── aimeat_exchange_work_deliver — provider delivers → settle on delivery ──────────────────────────
    mcp.registerTool(
        'aimeat_exchange_work_deliver',
        {
            description: descriptionFor('aimeat_exchange_work_deliver'),
            inputSchema: zodShapeFor('aimeat_exchange_work_deliver'),
            annotations: annotationsFor('aimeat_exchange_work_deliver'),
        },
        async ({ work_id, output, note, ai_provenance, ai_provenance_id }) => {
            // The delivery POST /v1/exchange/work/:id/deliver runs (services/exchange/work-deliver.ts): the
            // claim, the settlement, the beneficiary split, the `_revenue` strip and the provenance stamp.
            const out = await deliverWork({ storage, config }, {
                workId: work_id, owner, principal: callerGaii, scopes, output: output ?? null, note,
                declared: toDeclaredProvenance(ai_provenance), declaredId: ai_provenance_id,
                pipeline: 'mcp.exchange_work_deliver',
            });
            if (!out.ok) return fail(`${out.code}: ${out.message}`);
            const w = out.work;
            const aiProvenanceId = out.aiProvenanceId;
            // A buyer from another node has nobody on this node to tell; it reads the result at the
            // A2A endpoint it created the work through.
            if (out.settledLocally) await notify(w.consumerOwner, 'EXCHANGE — your agent work was delivered',
                `Your "${w.taskType}" task (work ${w.workId}) was delivered by ${owner} and charged to your contract.`);
            return ok({ work: await view(w), ...(await writeProvenanceEcho(storage, config, aiProvenanceId)) });
        },
    );

    // ── aimeat_exchange_work_list — your agent-work items (consumer default, or provider) ──────────────
    mcp.registerTool(
        'aimeat_exchange_work_list',
        {
            description: descriptionFor('aimeat_exchange_work_list'),
            inputSchema: zodShapeFor('aimeat_exchange_work_list'),
            annotations: annotationsFor('aimeat_exchange_work_list'),
        },
        async ({ role, work_id }) => {
            if (work_id) {
                const one = await workOf(storage, owner, role ?? 'consumer', work_id);
                if (!one) return fail(`NOT_FOUND: No such work of yours as the ${role ?? 'consumer'}`);
                return ok({ work: [await view(one)], count: 1, role: role ?? 'consumer' });
            }
            const items = role === 'provider' ? await listWorkByProvider(storage, owner) : await listWorkByConsumer(storage, owner);
            return ok({ work: await workViews(storage, config, items), count: items.length, role: role ?? 'consumer' });
        },
    );

    // ── aimeat_exchange_proposals — renegotiation proposals you are party to ───────────────────────────
    mcp.registerTool(
        'aimeat_exchange_proposals',
        {
            description: descriptionFor('aimeat_exchange_proposals'),
            inputSchema: zodShapeFor('aimeat_exchange_proposals'),
            annotations: annotationsFor('aimeat_exchange_proposals'),
        },
        async () => {
            // The view GET /v1/exchange/proposals answers (services/exchange/proposals.ts).
            const list = await listProposalsForOwner(storage, owner);
            return ok({ proposals: await proposalViews(storage, list), count: list.length });
        },
    );

    // ── aimeat_exchange_proposal_decide — accept (supersede) / decline / withdraw a proposal ───────────
    mcp.registerTool(
        'aimeat_exchange_proposal_decide',
        {
            description: descriptionFor('aimeat_exchange_proposal_decide'),
            inputSchema: zodShapeFor('aimeat_exchange_proposal_decide'),
            annotations: annotationsFor('aimeat_exchange_proposal_decide'),
        },
        async ({ proposal_id, decision }) => {
            // POST /v1/exchange/proposals/:id/{accept,decline,withdraw} run the same function.
            const done = await decideProposal({ storage, config }, { id: proposal_id, owner, principal: callerGaii, decision });
            if (!done.ok) return refused(done);
            if (done.notice) await sendExchangeNotice({ storage, config }, { kind: 'proposal', from: owner, ...done.notice });
            const ent = done.entitlement;
            return ok({
                proposal_id: done.proposal.proposalId, status: done.proposal.status,
                ...(ent ? {
                    entitlement: {
                        ext: ent.ext, action: ent.action, ...presentContractTerms(config, ent), state: ent.state, cap_units: ent.budget.capUnits,
                        // A pacing contract has no price. Its amount stood here under these names until 2027-01-02.
                        ...(ent.unit === 'morsels' && oldNamesAnswered() ? { unit: ent.unit, price_per_call: ent.pricePerCall } : {}),
                        // What was left of a paid period or block that the new price ended.
                        ...(ent.droppedPaid ? { replaced_plan: givenUpView(ent.droppedPaid) } : {}),
                    },
                } : {}),
            });
        },
    );
}
