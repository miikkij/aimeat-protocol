/**
 * @file agent-management.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Public MCP tools for owner-managed agent attributes (mode, tags, console address).
 *   Mirrors the connector-side module at src/cli/connect/mcp/tools/agent-management.ts
 *   so Claude Desktop and other public MCP clients have parity with what
 *   aimeat-crewai liaisons see via the local connector.
 *
 *   These tools let the calling agent modify another same-owner agent's
 *   classification metadata (mode, tags). The caller must be authenticated
 *   as an agent; same-owner ownership is enforced before any mutation.
 * @structure
 *   - registerAgentManagementTools() -- registers aimeat_agent_mode_set, aimeat_agent_tags_set and
 *     aimeat_agent_console_set
 * @usage
 *   import { registerAgentManagementTools } from './agent-management.js';
 *   registerAgentManagementTools(mcp, storage, config, getAgentGaii, emitU, emitL, scopes, caller);
 * @version-history
 *   2026-12-29 — aimeat_connector_remove: remove a computer and end the keys of the agents on it.
 *   2026-12-25 — aimeat_agent_description_set writes and resets another agent's directives, through
 *     services/agent/directives-write.ts (security review, item E1.2).
 *   2026-11-26 — aimeat_agent_runtime_report passes the calling agent too (the fence of S10); the mode and
 *     run-mode tools answer a refusal as `CODE: message` (toolError), so its code reaches the caller.
 *   2026-11-26 — aimeat_agent_run_mode_set passes the calling agent, so the fence for a required operator
 *     service's agent spares the agent itself (services/agent/profile-write.ts requiredAgentFence).
 *   2026-10-31 — aimeat_agent_propose's approval_url is the proposal's own page on the home (v31 K51).
 *   2026-10-27 — aimeat_agent_runtime_report refuses the shared anonymous principal with AUTH_REQUIRED,
 *     as aimeat_agent_tags_set does (secaudit2026oct26, runtime-source:shared-anonymous-agent-self-report).
 *   2026-10-27 — aimeat_agent_mode_set passes the session's agent to setAgentMode, which tells the owner
 *     when an agent changed a mode (secaudit2026oct26).
 *   2026-10-24 — aimeat_agent_tags_set refuses the shared anonymous principal with AUTH_REQUIRED, as
 *     PATCH /v1/agents/:name/tags does (secaudit2026oct22).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-31 — aimeat_connector_program_set: allow or stop a program a computer may start for an
 *     agent, through services/connector-programs.ts, the function the REST route calls
 *     (wish-koneen-ohjelmaluettelo-nodeen-sallitut-ja-hyv-ksynt-odottava).
 *   2026-10-18 — aimeat_agent_propose's next_step says when the proposed agent may invite people (proposalNextStep with the proposal's permissions).
 *   2026-10-14 — aimeat_connector_list answers `tunnel_enabled` too, through connectorListAnswer, the
 *     function GET /v1/agents/v2/connectors calls.
 *   2026-10-10 — aimeat_connector_list and aimeat_connector_rename: the machines the owner's agents
 *     run on, through services/connector-registry.ts, the same functions the REST routes call.
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.9.0 -- 2026-10-02 -- aimeat_agent_runtime_report takes `llm` ('node' | 'machine'), and an agent
 *     reports its own runtime without agent:write (scope-exempt, the sibling check in the handler).
 *   v1.8.0 -- 2026-10-02 -- aimeat_agent_tags_set: an agent sets its own tags without agent:write,
 *     and another agent's still need it. The tool moves to SCOPE_EXEMPT_TOOLS so an agent without
 *     the word sees it, and the sibling check sits in the handler.
 *   v1.7.0 -- 2026-10-02 -- aimeat_agent_propose answers with `approval_url` and the service's own
 *     next_step sentence, the same two the REST answer gives.
 *   v1.6.1 -- 2026-09-26 -- The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.6.0 -- 2026-09-08 -- aimeat_agent_propose, which aimeat_agent_basics_get's own description
 *     had been telling agents to call since 2026-09-02 without it existing. Creates nothing: the
 *     approve door stays the owner in person. The registration now takes the session's scopes,
 *     because the ceiling this applies is "no more than the caller holds".
 *   v1.5.0 -- 2026-08-31 -- aimeat_agent_basics_get: the chat road to the one-press basic agents.
 *     Read-only on purpose. The creating door is requireOwnerPrincipal() and stays there, so the
 *     tool tells the agent what to say and where to send the person, and the person presses.
 *   v1.0.0 -- 2026-05-29 -- Initial creation. Closes public/connector parity drift
 *     for mode_set + tags_set (connector-only since 1.12.1).
 *   v1.1.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.2.0 -- 2026-06-24 -- Tag pattern allows ':' (faceted prefix:value tags compose with
 *     aimeat_discover's tags filter); '@' stays excluded.
 *   v1.4.0 -- 2026-08-13 -- aimeat_agent_console_set: where an agent's HOST manages it. An agent
 *     created by a sibling in a fleet runtime the node cannot see left the owner with a card and no
 *     way through to the thing itself; the sibling that built it is the party that knows the address.
 *   v1.3.0 -- 2026-08-11 -- Both writes go through services/agent-profile-write.ts, shared with
 *     PATCH /v1/agents/:name/tags and PATCH /v1/agents/:name/mode. The mode copy here never
 *     re-derived the Hello Integration step list, so a crew self-setting task-runner through this
 *     tool, which is the caller the HTTP handler's comment names, kept the full flow and read
 *     7/16 where 7/7 was the truth.
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { parseGAII, localAccountName, agentGaiiFromIdentifier } from '../utils/gaii.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { toolError } from './tool-error.js';
import { isAnonymousPrincipal, ANONYMOUS_PRINCIPAL_REFUSAL } from '../auth/anonymous-principal.js';
import { setAgentTags, setAgentMode, setAgentRunMode, setAgentRuntimeSource, setAgentDescription, setAgentConsoleUrl } from '../services/agent/profile-write.js';
import { directivesView, resetAgentDirectives, writeAgentDirectives } from '../services/agent/directives-write.js';
import { describeBasicAgents, requestBasicAgents } from '../services/agent/basic-agents.js';
import { proposeAgent, proposalApprovalUrl, proposalNextStep } from '../services/agent/proposals.js';
import { connectorListAnswer, renameConnector } from '../services/connector/registry.js';
import { removeComputer } from '../services/agents/remove-computer.js';
import { setProgramDecision } from '../services/connector-programs/programs.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';

export function registerAgentManagementTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    _emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    /** What THIS session was granted. The proposal ceiling reads it: an agent may not propose a
     *  principal that can do more than the agent proposing it. */
    sessionScopes: string[] = [],
    /** The session's caller (services/caller-context.ts): this token's scopes and roles. */
    caller: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();

    // ── Tool: aimeat_agent_tags_set ──
    // Replaces the owner-managed tag list on a same-owner agent. Convention:
    // 'crew:<name>', 'source:<name>', 'role:<name>', 'project:<name>'. Any
    // lowercase alphanumeric-plus-`._-` string is accepted, max 20 tags.
    mcp.registerTool(
        'aimeat_agent_tags_set',
        {
            description: descriptionFor('aimeat_agent_tags_set'),
            inputSchema: zodShapeFor('aimeat_agent_tags_set'),
            annotations: annotationsFor('aimeat_agent_tags_set'),
        },
        async ({ target_agent_name, tags }) => {
            const callerParsed = parseGAII(agentGaii);
            if (!callerParsed) {
                return { content: [{ type: 'text' as const, text: 'Could not resolve caller identity' }], isError: true };
            }
            // The shared anonymous agent sets no tags, as PATCH /v1/agents/:name/tags refuses it: every
            // holder of the minted token is that one agent, and its tags are on its public card.
            if (isAnonymousPrincipal({ sub: agentGaii })) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            // Its own tags need no agent:write; a sibling's do (auth/self-or-scope.ts, the same rule
            // as PATCH /v1/agents/:name/tags). The tool is scope-exempt so an agent without the word
            // still sees it, which puts the sibling check here.
            const self = agentGaiiFromIdentifier(target_agent_name, localAccountName(agentGaii), config.nodeId) === agentGaii;
            if (!self && !scopeIsCovered(sessionScopes, 'agent:write')) {
                return toolError('SCOPE_DENIED', 'Scope "agent:write" required to set another agent\'s tags. An agent may set its own without it.');
            }

            const outcome = await setAgentTags({ storage, config }, localAccountName(agentGaii), target_agent_name, tags);
            if (!outcome.ok) {
                return { content: [{ type: 'text' as const, text: outcome.message }], isError: true };
            }
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        gaii: outcome.agent.gaii,
                        name: outcome.agent.name,
                        tags: outcome.agent.tags ?? [],
                    }),
                }],
            };
        },
    );

    // ── Tool: aimeat_agent_description_set ──
    // The sentence a stranger reads on the A2A card. Write-once until 2026-09-03; the NAME stays
    // immutable because it is part of the GAII, and a description carries no identity.
    mcp.registerTool(
        'aimeat_agent_description_set',
        {
            description: descriptionFor('aimeat_agent_description_set'),
            inputSchema: zodShapeFor('aimeat_agent_description_set'),
            annotations: annotationsFor('aimeat_agent_description_set'),
        },
        async ({ target_agent_name, description, directives, reset_directives }) => {
            const callerParsed = parseGAII(agentGaii);
            if (!callerParsed) return { content: [{ type: 'text' as const, text: 'Could not resolve caller identity' }], isError: true };
            // One of the three per call, so an answer says what was done and nothing is done by halves.
            if ([description !== undefined, directives !== undefined, reset_directives === true].filter(Boolean).length !== 1) {
                return toolError('INVALID_INPUT', 'Give one of description, directives or reset_directives: true.');
            }
            if (directives !== undefined) {
                const set = await writeAgentDirectives({ storage, config }, caller(), target_agent_name, directives);
                if (!set.ok) return toolError(set.code, set.message);
                return { content: [{ type: 'text' as const, text: JSON.stringify({ gaii: set.agent.gaii, name: set.agent.name, directives: directivesView(set.record) }) }] };
            }
            if (reset_directives) {
                const reset = await resetAgentDirectives({ storage, config }, caller(), target_agent_name);
                if (!reset.ok) return toolError(reset.code, reset.message);
                return { content: [{ type: 'text' as const, text: JSON.stringify({ gaii: reset.agent.gaii, name: reset.agent.name, deleted: reset.deleted }) }] };
            }
            const outcome = await setAgentDescription({ storage, config }, localAccountName(agentGaii), target_agent_name, description);
            if (!outcome.ok) return { content: [{ type: 'text' as const, text: outcome.message }], isError: true };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ gaii: outcome.agent.gaii, name: outcome.agent.name, description: outcome.agent.description ?? '' }) }] };
        },
    );

    // ── Tool: aimeat_agent_run_mode_set ──
    // How the agent is meant to be RUN, which is the NODE's switch and not a definition's: a queued
    // task auto-activates only for a task-runner (agent-task-rules.ts), and a spawner's roster is
    // GET /v1/agents?run_mode=spawn. Works on any agent the owner has, whatever runs it — a crew
    // whose behaviour lives in Python was locked out of that whole path while this had no tool, and
    // an owner with a browser was the only party who could set it.
    mcp.registerTool(
        'aimeat_agent_run_mode_set',
        {
            description: descriptionFor('aimeat_agent_run_mode_set'),
            inputSchema: zodShapeFor('aimeat_agent_run_mode_set'),
            annotations: annotationsFor('aimeat_agent_run_mode_set'),
        },
        async ({ target_agent_name, run_mode }) => {
            const callerParsed = parseGAII(agentGaii);
            if (!callerParsed) return { content: [{ type: 'text' as const, text: 'Could not resolve caller identity' }], isError: true };
            const outcome = await setAgentRunMode({ storage, config }, localAccountName(agentGaii), target_agent_name, run_mode, agentGaii);
            if (!outcome.ok) return toolError(outcome.code, outcome.message);
            return { content: [{ type: 'text' as const, text: JSON.stringify({ gaii: outcome.agent.gaii, name: outcome.agent.name, run_mode: outcome.agent.runMode ?? null }) }] };
        },
    );

    // ── Tool: aimeat_agent_runtime_report ──
    // What code backs the agent. Recorded, never checked — the node does not run the process.
    mcp.registerTool(
        'aimeat_agent_runtime_report',
        {
            description: descriptionFor('aimeat_agent_runtime_report'),
            inputSchema: zodShapeFor('aimeat_agent_runtime_report'),
            annotations: annotationsFor('aimeat_agent_runtime_report'),
        },
        async ({ target_agent_name, ...src }) => {
            const callerParsed = parseGAII(agentGaii);
            if (!callerParsed) return { content: [{ type: 'text' as const, text: 'Could not resolve caller identity' }], isError: true };
            // As PATCH /v1/agents/:name/runtime-source: the shared anonymous agent reports no runtime
            // (secaudit2026oct26, runtime-source:shared-anonymous-agent-self-report).
            if (isAnonymousPrincipal({ sub: agentGaii })) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            // Its own report needs no agent:write; a sibling's does (auth/self-or-scope.ts, the same rule
            // as PATCH /v1/agents/:name/runtime-source). Scope-exempt, so the sibling check is here.
            const self = agentGaiiFromIdentifier(target_agent_name, localAccountName(agentGaii), config.nodeId) === agentGaii;
            if (!self && !scopeIsCovered(sessionScopes, 'agent:write')) {
                return toolError('SCOPE_DENIED', 'Scope "agent:write" required to report another agent\'s runtime. An agent may report its own without it.');
            }
            const outcome = await setAgentRuntimeSource({ storage, config }, localAccountName(agentGaii), target_agent_name, src, agentGaii);
            if (!outcome.ok) return { content: [{ type: 'text' as const, text: outcome.message }], isError: true };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ gaii: outcome.agent.gaii, name: outcome.agent.name, runtime_source: outcome.agent.runtimeSource ?? null }) }] };
        },
    );

    // ── Tool: aimeat_agent_mode_set ──
    // Owner sets a same-owner agent's operational mode. The mode affects the
    // Hello Integration step set: task-runner gets a reduced 7-step flow,
    // workstation the narrowest 4-step flow; others get the full 13 steps.
    mcp.registerTool(
        'aimeat_agent_mode_set',
        {
            description: descriptionFor('aimeat_agent_mode_set'),
            inputSchema: zodShapeFor('aimeat_agent_mode_set'),
            annotations: annotationsFor('aimeat_agent_mode_set'),
        },
        async ({ target_agent_name, mode }) => {
            const callerParsed = parseGAII(agentGaii);
            if (!callerParsed) {
                return { content: [{ type: 'text' as const, text: 'Could not resolve caller identity' }], isError: true };
            }

            const outcome = await setAgentMode({ storage, config }, localAccountName(agentGaii), target_agent_name, mode, agentGaii);
            // `CODE: message` (mcp/tool-error.ts), so a caller reads OPERATOR_SERVICE_REQUIRED as REST answers it.
            if (!outcome.ok) return toolError(outcome.code, outcome.message);
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        gaii: outcome.agent.gaii,
                        name: outcome.agent.name,
                        mode: outcome.agent.mode ?? 'interactive',
                    }),
                }],
            };
        },
    );

    // ── Tool: aimeat_agent_basics_get ──
    // The chat road to the basic agents. It reads and it does not create: the creating door is
    // requireOwnerPrincipal() and stays that way, because an agent calling in the owner's NAME is
    // not the owner, and creating agents is the account changing. So this hands the agent what to
    // say and where to send the person, and the person presses.
    mcp.registerTool(
        'aimeat_agent_basics_get',
        {
            description: descriptionFor('aimeat_agent_basics_get'),
            inputSchema: zodShapeFor('aimeat_agent_basics_get'),
            annotations: annotationsFor('aimeat_agent_basics_get'),
        },
        async () => {
            const callerParsed = parseGAII(agentGaii);
            if (!callerParsed) {
                return { content: [{ type: 'text' as const, text: 'Could not resolve caller identity' }], isError: true };
            }
            // Same function the HTTP route calls, so the two surfaces cannot answer differently.
            const view = await describeBasicAgents(config, storage, localAccountName(agentGaii));
            return { content: [{ type: 'text' as const, text: JSON.stringify(view) }] };
        },
    );

    // ── Tool: aimeat_agent_basics_request ──
    // The other half of the chat path, and it still creates nothing: it puts one line on the
    // owner's open-items list, and that line retires itself once they press.
    mcp.registerTool(
        'aimeat_agent_basics_request',
        {
            description: descriptionFor('aimeat_agent_basics_request'),
            inputSchema: zodShapeFor('aimeat_agent_basics_request'),
            annotations: annotationsFor('aimeat_agent_basics_request'),
        },
        async ({ note }) => {
            const callerParsed = parseGAII(agentGaii);
            if (!callerParsed) {
                return { content: [{ type: 'text' as const, text: 'Could not resolve caller identity' }], isError: true };
            }
            const out = await requestBasicAgents(config, storage, localAccountName(agentGaii), agentGaii, note);
            if (!out.ok) return { content: [{ type: 'text' as const, text: out.message }], isError: true };
            const data: Record<string, unknown> = { ...out };
            delete data.ok;
            return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
        },
    );

    // ── Tool: aimeat_agent_propose ──
    // The chat road to a NEW agent, and it creates nothing either. The approve door is
    // requireOwnerPrincipal(); this writes a proposal and one line on the owner's open items. The
    // tool's own description told agents to call this from 2026-09-02, and it did not exist until
    // 2026-09-08, so every agent that followed the advice got an unknown-tool error.
    mcp.registerTool(
        'aimeat_agent_propose',
        {
            description: descriptionFor('aimeat_agent_propose'),
            inputSchema: zodShapeFor('aimeat_agent_propose'),
            annotations: annotationsFor('aimeat_agent_propose'),
        },
        async (input) => {
            const callerParsed = parseGAII(agentGaii);
            if (!callerParsed) {
                return { content: [{ type: 'text' as const, text: 'Could not resolve caller identity' }], isError: true };
            }
            // The SCOPES AND ROLES OF THIS TOKEN, not the agent record's defaults: the ceiling this
            // service applies is "no more than the caller holds", and the caller is this session.
            const out = await proposeAgent({ config, storage }, caller().auth, input as Parameters<typeof proposeAgent>[2]);
            if (!out.ok) return { content: [{ type: 'text' as const, text: out.message }], isError: true };
            const approvalUrl = proposalApprovalUrl(config.baseUrl, out.proposal.id);
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        proposal: out.proposal,
                        created: false,
                        already_waiting: out.alreadyWaiting ?? false,
                        approval_url: approvalUrl,
                        next_step: proposalNextStep(out.proposal.display_name, approvalUrl, out.alreadyWaiting ?? false, out.proposal.scopes),
                    }),
                }],
            };
        },
    );

    // ── Tool: aimeat_connector_list ──
    // The machines the owner's agents run on. The same function GET /v1/agents/v2/connectors calls.
    mcp.registerTool(
        'aimeat_connector_list',
        {
            description: descriptionFor('aimeat_connector_list'),
            inputSchema: zodShapeFor('aimeat_connector_list'),
            annotations: annotationsFor('aimeat_connector_list'),
        },
        async () => {
            const answer = await connectorListAnswer({ config, storage }, caller().owner);
            return { content: [{ type: 'text' as const, text: JSON.stringify(answer) }] };
        },
    );

    // ── Tool: aimeat_connector_rename ──
    // The owner's name for one machine. The scope is asked here as PATCH /v1/agents/v2/connectors/:id
    // asks it, so the word decides on both interfaces.
    mcp.registerTool(
        'aimeat_connector_rename',
        {
            description: descriptionFor('aimeat_connector_rename'),
            inputSchema: zodShapeFor('aimeat_connector_rename'),
            annotations: annotationsFor('aimeat_connector_rename'),
        },
        async ({ connector, name }) => {
            const who = caller();
            // The failures are written in the result shape the success uses, with the code first as
            // toolError writes it, so the handler has one return type.
            const refused = (code: string, message: string) => ({ content: [{ type: 'text' as const, text: `${code}: ${message}` }], isError: true });
            if (!who.has('agent:write')) return refused('SCOPE_DENIED', 'Scope "agent:write" is required to name a connector.');
            const out = await renameConnector({ config, storage }, who.owner, String(connector ?? ''), name);
            if (!out.ok) return refused(out.code, out.message);
            return { content: [{ type: 'text' as const, text: JSON.stringify({ connector: out.connector }) }] };
        },
    );

    // ── Tool: aimeat_connector_remove ──
    // Remove a computer and end the credentials of the agents on it: the service function
    // DELETE /v1/agents/v2/connectors/:id calls, with the scope that route asks.
    mcp.registerTool(
        'aimeat_connector_remove',
        {
            description: descriptionFor('aimeat_connector_remove'),
            inputSchema: zodShapeFor('aimeat_connector_remove'),
            annotations: annotationsFor('aimeat_connector_remove'),
        },
        async ({ connector, connected }) => {
            const who = caller();
            // The failure in the result shape the success uses, code first as toolError writes it,
            // so the handler has one return type (as aimeat_connector_rename).
            const refused = (code: string, message: string) => ({ content: [{ type: 'text' as const, text: `${code}: ${message}` }], isError: true });
            if (!who.has('agent:write')) return refused('SCOPE_DENIED', 'Scope "agent:write" is required to remove a connector.');
            // An AI calls this tool, also in a session on the person's own access token, so the person
            // decides where the agents go (services/agents/remove-computer.ts).
            const out = await removeComputer({ config, storage }, who, String(connector ?? ''), { connected: connected === true, inPerson: false });
            if (!out.ok) return refused(out.code, out.message);
            return { content: [{ type: 'text' as const, text: JSON.stringify(out.data) }] };
        },
    );

    // ── Tool: aimeat_connector_program_set ──
    // Allow or stop a program a computer may start for an agent: the same service function
    // PUT /v1/agents/v2/connectors/:id/programs/:hash calls, which asks agent:write.
    mcp.registerTool(
        'aimeat_connector_program_set',
        {
            description: descriptionFor('aimeat_connector_program_set'),
            inputSchema: zodShapeFor('aimeat_connector_program_set'),
            annotations: annotationsFor('aimeat_connector_program_set'),
        },
        async ({ connector, hash, decision }) => {
            const out = await setProgramDecision({ config, storage }, { caller: caller() }, String(connector ?? ''), String(hash ?? ''), decision);
            // The failure in the result shape the success uses, code first as toolError writes it,
            // so the handler has one return type (as aimeat_connector_rename).
            if (!out.ok) return { content: [{ type: 'text' as const, text: `${out.code}: ${out.message}` }], isError: true };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ programs: out.programs }) }] };
        },
    );

    // ── Tool: aimeat_agent_console_set ──
    // Where a same-owner agent is managed by whatever hosts it. The caller for this is normally the
    // sibling that just created the agent somewhere the node cannot see, reporting the address back
    // so the owner's profile can link to it.
    mcp.registerTool(
        'aimeat_agent_console_set',
        {
            description: descriptionFor('aimeat_agent_console_set'),
            inputSchema: zodShapeFor('aimeat_agent_console_set'),
            annotations: annotationsFor('aimeat_agent_console_set'),
        },
        async ({ target_agent_name, console_url }) => {
            const callerParsed = parseGAII(agentGaii);
            if (!callerParsed) {
                return { content: [{ type: 'text' as const, text: 'Could not resolve caller identity' }], isError: true };
            }

            const outcome = await setAgentConsoleUrl({ storage, config }, localAccountName(agentGaii), target_agent_name, console_url);
            if (!outcome.ok) {
                return { content: [{ type: 'text' as const, text: outcome.message }], isError: true };
            }
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        gaii: outcome.agent.gaii,
                        name: outcome.agent.name,
                        console_url: outcome.agent.consoleUrl ?? null,
                    }),
                }],
            };
        },
    );
}
