/**
 * @file cortex.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP cortex lifecycle tools. Provides 5 tools for cortex extension management:
 *   list, install, activate, deactivate, and delete cortex extensions via the MCP protocol.
 * @structure
 *   - registerCortexTools() - registers all cortex tools on an McpServer instance
 * @usage
 *   import { registerCortexTools } from './cortex.js';
 *   registerCortexTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
 * @version-history
 *   2026-12-30 — The upload address of aimeat_cortex_install carries the publish gate's answer for the session.
 *   2026-12-29 — aimeat_cortex_activate on an active cortex answers as REST does (services/cortex/already-active.ts):
 *     code_loaded false and how new code is shipped.
 *   2026-12-27 — Switching a cortex on asks the moderator's decision, and an operator's act against somebody's cortex asks a reason (consumer accounts phase 5).
 *   2026-12-26 — `used_by` names the apps the app list shows the caller (security review portion 63, CB1).
 *   2026-12-26 — aimeat_cortex_install gives no upload address while the operator has cortex turned off
 *     (security review portion U8).
 *   2026-12-20 — aimeat_cortex_delete takes `force` and passes it to deleteCortex, which refuses
 *     CORTEX_IN_USE while published apps load the cortex.
 *   2026-12-19 — The upload address of an operator's agent takes a library for the node's shelf
 *     (services/cortex-record/library.ts).
 *   2026-12-16 — aimeat_cortex_activate, _deactivate and _delete pass the operator answer of this agent
 *     (an operator account's agent holding operator:admin), as their REST routes do; the three passed
 *     false and refused that agent another person's cortex (security review portion 16, C3).
 *   2026-11-13 — aimeat_cortex_list filters by namespace and visibility, through the same
 *     listVisibleCortexes GET /v1/cortex calls (structure programme 2026-11, unit 3b).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — aimeat_cortex_install (install, and update:true under a new name) asks the publish
 *     gate with the session's caller when the manifest asks for `public`, and renders the cortex's
 *     `visibility` and `publish_request` (services/cortex-visibility.ts; plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-05 — aimeat_cortex_install registers the catalog's schema, and its upload offer is
 *     cortexUploadOffer(), the one POST /v1/cortex answers (secaudit 2026-10, M3).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.9.1 -- 2026-09-26 -- The upload response and the refusal of update:true without a manifest say
 *     that a ZIP under the name of a cortex the caller installed replaces it in place, as the upload
 *     endpoint does (secaudit 2026-09, R4 4b).
 *   v1.9.0 -- 2026-09-27 -- aimeat_cortex_list takes `name` (one cortex in full) and `include_source`
 *     (its manifest and libs, cortex:write), through services/cortex-read.ts like the REST reads.
 *   v1.8.2 -- 2026-09-26 -- The caller carries its resolved identity, which for an MCP session is the
 *     agent's own GAII; an activation publishes the cortex's actions under it (secaudit 2026-09, R3 7c).
 *   v1.8.1 -- 2026-09-26 -- The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.8.0 -- 2026-09-24 -- SECURITY (audit A8-1): the namespace claim on install and redeploy is
 *     asked of the agent through services/operator-principal.ts, so it takes operator:admin. It was
 *     read off the owner record, so every agent of an operator holding cortex:write carried it.
 *   v1.7.0 -- 2026-09-13 -- aimeat_cortex_install takes update:true and redeploys through
 *     upsertCortex(), the function PUT /v1/cortex/:name runs, and both answers carry lib_urls. The
 *     tool was create-only and told the agent to use the HTTP route, so an MCP-only agent could
 *     update a live cortex only by deleting it, which breaks every app loading its lib until the
 *     new one is active. update without a manifest is refused: the ZIP road cannot replace.
 *   v1.0.0 - 2026-05-02 - Initial creation: 5 tools for cortex lifecycle management via MCP
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.0 -- 2026-08-11 -- The inline install branch checks namespace ownership, which the HTTP door
 *     and the presigned road both do. Cortex lib files are served as JavaScript from the apex origin,
 *     so a fresh name inside another owner's namespace was a squat on their front door.
 *   v1.4.0 -- 2026-08-11 -- Install, activate, deactivate and delete call
 *     services/cortex-lifecycle.ts, the same functions POST/DELETE /v1/cortex and the
 *     activate/deactivate routes call. Three of the four were doing less than their HTTP twin:
 *     activate flipped the status without materialising the cortex's components, deactivate
 *     without tearing them down, delete without removing the seed-data memory. What stays here is
 *     the upload-mode branch, the text rendering and the resource notification.
 *   v1.5.0 -- 2026-09-03 -- cortex_list carries `used_by` (the dependency map).
 *   v1.6.0 -- 2026-09-05 -- cortex_list passes through visibleCortexes, the same fence GET /v1/cortex
 *     applies. It returned every owner's PRIVATE cortex to any session until now — the tool surface
 *     and the HTTP door leaked the same way, so the rule lives in services/cortex-lifecycle.ts and
 *     both call it. Bundled system@<nodeId> cortexes stay visible to everyone; see that file for why
 *     a naive owner fence would have hidden all of them.
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { localAccountName } from '../utils/gaii.js';
import { cortexUploadOffer } from '../services/cortex/upload-offer.js';
import { featureOff } from '../services/feature-switch/switch.js';
import { resolveOperatorAgentName } from '../services/operator/principal.js';
import {
    installCortex, activateCortex, deactivateCortex, deleteCortex,
    type CortexCaller, type CortexRefusal,
} from '../services/cortex/lifecycle.js';
import { listVisibleCortexes } from '../services/cortex/cortex-list.js';
import { upsertCortex } from '../services/cortex/upsert.js';
import { cortexLibUrls } from '../services/cortex/lib-urls.js';
import { annotationsFor } from './annotations.js';
import { dependencyIndex, visibleAppRefs, usedBySummary } from '../services/dependency-map.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { cortexDetail, cortexSource } from '../services/cortex/read.js';
import { toolError } from './tool-error.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';
import type { PublishGateInput } from '../services/publish-requests/door.js';
import { publishAskOf } from '../services/publish-requests/ask.js';
import { cortexAskedFields } from '../services/cortex/visibility.js';
import { cortexActGate } from '../services/content-review/cortex-acts.js';
import { alreadyActiveAnswer } from '../services/cortex/already-active.js';

export function registerCortexTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    emitResourceListChanged: (agentGaii: string) => void,
    /** This session's granted scopes: the namespace claim is asked of them. */
    scopes: readonly string[] = [],
    /** The session's caller (services/caller-context.ts): the publish gate asks about it. */
    sessionCaller?: () => CallerContext,
): void {
    /** The publish gate's caller: the session's, or one built from this session's facts. */
    const publishGate = (): PublishGateInput => ({
        caller: sessionCaller ? sessionCaller() : agentSessionCaller(getAgentGaii(), localAccountName(getAgentGaii()), scopes, config.nodeId, storage),
    });

    /**
     * The owner behind this session. Every ownership check here compares against it, and it is what
     * an installed cortex records as `installedBy`.
     *
     * An agent session's sub is a GAII, so the owner is its middle part. An owner session's sub is
     * the bare owner name already, which is why the fallback is the sub and not the empty string:
     * with '' the four tools disagreed, install writing `installedBy: 'alice'` while activate
     * compared 'alice' against '' and refused the owner their own cortex.
     */
    const callerOwner = localAccountName(getAgentGaii());

    /**
     * The caller as services/cortex/lifecycle.ts sees it.
     *
     * `isOperator` is the operator answer asked of THIS AGENT: an operator account's agent holding
     * operator:admin (services/operator/principal.ts), the answer POST /v1/cortex/:name/activate,
     * /deactivate and DELETE /v1/cortex/:name give through routes/cortex/caller.ts. Until 2026-12-16
     * the lifecycle three passed false here, so the operator's agent managed another person's cortex
     * over REST and was refused the same act over MCP (security review portion 16, coherence C3; an
     * agent that holds the permission does what its person can, as ruled on 2026-12-15). The place
     * trail records the agent as the actor on both surfaces.
     */
    const operatorAnswer = async (): Promise<boolean> =>
        (await resolveOperatorAgentName(storage, getAgentGaii(), scopes)) !== null;
    // An MCP session is always an agent (mcp/index.ts refuses a token that names no agent), and an
    // agent's resolved identity is its own GAII: the same string is the actor and the identity.
    const agentCaller = (isOperator = false): CortexCaller => ({
        ownerName: callerOwner,
        gaii: getAgentGaii(),
        identity: getAgentGaii(),
        isOperator,
    });

    /**
     * A refusal, as text. On a named cortex both "no such name" and "not yours" answer the same
     * sentence: this surface has always refused that way, so that probing names cannot confirm what
     * another owner has installed. The HTTP routes answer a private cortex the same way, and 403
     * for a public one, which the caller may read anyway (lifecycle.ts notYoursRefusal).
     */
    const refusalText = (refusal: CortexRefusal, name?: string): string =>
        (name && (refusal.code === 'NOT_FOUND' || refusal.code === 'FORBIDDEN'))
            ? `Cortex extension not found: ${name}`
            : `${refusal.code}: ${refusal.message}`;

    // ── Tool 1: aimeat_cortex_list ──
    mcp.registerTool(
        'aimeat_cortex_list',
        {
            description: descriptionFor('aimeat_cortex_list'),
            inputSchema: zodShapeFor('aimeat_cortex_list'),
            annotations: annotationsFor('aimeat_cortex_list'),
        },
        async ({ name, include_source, namespace, visibility }) => {
            // One cortex: the same reads GET /v1/cortex/:name and its /export make (services/cortex/read.ts).
            if (name) {
                // The two filters narrow the list; one named cortex has nothing to narrow.
                if (namespace || visibility) {
                    return { ...toolError('INVALID_INPUT', 'namespace and visibility filter the list. Leave them out when you name one cortex.') };
                }
                const detail = await cortexDetail(storage, config, agentCaller(), name);
                if (!detail.ok) return { ...toolError(detail.code, detail.message) };
                if (!include_source) return { content: [{ type: 'text' as const, text: JSON.stringify(detail.data) }] };
                if (!scopeIsCovered(scopes, 'cortex:write')) {
                    return { ...toolError('SCOPE_DENIED', 'Reading a cortex\x27s source needs the "cortex:write" permission, the same scope replacing it needs.') };
                }
                const source = await cortexSource(storage, config, agentCaller(), name);
                if (!source.ok) return { ...toolError(source.code, source.message) };
                return { content: [{ type: 'text' as const, text: JSON.stringify({ ...detail.data, source: source.data }) }] };
            }
            // The same fence GET /v1/cortex applies: public, the node's own bundled ones, and the
            // caller's own. This tool listed every owner's private cortex until 2026-09-05.
            // The filters narrow; canSeeCortex decides what they may narrow over, as on the route.
            const extensions = await listVisibleCortexes(storage, agentCaller(), config.nodeId, {
                namespace: namespace || undefined,
                visibility: visibility || undefined,
            });
            // Who loads each cortex, from the dependency map (the rows GET /v1/cortex carries too).
            const deps = await dependencyIndex(storage);
            const { visible } = await visibleAppRefs(storage, { auth: publishGate().caller.auth, operator: await operatorAnswer(), nodeId: config.nodeId });
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify(extensions.map(ext => ({
                        name: ext.name,
                        version: ext.version,
                        description: ext.description,
                        status: ext.status,
                        used_by: usedBySummary(deps.byCortex.get(ext.name), visible),
                        visibility: ext.visibility,
                        tags: ext.tags,
                        namespace: ext.namespace,
                        author: ext.author,
                        installed_at: ext.installedAt,
                        activated_at: ext.activatedAt,
                    }))),
                }],
            };
        },
    );

    // ── Tool 2: aimeat_cortex_install ──
    mcp.registerTool(
        'aimeat_cortex_install',
        {
            description: descriptionFor('aimeat_cortex_install'),
            inputSchema: zodShapeFor('aimeat_cortex_install'),
            annotations: annotationsFor('aimeat_cortex_install'),
        },
        async ({ manifest, libs, update }) => {
            const agentGaii = getAgentGaii();

            // The ZIP upload takes no options: its handler installs a new name and replaces a cortex
            // of the uploader's own by name, whatever a flag says, so a flag minted into the token
            // would be carried and then ignored. update:true belongs to the inline redeploy, and a
            // call that sets it without a manifest is told which code path does what.
            if (!manifest && update) {
                return {
                    content: [{
                        type: 'text' as const,
                        text: 'update:true takes the inline manifest: send the manifest YAML and the libs map in this call. '
                            + 'To redeploy from a ZIP, call without update and upload the ZIP: one that carries the name of a cortex you installed replaces it in place.',
                    }],
                    isError: true,
                };
            }

            // --- UPLOAD MODE: no manifest, the presigned offer POST /v1/cortex answers for mode presigned ---
            if (!manifest) {
                const off = featureOff(config, 'cortex');
                if (off) return { content: [{ type: 'text' as const, text: refusalText(off) }], isError: true };
                // The gate's answer for this session travels in the token, as POST /v1/cortex carries it.
                const ask = publishAskOf({ storage, config }, publishGate().caller, undefined, { quiet: true });
                return { content: [{ type: 'text' as const, text: JSON.stringify(await cortexUploadOffer(config, agentGaii, ask, (await resolveOperatorAgentName(storage, agentGaii, scopes)) !== null)) }] };
            }

            // --- INLINE MODE: manifest provided, process immediately ---

            // The operator answer buys one thing here: a namespace this owner does not own. Asked of
            // the agent and its scopes, never of the owner record alone, which handed the claim to
            // every agent of an operator holding cortex:write.
            const caller = agentCaller((await resolveOperatorAgentName(storage, agentGaii, scopes)) !== null);

            // --- REDEPLOY: the same upsert PUT /v1/cortex/:name performs (routes/cortex.ts). ---
            // The operator role buys the namespace claim here, as it does on install, and NOT the
            // replacement of another owner's cortex: that stays with the HTTP door, like the
            // lifecycle tools below. A cortex that is not yours is refused in the words the install
            // branch already uses for a name another owner holds.
            if (update) {
                const up = await upsertCortex({ storage, config }, caller, { manifest, libs, publishGate: publishGate() }, false);
                if (!up.ok) {
                    return { content: [{ type: 'text' as const, text: refusalText(up.refusal) }], isError: true };
                }
                const done = up.value;
                emitResourceListChanged(agentGaii);
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            name: done.record.name,
                            namespace: done.record.namespace,
                            version: done.record.version,
                            status: done.record.status,
                            action: done.action,
                            ...(done.action === 'updated' ? { reinitialized: done.reinitialized } : {}),
                            component_count: done.record.components.length,
                            ...(done.action !== 'unchanged' ? { warnings: done.warnings } : {}),
                            ...(done.action === 'created' ? { visibility: done.record.visibility, ...cortexAskedFields(done.asked, done.warnings) } : {}),
                            lib_urls: cortexLibUrls(config.baseUrl, done.record),
                        }),
                    }],
                };
            }

            // A manifest asking for `public` asks the node's publish gate, as POST /v1/cortex does.
            const out = await installCortex({ storage, config }, caller, { manifest, libs, publishGate: publishGate() });
            if (!out.ok) {
                // An installed name of your own is a redeploy the caller did not ask for; say how.
                const hint = out.refusal.code === 'CONFLICT'
                    ? ' Pass update: true with the same manifest and libs to replace it in place.' : '';
                return { content: [{ type: 'text' as const, text: refusalText(out.refusal) + hint }], isError: true };
            }

            const { record, warnings, asked } = out.value;
            emitResourceListChanged(agentGaii);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        name: record.name,
                        namespace: record.namespace,
                        version: record.version,
                        status: record.status,
                        visibility: record.visibility,
                        installed_at: record.installedAt,
                        installed_by: record.installedBy,
                        component_count: record.components.length,
                        warnings,
                        ...cortexAskedFields(asked, warnings),
                        // The exact script src for each lib. The address follows the record's name,
                        // and an author who guessed the namespaced form got a 404 inside the app.
                        lib_urls: cortexLibUrls(config.baseUrl, record),
                    }),
                }],
            };
        },
    );

    // ── Tool 3: aimeat_cortex_activate ──
    mcp.registerTool(
        'aimeat_cortex_activate',
        {
            description: descriptionFor('aimeat_cortex_activate'),
            inputSchema: zodShapeFor('aimeat_cortex_activate'),
            annotations: annotationsFor('aimeat_cortex_activate'),
        },
        async ({ name }) => {
            const agentGaii = getAgentGaii();
            const gate = await cortexActGate({ storage, config }, publishGate().caller.auth, name, 'on');
            if (gate.refusal) return toolError(gate.refusal.code, gate.refusal.message);
            const out = await activateCortex({ storage, config }, agentCaller(await operatorAnswer()), name);
            if (!out.ok) {
                return { content: [{ type: 'text' as const, text: refusalText(out.refusal, name) }], isError: true };
            }

            const { extension, activatedAt, alreadyActive } = out.value;
            if (alreadyActive) {
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify(alreadyActiveAnswer(extension.name, activatedAt)),
                    }],
                };
            }

            emitResourceListChanged(agentGaii);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        name: extension.name,
                        status: 'active',
                        activated_at: activatedAt,
                    }),
                }],
            };
        },
    );

    // ── Tool 4: aimeat_cortex_deactivate ──
    mcp.registerTool(
        'aimeat_cortex_deactivate',
        {
            description: descriptionFor('aimeat_cortex_deactivate'),
            inputSchema: zodShapeFor('aimeat_cortex_deactivate'),
            annotations: annotationsFor('aimeat_cortex_deactivate'),
        },
        async ({ name }) => {
            const agentGaii = getAgentGaii();
            const gate = await cortexActGate({ storage, config }, publishGate().caller.auth, name, 'off');
            if (gate.refusal) return toolError(gate.refusal.code, gate.refusal.message);
            const out = await deactivateCortex({ storage, config }, agentCaller(await operatorAnswer()), name);
            if (!out.ok) {
                return { content: [{ type: 'text' as const, text: refusalText(out.refusal, name) }], isError: true };
            }

            const { extension, alreadyInactive } = out.value;
            if (alreadyInactive) {
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            name: extension.name,
                            status: 'inactive',
                            message: 'Extension is already inactive',
                        }),
                    }],
                };
            }

            emitResourceListChanged(agentGaii);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        name: extension.name,
                        status: 'inactive',
                    }),
                }],
            };
        },
    );

    // ── Tool 5: aimeat_cortex_delete ──
    mcp.registerTool(
        'aimeat_cortex_delete',
        {
            description: descriptionFor('aimeat_cortex_delete'),
            inputSchema: zodShapeFor('aimeat_cortex_delete'),
            annotations: annotationsFor('aimeat_cortex_delete'),
        },
        async ({ name, force }) => {
            const agentGaii = getAgentGaii();
            // CORTEX_IN_USE while published apps load it, unless force (services/cortex/lifecycle.ts).
            const gate = await cortexActGate({ storage, config }, publishGate().caller.auth, name, 'delete');
            if (gate.refusal) return toolError(gate.refusal.code, gate.refusal.message);
            const out = await deleteCortex({ storage, config }, agentCaller(await operatorAnswer()), name, { force: force === true });
            if (!out.ok) {
                return { content: [{ type: 'text' as const, text: refusalText(out.refusal, name) }], isError: true };
            }

            emitResourceListChanged(agentGaii);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        deleted: true,
                        name,
                    }),
                }],
            };
        },
    );
}
