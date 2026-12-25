/**
 * @file agent-capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for agent capability reporting and activity history viewing.
 *   Tool 1 lets an agent self-report its technical/domain capabilities.
 *   Tool 2 lets an agent view its own activity stats and history.
 *   Tool 3 (aimeat_agent_identities) lists, reports and has the node check the agent's identities in other systems.
 * @structure
 *   - registerAgentCapabilityTools() -- registers capability + activity tools on an McpServer instance
 * @usage
 *   import { registerAgentCapabilityTools } from './agent-capabilities.js';
 *   registerAgentCapabilityTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, caller);
 * @version-history
 *   2026-12-25 — aimeat_agent_identities takes "remove" and aimeat_hello_test "request", for the agent's
 *     own entry or another agent of the owner's (security review, items E1.1 and E1.3).
 *   2026-12-16 — aimeat_agent_identities verify answers `message`, "Checked at <host>: …" when the check
 *     passed (decision-an-agent-identity-check-shows-the-host-it-was-checked-at, security review portion 20).
 *   2026-12-13 — aimeat_hello_test: the capability test of the introduction (services/onboarding/capability-test.ts).
 *   2026-12-13 — aimeat_agent_identities: the agent's own identities in other systems (list, report,
 *     verify), through services/agent/identities.ts, which the REST routes call too.
 *   2026-11-26 — aimeat_agent_activity answers recorded_by_node: the node's own record of the agent's
 *     calls over 24 hours, beside what the agent reported.
 *   2026-11-13 — aimeat_agent_activity reads through services/agent/activity-read.ts, the gate and reads
 *     GET /v1/agents/:name/activity calls; the group takes the session's caller for it (structure
 *     programme 2026-11, unit 2b).
 *   2026-10-24 — aimeat_agent_capabilities_report refuses the shared anonymous principal with
 *     AUTH_REQUIRED, as PUT /v1/agents/:name/capabilities does (secaudit2026oct22).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.0.0 -- 2026-05-20 -- Initial creation for Agent Dashboard Phase 2
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.0 -- 2026-08-11 -- The write is services/agent-profile-write.ts, shared with PUT
 *     /v1/agents/:name/capabilities. Reported languages are stored in the agent's `languages`
 *     field, as HTTP has stored them since May; this tool was still pushing them into
 *     domainCapabilities as "Language: fi", so an MCP-onboarded agent had a polluted domain list
 *     and read as speaking no language anywhere the UI shows one.
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { setAgentCapabilities } from '../services/agent/profile-write.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { isAnonymousPrincipal, ANONYMOUS_PRINCIPAL_REFUSAL } from '../auth/anonymous-principal.js';
import { toolError } from './tool-error.js';
import type { CallerContext } from '../services/caller-context.js';
import { agentActivityFor } from '../services/agent/activity-read.js';
import { listIdentities, removeIdentityFor, reportIdentities, verifyIdentity } from '../services/agent/identities.js';
import { askForCapabilityTest } from '../services/onboarding/capability-test-ask.js';
import {
    startCapabilityTest, memoryProbe, checkCode, restrictedCall, finishCapabilityTest, wakeTaskGiver,
} from '../services/onboarding/capability-test.js';

export function registerAgentCapabilityTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    /** The session's caller (services/caller-context.ts): the agent itself, for the activity read's gate. */
    caller: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();

    // ── Tool 1: aimeat_agent_capabilities_report ──
    mcp.registerTool(
        'aimeat_agent_capabilities_report',
        {
            description: descriptionFor('aimeat_agent_capabilities_report'),
            inputSchema: zodShapeFor('aimeat_agent_capabilities_report'),
            annotations: annotationsFor('aimeat_agent_capabilities_report'),
        },
        async ({ technical, domain, languages }) => {
            // The shared anonymous agent reports no capabilities, as PUT /v1/agents/:name/capabilities
            // refuses it: they are its public card, and every holder of the minted token is that agent.
            if (isAnonymousPrincipal({ sub: agentGaii })) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            // The caller reached this tool over an authenticated agent session. An mcp-type capability
            // is marked verified only when it also names a server the node knows for the owner
            // (setAgentCapabilities, feature-list audit 74).
            const outcome = await setAgentCapabilities({ storage, config }, agentGaii,
                { technical, domain, languages }, { liveMcpSession: true });

            if (!outcome.ok) {
                return { content: [{ type: 'text' as const, text: outcome.message }], isError: true };
            }
            const updated = outcome.agent;

            emitResourceUpdated(agentGaii, `aimeat://agents/${agentGaii}/capabilities`);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        technical_capabilities: updated.technicalCapabilities ?? [],
                        domain_capabilities: updated.domainCapabilities ?? [],
                        languages: updated.languages ?? [],
                    }),
                }],
            };
        },
    );

    // ── Tool 3: aimeat_agent_identities ──
    // The agent's own identities in other systems. The work is services/agent/identities.ts, which
    // GET/PUT /v1/agents/:name/identities and POST .../verify call; the session is the agent itself,
    // so what it reports is stored as claimed. "remove" takes one of its own entries away, or one of
    // another agent of the owner's with agent:write, which the service checks (removeIdentityFor).
    mcp.registerTool(
        'aimeat_agent_identities',
        {
            description: descriptionFor('aimeat_agent_identities'),
            inputSchema: zodShapeFor('aimeat_agent_identities'),
            annotations: annotationsFor('aimeat_agent_identities'),
        },
        async ({ action, identities, system, id, target_agent_name }) => {
            const deps = { storage };
            // One result shape for both branches: the answer as compact JSON, or `CODE: message`.
            const answer = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError: false });
            const refuse = (code: string, message: string) => ({ ...toolError(code === 'AGENT_NOT_FOUND' ? 'NOT_FOUND' : code, message) });
            if (action === 'list') {
                const out = await listIdentities(deps, agentGaii);
                return out.ok ? answer({ identities: out.identities }) : refuse(out.code, out.message);
            }
            // A write: the shared anonymous agent holds no identities, as PUT .../identities refuses it.
            if (isAnonymousPrincipal({ sub: agentGaii })) return refuse('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            if (action === 'report') {
                if (!Array.isArray(identities)) return refuse('INVALID_INPUT', 'action "report" takes identities: [{ system, id, issuer?, url? }].');
                const out = await reportIdentities(deps, agentGaii, identities, 'agent');
                return out.ok ? answer({ identities: out.identities }) : refuse(out.code, out.message);
            }
            if (typeof system !== 'string' || !system || typeof id !== 'string' || !id) {
                return refuse('INVALID_INPUT', `action "${action}" takes system and id of one identity.`);
            }
            if (action === 'remove') {
                const removed = await removeIdentityFor({ storage, config }, caller(), target_agent_name || agentGaii,
                    { system: system.trim().toLowerCase(), id: id.trim() });
                return removed.ok ? answer({ identities: removed.identities }) : refuse(removed.code, removed.message);
            }
            const out = await verifyIdentity(deps, agentGaii, system.trim().toLowerCase(), id.trim());
            // `message` names the host the check read, as POST .../identities/verify does.
            return out.ok ? answer({ verified: out.verified, message: out.message, identity: out.identity }) : refuse(out.code, out.message);
        },
    );

    // ── aimeat_hello_test: the capability test of the introduction ──
    // The same service as POST /v1/agents/:name/hello-test; the session is the agent itself.
    mcp.registerTool(
        'aimeat_hello_test',
        {
            description: descriptionFor('aimeat_hello_test'),
            inputSchema: zodShapeFor('aimeat_hello_test'),
            annotations: annotationsFor('aimeat_hello_test'),
        },
        async ({ action, code, answers, target_agent_name }) => {
            if (isAnonymousPrincipal({ sub: agentGaii })) return { ...toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL) };
            if (action === 'request') {
                if (!target_agent_name) return { ...toolError('INVALID_INPUT', 'action "request" takes target_agent_name, the agent that takes the test. Take your own with action "start".') };
                const asked = await askForCapabilityTest({ storage, config }, caller(), target_agent_name);
                if (!asked.ok) return { ...toolError(asked.code, asked.message) };
                return { content: [{ type: 'text' as const, text: JSON.stringify({ task_id: asked.taskId, agent: asked.agentName }) }], isError: false };
            }
            const deps = { storage };
            const out = action === 'start' ? await startCapabilityTest(deps, agentGaii, wakeTaskGiver({ storage, config }, agentGaii))
                : action === 'memory' ? await memoryProbe(deps, agentGaii)
                    : action === 'check' ? await checkCode(deps, agentGaii, { code })
                        : action === 'restricted' ? await restrictedCall(deps, agentGaii)
                            : await finishCapabilityTest(deps, agentGaii, (answers ?? {}) as Parameters<typeof finishCapabilityTest>[2]);
            if (!out.ok) return { ...toolError(out.code === 'AGENT_NOT_FOUND' ? 'NOT_FOUND' : out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify(out) }], isError: false };
        },
    );

    // ── Tool 2: aimeat_agent_activity ──
    mcp.registerTool(
        'aimeat_agent_activity',
        {
            description: descriptionFor('aimeat_agent_activity'),
            inputSchema: zodShapeFor('aimeat_agent_activity'),
            annotations: annotationsFor('aimeat_agent_activity'),
        },
        async ({ days, granularity }) => {
            // The gate, the agent and its history are services/agent/activity-read.ts, which
            // GET /v1/agents/:name/activity calls too. The session is the agent itself, so the gate
            // passes; `days` goes through as given, as it always did here.
            const read = await agentActivityFor({ storage, config }, caller().auth, agentGaii, {
                days: days ?? 30,
                granularity: granularity ?? 'daily',
            });
            if (!read.ok) {
                return { content: [{ type: 'text' as const, text: 'Agent not found' }], isError: true };
            }
            const { agent, history, recorded } = read;

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        stats: agent.activityStats ?? null,
                        history,
                        recorded_by_node: recorded,
                    }),
                }],
            };
        },
    );
}
