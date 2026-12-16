/**
 * @file agent-messages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for agent message inbox and sending responses
 * @structure
 *   - registerAgentMessageTools() -- registers aimeat_message_inbox and aimeat_message_send
 * @usage
 *   import { registerAgentMessageTools } from './agent-messages.js';
 * @version-history
 *   2026-12-16 — aimeat_message_inbox and aimeat_message_send refuse the node's shared anonymous agent
 *     with AUTH_REQUIRED, as the REST message routes do: every visitor holds its token, so one visitor
 *     wrote what every other visitor read (security review portion 20, F-f52e89ead2).
 *   2026-12-16 — aimeat_message_history gives a stopped agent's own read no pending inbound message and
 *     says agent_stopped, as GET /v1/agents/:name/messages does (services/agent/message-history.ts;
 *     security review portion 19, coherence C5).
 *   2026-12-15 — aimeat_message_inbox gives a stopped agent no waiting message and says agent_stopped, as
 *     GET /v1/agents/:name/messages/inbox does (services/agent/own-work-reads.ts, portion 15 coherence C3);
 *     its content risk marks come from the same service, which the REST read now applies too.
 *     aimeat_message_history carries each message's content_risk from services/agent/message-history.ts,
 *     as GET /v1/agents/:name/messages does (remark 20).
 *   2026-11-21 — aimeat_message_inbox carries each message's content_risk and leaves a held one's content out.
 *   2026-11-13 — aimeat_message_history reads through services/agent/message-history.ts, the gate and
 *     read GET /v1/agents/:name/messages calls (structure programme 2026-11, unit 2b).
 *   2026-11-13 — aimeat_message_history filters by direction, as GET /v1/agents/:name/messages does
 *     (structure programme 2026-11, unit 3b).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-15 — aimeat_message_send passes metadata.prompt (the choice prompt) to the send service, as POST /v1/agents/:name/messages does (feature-list audit #126).
 *   2026-10-08 — aimeat_message_send hands the session's scopes to the send service (aiprov D5).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.6.0 -- 2026-08-11 -- aimeat_message_send calls services/agent-message-send.ts, the same
 *     function POST /v1/agents/:name/messages calls, instead of building the record itself. Four
 *     things this copy did differently are gone with it: the create-time `processedAt` the REST twin
 *     never set, the unscoped live-update emit that woke every owner on the node, the resource
 *     notification for `aimeat://messages/{thread}` (no resource template serves that URI; the twin
 *     uses `aimeat://agents/{name}/messages`), and a metadata mapping that had never grown the
 *     option-prompt fields. The tool still owns what the protocol makes it own: its parameters and
 *     its text answer.
 *   Limits raised -- 2026-07-30 -- content to 200 000, tool descriptions to 10 000.
 *   v1.0.0 -- 2026-05-22 -- Initial creation for Agent Dashboard Phase 3
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.0 -- 2026-05-30 -- Add aimeat_message_history (full thread context, oldest-first) so agents can
 *     read prior messages and correlate option-prompt answers (metadata.promptAnswer) to their questions.
 *   v1.4.0 -- 2026-06-06 -- Task-based threads: threadId now defaults to linked_task_id when no
 *     thread_id is given, so a task's whole conversation stays in one thread instead of a new random
 *     thread per message. Updated param descriptions to steer agents toward passing linked_task_id.
 *   v1.5.0 -- 2026-08-01 -- TARGET-058 Phase 8b. aimeat_message_send accepts an `ai_provenance`
 *     declaration and stamps the content through provenanceForWrite(). This is the agent→human
 *     channel: every message on it is text a named person reads, which is what decides whether a
 *     label is owed — not whether the world can read it.
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho, readProvenanceMany } from '../services/ai/provenance-result.js';
import { sendAgentMessage } from '../services/agent/message-send.js';
import { messageHistoryFor } from '../services/agent/message-history.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';
import { localAccountName } from '../utils/gaii.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { withRisk } from '../services/content/risk-read.js';
import { ownPendingMessages } from '../services/agent/own-work-reads.js';
import { isAnonymousPrincipal, ANONYMOUS_PRINCIPAL_REFUSAL } from '../auth/anonymous-principal.js';
import { toolError } from './tool-error.js';

export function registerAgentMessageTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    /** The session's scopes: a declaration needs provenance:write there as well as on the grant. */
    scopes?: readonly string[],
    /** The session's caller (services/caller-context.ts); built from the session's facts when not given. */
    caller?: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();
    const sessionCaller = (): CallerContext => caller
        ? caller()
        : agentSessionCaller(agentGaii, localAccountName(agentGaii), scopes ?? [], config.nodeId, storage);

    // ── Tool 1: aimeat_message_inbox ──
    mcp.registerTool(
        'aimeat_message_inbox',
        {
            description: descriptionFor('aimeat_message_inbox'),
            inputSchema: zodShapeFor('aimeat_message_inbox'),
            annotations: annotationsFor('aimeat_message_inbox'),
        },
        async () => {
            // The node's shared anonymous agent has no inbox of its own: every visitor holds its token,
            // as GET /v1/agents/:name/messages/inbox refuses it (mayActOnAgent; portion 20, F-f52e89ead2).
            if (isAnonymousPrincipal({ sub: agentGaii })) return { ...toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL) };
            // A stopped agent's own read gives no waiting message and says why, as GET
            // /v1/agents/:name/messages/inbox does (services/agent/own-work-reads.ts, coherence C3).
            // The content risk marks travel with each message from the same service, and a held one's
            // content is left out (services/content/risk-read.ts).
            const { messages, agentStopped, contentRiskWarning } = await ownPendingMessages({ storage, config }, sessionCaller(), agentGaii);
            if (agentStopped) {
                return { content: [{ type: 'text' as const, text: JSON.stringify({ pending_messages: [], count: 0, agent_stopped: true }) }] };
            }
            const provFor = await readProvenanceMany(storage, config, messages.map(m => m.aiProvenanceId));
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...(contentRiskWarning ? { content_risk_warning: contentRiskWarning } : {}),
                        pending_messages: messages.map(m => withRisk({
                            id: m.id,
                            thread_id: m.threadId,
                            from: m.senderGaii,
                            content: m.content,
                            created_at: m.createdAt,
                            ...provFor(m.aiProvenanceId),
                        } as Record<string, unknown>, m.content_risk ?? null, ['content'])),
                        count: messages.length,
                    }),
                }],
            };
        },
    );

    // ── Tool 2: aimeat_message_send ──
    mcp.registerTool(
        'aimeat_message_send',
        {
            description: descriptionFor('aimeat_message_send'),
            inputSchema: zodShapeFor('aimeat_message_send'),
            annotations: annotationsFor('aimeat_message_send'),
        },
        async ({ content, thread_id, linked_task_id, metadata, ai_provenance, ai_provenance_id }) => {
            // The record, the provenance stamp and the live-update emit are the REST route's, called
            // rather than copied (services/agent/message-send.ts). Direction is fixed: this tool is
            // the agent writing to its owner. The tool's job is the two ends — declaring these
            // parameters, and rendering the answer as text.
            // The shared anonymous agent writes no message every other visitor would read (as REST).
            if (isAnonymousPrincipal({ sub: agentGaii })) return { ...toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL) };
            const result = await sendAgentMessage(
                { storage, config, emitResourceUpdated },
                {
                    agentGaii,
                    senderGaii: agentGaii,
                    body: {
                        content,
                        direction: 'outbound',
                        thread_id,
                        linked_task_id,
                        metadata: metadata ? {
                            tokens_used: metadata.tokens_used,
                            processing_ms: metadata.processing_ms,
                            proposed_task: metadata.proposed_task,
                            // The choice prompt the description promises, passed as REST passes it
                            // (feature-list audit #126).
                            prompt: metadata.prompt,
                        } : undefined,
                    },
                    pipeline: 'mcp.message_send',
                    declaredProvenanceId: ai_provenance_id,
                    declaredProvenance: toDeclaredProvenance(ai_provenance),
                    scopes,
                },
            );
            if (!result.ok) {
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({ error: result.code, message: result.message }),
                    }],
                    isError: true,
                };
            }
            const record = result.message;

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        message_id: record.id,
                        thread_id: record.threadId,
                        status: record.status,
                        created_at: record.createdAt,
                        ...(await writeProvenanceEcho(storage, config, record.aiProvenanceId)),
                    }),
                }],
            };
        },
    );

    // ── Tool 3: aimeat_message_history ──
    mcp.registerTool(
        'aimeat_message_history',
        {
            description: descriptionFor('aimeat_message_history'),
            inputSchema: zodShapeFor('aimeat_message_history'),
            annotations: annotationsFor('aimeat_message_history'),
        },
        async ({ thread_id, page, per_page, direction }) => {
            // The gate and the read are services/agent/message-history.ts, which GET
            // /v1/agents/:name/messages calls too. The session is the agent itself, so the gate passes.
            // The content risk step is the service's too, as on GET /v1/agents/:name/messages (remark 20).
            const session = sessionCaller();
            const result = await messageHistoryFor({ storage, config }, session.auth, session, agentGaii, {
                threadId: thread_id,
                // The same read filter GET /v1/agents/:name/messages passes (unit 3b).
                ...(direction ? { direction } : {}),
                page: page ?? 1,
                perPage: per_page ?? 20,
            });
            if (!result.ok) return { content: [{ type: 'text' as const, text: 'Access denied' }], isError: true };
            // Return oldest-first so the agent reads the conversation in order.
            const ordered = [...result.messages].sort(
                (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
            );
            // TARGET-058: a thread an agent re-reads carries how each turn was made, so an agent
            // summarising the conversation for a person can say which turns a model wrote.
            const provFor = await readProvenanceMany(storage, config, ordered.map(m => m.aiProvenanceId));
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...(result.contentRiskWarning ? { content_risk_warning: result.contentRiskWarning } : {}),
                        messages: ordered.map(m => withRisk({
                            id: m.id,
                            thread_id: m.threadId,
                            direction: m.direction,
                            from: m.senderGaii,
                            content: m.content,
                            metadata: m.metadata,
                            created_at: m.createdAt,
                            ...provFor(m.aiProvenanceId),
                        } as Record<string, unknown>, m.content_risk ?? null, ['content'])),
                        total: result.total,
                        // A stopped agent's own history leaves out what waits for it, as its inbox does.
                        ...(result.agentStopped ? { agent_stopped: true } : {}),
                    }),
                }],
            };
        },
    );
}
