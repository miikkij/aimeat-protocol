/**
 * @file capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for capability discovery, detail, invocation, and CRUD management.
 * @structure
 *   - read tools: list, get
 *   - invoke: the private-capability check, then the shared invoke and its recorded outcome
 *   - write tools: create, update, delete, vouch, each rendering what capability-record.ts decided
 * @usage Registered by mcp/index.ts per agent session; the shared write lives in
 *   services/capabilities/record.ts, which the REST routes call as well.
 * @version-history
 *   2026-12-28 — The read and the invoke of a capability the node withholds go on for a buyer whose right is
 *     running, as on REST (security review portions 85 and 86, C-2).
 *   2026-12-27 — The list leaves out what the node withholds (consumer accounts phase 5).
 *   2026-12-25 — aimeat_capabilities_invoke reads the caller's account before the call, as its REST route does
 *     (security review portion 60).
 *   2026-12-22 — aimeat_capabilities_get answers another owner's row in its public form, and the list takes
 *     its declared filters only (security review portion 33).
 *   2026-12-16 — aimeat_capabilities_list also lists the capabilities for the network and its tags a caller from the network reaches (federation phase C.2).
 *   2026-12-12 — AI functions phase 2: _invoke takes dry_run, compare_version and check_output, and a write's
 *     caller says whether it may make model calls (an update plan's tests).
 *   2026-12-12 — AI functions: _create and _update take `function`, _invoke takes `version` and runs a
 *     function as this session (its call log keeps the input's field names only), and _get shows the
 *     function behind a row (AI functions phase 1).
 *   2026-11-14 — aimeat_capabilities_get and _invoke reach a capability through capabilityFor
 *     (services/capabilities/capability-for.ts), as the REST routes do: the operator's pass into another
 *     person's capability writes the operator trail on MCP too (unit 2b, B10).
 *   2026-11-13 — aimeat_capabilities_update hands callable, inputSchema, outputSchema,
 *     deprecationMessage, replacedBy and the record fields to updateCapability, as PUT
 *     /v1/capabilities/:id does (structure programme 2026-11, unit 3b).
 *   2026-11-13 — aimeat_capabilities_create hands whenNotToUse, source, authRequired, exports,
 *     examples, dependencies, webhookUrl, trustRequired and redactedFields to createCapability, as
 *     POST /v1/capabilities does (structure programme 2026-11, unit 3b).
 *   2026-10-26 — aimeat_capabilities_get and _invoke answer "not found" for a private capability, an
 *     unknown visibility word, and a draft, pending_review or rejected one, unless the session is the
 *     owner's side or the operator's agent; the get asked nothing before (services/capability-reach.ts;
 *     secaudit2026oct22).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-16 — A catch-all failure carries the caught error (withCaughtError, mcp/tool-fault.ts): an internal exception is logged, reported and answered with a sentence instead of its text (QA audit E5-01, D2-01).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.1.0 - 2026-05-02 - Add create, update, delete, vouch tools
 *   v1.0.0 - 2026-05-02 - Initial: list, get, invoke
 *   v1.2.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.3.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.4.0 -- 2026-07-25 -- aimeat_capabilities_invoke forwards the caller's CURRENT session token; it
 *     passed a hardcoded empty string, so invoking any extension-backed capability over MCP always
 *     failed with the route's AUTH_REQUIRED.
 *   v1.5.0 -- 2026-08-11 -- August 2026 audit step 8: create, update, delete, vouch and the
 *     post-invoke record go through services/capability-record.ts. Three things this door was
 *     missing arrive with it: the operator's exemption from the publishing policy, the operator's
 *     reach over another owner's capability, and a call-log entry for every invocation, which only
 *     the HTTP door had been writing.
 *   v1.6.0 -- 2026-09-24 -- aimeat_capabilities_invoke hands the service the session's scopes, so a
 *     capability over a remote MCP tool refuses an agent without mcp:use, as the REST twin does.
 *   v1.6.1 -- 2026-09-24 -- The scopes travel as the service's authority object; an agent session is
 *     never the owner in person.
 *   v1.7.0 -- 2026-09-24 -- SECURITY (audit A8-1): the operator's two powers from v1.5.0 are asked of
 *     the agent through services/operator-principal.ts, so they take operator:admin. They were read
 *     off the owner record, so every agent of an operator holding capability:write carried them.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { withCaughtError } from './tool-fault.js';
import {
    createCapability, updateCapability, deleteCapability, vouchCapability, recordCapabilityInvocation,
    type CapabilityCreateInput,
} from '../services/capabilities/record.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { capabilityFor } from '../services/capabilities/capability-for.js';
import { withheldActionRight } from '../services/extension/withheld.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';
import { accountsNow } from '../services/account/late-write.js';
import { aiCallerOfPrincipal } from '../services/ai/caller-context.js';
import { isCapabilityOwnersSide } from '../services/capabilities-record/reach.js';
import { capabilityForReader } from '../services/capabilities/public-view.js';
import { functionDetailFor } from '../services/ai-functions/ops.js';
import { fieldNamesOf } from '../services/ai-functions/log-input.js';
import { functionOptionsOf } from '../services/ai-functions/invoke-options.js';
import { remoteFunctionRef, remoteCallerOf, runRemoteFunction, localFunctionId } from '../services/ai-functions/remote.js';
import { FunctionRunError } from '../services/ai-functions-record/run-error.js';
import { toolError } from './tool-error.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { resolveOperatorAgentName } from '../services/operator/principal.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { networkWordsFor } from '../services/federation/network/visibility-reach.js';
import { networkDirectory } from '../services/federation/network/directory.js';
import type { CapabilityRecord } from '../storage/types/capabilities.js';

export function registerCapabilitiesTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    _emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    /** The session's CURRENT bearer token. An extension-backed capability runs behind the node's own
     *  authenticated HTTP surface, so the caller's token has to travel with the invocation. */
    getToken: () => string | undefined = () => undefined,
    /** What this session holds. A capability over a remote MCP tool asks for mcp:use in it, as the
     *  REST twin does, and the operator's two powers here are asked of it; left out, the session
     *  holds nothing there. */
    scopes: string[] = [],
    /** The session's caller (register-all.ts). Without one, an agent of its own account with `scopes`. */
    sessionCaller?: () => CallerContext,
): void {

    /**
     * Who this session is, in the shape the shared write expects.
     *
     * The identity stays the agent's own GAII: it is what this door has always stored in `ownerGhii`
     * and what its ownership checks have always compared against. The HTTP door stores the owner's
     * GHII there instead, so the record names which of the person's principals registered it. Who may
     * change or delete it is one rule for both surfaces, mayManageCapability
     * (services/capabilities/record.ts): the registrar, the person whose agent registered it, and the
     * operator. An agent does not manage what its owner or a sibling agent registered.
     *
     * Operator-ness is asked of THIS AGENT (services/operator/principal.ts): an operator account's
     * agent holding operator:admin. The role lives on the human, and reading it off the owner record
     * handed it to every agent of the operator. mcp/boards.ts asks the same question the same way.
     */
    async function caller(): Promise<{ gaii: string; isOperator: boolean; aiAllowed: boolean; holds: (word: string) => boolean }> {
        const gaii = getAgentGaii();
        const session = sessionCaller ? sessionCaller() : agentSessionCaller(gaii, '', scopes, config.nodeId, storage);
        // aiAllowed: an AI function's update plan runs its tests as this writer (services/ai-functions/internal/plan.ts).
        // holds: a function in its owner's name takes only the words this session holds (ai-functions/internal/references.ts).
        return { gaii, isOperator: (await resolveOperatorAgentName(storage, gaii, scopes)) !== null, aiAllowed: session.has('ai:use'), holds: (word: string) => session.has(word) };
    }

    /**
     * The capability `id` when this session may reach it by its id (services/capabilities/capability-for.ts,
     * the function GET /v1/capabilities/:id and POST /v1/capabilities/:id/invoke ask): open to it, on
     * its owner's side, or the operator's agent holding operator:admin, whose pass writes the trail.
     */
    function capabilityForSession(id: string, action: 'read' | 'invoke') {
        const session = sessionCaller ? sessionCaller() : agentSessionCaller(getAgentGaii(), '', scopes, config.nodeId, storage);
        return capabilityFor(storage, config, { identity: getAgentGaii(), auth: session.auth }, id, action, withheldActionRight({ storage, config }));
    }

    mcp.registerTool(
        'aimeat_capabilities_list',
        {
            description: descriptionFor('aimeat_capabilities_list'),
            inputSchema: zodShapeFor('aimeat_capabilities_list'),
            annotations: annotationsFor('aimeat_capabilities_list'),
        },
        async (args) => {
            // The network's directory: what the networks of this node offer now (federation phase C.3).
            if ((args as { network?: boolean }).network === true) {
                return { content: [{ type: 'text' as const, text: JSON.stringify(await networkDirectory({ storage, config })) }] };
            }
            // A caller from a node this one shares a network with also finds the capabilities for that
            // network and its tags (federation phase C.2).
            const words = [...await networkWordsFor(storage, config, getAgentGaii())];
            // The declared filters by name: a page size is not one of them, so a page is the store's 20.
            const result = await storage.listCapabilities({
                search: args.search, tags: args.tags, callable: args.callable, authRequired: args.authRequired,
                sourceType: args.source_type,
                visibility: 'public',
                status: 'active',
                leaveOutWithheld: true,
                ...(words.length ? { alsoVisibilities: words } : {}),
            });
            const summary = result.capabilities.map(c => ({
                id: c.id, name: c.name, summary: c.summary,
                callable: c.callable, authRequired: c.authRequired,
                cost: c.cost, tags: c.tags, source: c.source.type,
            }));
            return { content: [{ type: 'text' as const, text: JSON.stringify({ capabilities: summary, total: result.total }) }] };
        },
    );

    mcp.registerTool(
        'aimeat_capabilities_get',
        {
            description: descriptionFor('aimeat_capabilities_get'),
            inputSchema: zodShapeFor('aimeat_capabilities_get'),
            annotations: annotationsFor('aimeat_capabilities_get'),
        },
        async ({ id }) => {
            // The REST twin's rule (services/capabilities-record/reach.ts): this tool served any capability by
            // id, a private one or a draft of another owner included (secaudit2026oct22).
            const found = await capabilityForSession(id, 'read');
            if (!found.ok) return { content: [{ type: 'text' as const, text: `Capability not found: ${id}` }], isError: true };
            const cap = found.capability;
            // An AI function's row carries the function, as on GET /v1/capabilities/:id.
            const fn = cap.source.type === 'ai-function'
                ? await functionDetailFor(storage, cap, isCapabilityOwnersSide(cap, getAgentGaii()), getAgentGaii())
                : null;
            // Another owner's row comes in its public form (services/capabilities/public-view.ts), as on REST.
            const view = capabilityForReader(cap, { identity: getAgentGaii(), operator: (await resolveOperatorAgentName(storage, getAgentGaii(), scopes)) !== null });
            return { content: [{ type: 'text' as const, text: JSON.stringify(fn ? { ...view, function: fn } : view) }] };
        },
    );

    mcp.registerTool(
        'aimeat_capabilities_invoke',
        {
            description: descriptionFor('aimeat_capabilities_invoke'),
            inputSchema: zodShapeFor('aimeat_capabilities_invoke'),
            annotations: annotationsFor('aimeat_capabilities_invoke'),
        },
        async (args) => {
            const callerGhii = getAgentGaii();

            // An AI function on another node runs there, as the caller's own account on that node, through
            // the node they attached (services/ai-functions/remote.ts), as on the REST twin.
            const remote = remoteFunctionRef(args.id, config.nodeId);
            if (remote) {
                try {
                    const session = sessionCaller ? sessionCaller() : agentSessionCaller(callerGhii, '', scopes, config.nodeId, storage);
                    // An MCP session is an agent, never the owner in person.
                    const out = await runRemoteFunction({ storage, config }, remoteCallerOf(session, { scopes, ownerInPerson: false }, session.principal), remote, args.input ?? {}, {
                        ...(args.version ? { version: args.version } : {}), ...((args as { dry_run?: unknown }).dry_run === true ? { dryRun: true } : {}),
                    });
                    return { content: [{ type: 'text' as const, text: JSON.stringify(out) }] };
                } catch (err) {
                    if (err instanceof FunctionRunError) return toolError(err.code, err.message);
                    return withCaughtError({ content: [{ type: 'text' as const, text: `Invoke failed: ${err instanceof Error ? err.message : String(err)}` }], isError: true }, err);
                }
            }

            // What the read path hides, invoke hides too, and it answers "not found" rather than
            // "forbidden" so the id is not confirmed: a private capability, an unknown visibility word
            // and a capability never published reach the owner's side and the operator only
            // (services/capabilities-record/reach.ts; secaudit2026oct22). This tool once invoked anything by
            // id, including another owner's private manual webhook capability.
            // An id that names this node with its owner is this node's own function.
            const found = await capabilityForSession(localFunctionId(args.id, config.nodeId), 'invoke');
            if (!found.ok && found.reason === 'BOUND_USE_ONLY') {
                return toolError('FUNCTION_BOUND_USE_ONLY', 'This AI function runs only through the app or the workflow it is bound to; its author did not allow calling it directly.');
            }
            if (!found.ok) return { content: [{ type: 'text' as const, text: `Capability not found: ${args.id}` }], isError: true };
            const cap = found.capability;

            if (cap.source.type === 'cortex') {
                return { content: [{ type: 'text' as const, text: `This capability is browser-only. Use it in an AIMEAT app: ${cap.usage}` }], isError: true };
            }

            if (!cap.callable) {
                return { content: [{ type: 'text' as const, text: `This capability is not directly callable. ${cap.usage}` }], isError: true };
            }

            const input = args.input || {};
            // An AI function runs as this session (services/ai-functions/run.ts), and its call log
            // keeps the input's field names only, as on the REST twin.
            const isFunction = cap.source.type === 'ai-function';
            const logged = isFunction ? fieldNamesOf(input, cap.inputSchema) : input;
            const accounts = await accountsNow(storage, callerGhii);

            try {
                const { invokeCapability } = await import('../services/capabilities/invoke.js');
                // An MCP session is an agent, never the owner in person: it holds its own scopes.
                const session = sessionCaller ? sessionCaller() : agentSessionCaller(callerGhii, '', scopes, config.nodeId, storage);
                // dry_run, compare_version and check_output, read as the REST twin reads them.
                const opts = isFunction ? functionOptionsOf(args as Record<string, unknown>) : { ok: true as const, value: {} };
                if (!opts.ok) return toolError('INVALID_INPUT', opts.message);
                const result = await invokeCapability(config, storage, cap, input, callerGhii, getToken() ?? '',
                    args.mode || 'normal', undefined, {
                        scopes,
                        ...(isFunction ? { functionCaller: { session, ai: aiCallerOfPrincipal(callerGhii), aiAllowed: session.has('ai:use'), spend: { kind: session.kind, roles: [...session.roles], scopes: [...session.scopes], appGrantId: null } }, ...(args.version ? { functionVersion: args.version } : {}), functionOptions: opts.value } : {}),
                    });

                // Stats AND a line in the capability's call log. This door wrote the counters only,
                // so the log an owner reads to see who has been calling them was missing every
                // invocation an agent made.
                await recordCapabilityInvocation({ storage }, cap, callerGhii, logged, { ok: true, durationMs: result.duration_ms }, accounts);

                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                const code = (err as { code?: unknown })?.code;
                // A function's failure is logged by its code alone, as on the REST twin.
                await recordCapabilityInvocation({ storage }, cap, callerGhii, logged,
                    { ok: false, message: isFunction ? (typeof code === 'string' ? code : 'INVOKE_FAILED') : message }, accounts);
                const prefix = isFunction && typeof code === 'string' ? `${code}: ` : '';
                return withCaughtError({ content: [{ type: 'text' as const, text: `Invoke failed: ${prefix}${message}` }], isError: true }, err);
            }
        },
    );

    // ── CRUD Tools ──

    mcp.registerTool(
        'aimeat_capabilities_create',
        {
            description: descriptionFor('aimeat_capabilities_create'),
            inputSchema: zodShapeFor('aimeat_capabilities_create'),
            annotations: annotationsFor('aimeat_capabilities_create'),
        },
        async (args) => {
            try {
                // The node's publishing policy, the moderation rule and the record shape all live in
                // the shared write. The caller says draft or active; a PUBLIC capability on a
                // moderated node still waits for review whichever was asked for.
                const created = await createCapability({ storage, config }, await caller(), {
                    id: args.id, name: args.name, summary: args.summary, visibility: args.visibility as CapabilityRecord['visibility'] | undefined,
                    callable: args.callable, inputSchema: args.inputSchema, outputSchema: args.outputSchema,
                    usage: args.usage, whenToUse: args.whenToUse, tags: args.tags,
                    status: args.status,
                    // The rest of what POST /v1/capabilities takes, under the same names.
                    whenNotToUse: args.whenNotToUse, source: args.source, authRequired: args.authRequired,
                    exports: args.exports as CapabilityCreateInput['exports'], examples: args.examples,
                    dependencies: args.dependencies, webhookUrl: args.webhookUrl,
                    trustRequired: args.trustRequired, redactedFields: args.redactedFields,
                    // An AI function's definition: the shared write hands it to the function service.
                    ...(args.function !== undefined ? { function: args.function } : {}),
                });
                if (!created.ok) {
                    return { content: [{ type: 'text' as const, text: `${created.code}: ${created.message}` }], isError: true };
                }
                return { content: [{ type: 'text' as const, text: JSON.stringify(created.value) }] };
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                return withCaughtError({ content: [{ type: 'text' as const, text: `Create failed: ${message}` }], isError: true }, err);
            }
        },
    );

    mcp.registerTool(
        'aimeat_capabilities_update',
        {
            description: descriptionFor('aimeat_capabilities_update'),
            inputSchema: zodShapeFor('aimeat_capabilities_update'),
            annotations: annotationsFor('aimeat_capabilities_update'),
        },
        async (args) => {
            // Which fields this tool accepts is the catalog's declaration. What happens to them —
            // ownership, the moderation rule on a status change, the updatedAt stamp — is shared.
            const updates: Record<string, unknown> = {};
            if (args.name !== undefined) updates.name = args.name;
            if (args.summary !== undefined) updates.summary = args.summary;
            if (args.tags !== undefined) updates.tags = args.tags;
            if (args.visibility !== undefined) updates.visibility = args.visibility;
            if (args.status !== undefined) updates.status = args.status;
            if (args.usage !== undefined) updates.usage = args.usage;
            if (args.whenToUse !== undefined) updates.whenToUse = args.whenToUse;
            if (args.whenNotToUse !== undefined) updates.whenNotToUse = args.whenNotToUse;
            // The rest of what PUT /v1/capabilities/:id takes, under the same names. updateCapability
            // picks them from PATCHABLE_CAPABILITY_FIELDS and checks the source and the webhook.
            for (const field of ['callable', 'inputSchema', 'outputSchema', 'deprecationMessage', 'replacedBy', 'source',
                'authRequired', 'exports', 'examples', 'dependencies', 'webhookUrl', 'trustRequired', 'redactedFields'] as const) {
                if (args[field] !== undefined) updates[field] = args[field];
            }
            // A new version of an AI function (services/ai-functions/ops.ts updateFunctionCapability).
            if (args.function !== undefined) updates.function = args.function;

            const updated = await updateCapability({ storage, config }, await caller(), args.id, updates);
            if (!updated.ok) {
                return { content: [{ type: 'text' as const, text: `${updated.code}: ${updated.message}` }], isError: true };
            }
            return { content: [{ type: 'text' as const, text: JSON.stringify(updated.value) }] };
        },
    );

    mcp.registerTool(
        'aimeat_capabilities_delete',
        {
            description: descriptionFor('aimeat_capabilities_delete'),
            inputSchema: zodShapeFor('aimeat_capabilities_delete'),
            annotations: annotationsFor('aimeat_capabilities_delete'),
        },
        async ({ id }) => {
            const removed = await deleteCapability({ storage, config }, await caller(), id);
            if (!removed.ok) {
                return { content: [{ type: 'text' as const, text: `${removed.code}: ${removed.message}` }], isError: true };
            }
            return { content: [{ type: 'text' as const, text: JSON.stringify({ deleted: true, id }) }] };
        },
    );

    mcp.registerTool(
        'aimeat_capabilities_vouch',
        {
            description: descriptionFor('aimeat_capabilities_vouch'),
            inputSchema: zodShapeFor('aimeat_capabilities_vouch'),
            annotations: annotationsFor('aimeat_capabilities_vouch'),
        },
        // The comment LANDS now: a vouch is a row per voucher (the audit's dead-counter finding,
        // fixed 2026-08-28), and the text is stored beside it.
        async ({ id, comment }) => {
            const vouched = await vouchCapability({ storage, config }, await caller(), id, comment);
            if (!vouched.ok) {
                return { content: [{ type: 'text' as const, text: `${vouched.code}: ${vouched.message}` }], isError: true };
            }
            return { content: [{ type: 'text' as const, text: JSON.stringify(vouched.value) }] };
        },
    );
}
