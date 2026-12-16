/**
 * @file src/services/agent/message-history.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading an agent's message history: who may read it and the paged read. GET
 *   /v1/agents/:name/messages and aimeat_message_history both call it, so the gate and the read are
 *   written once (structure programme 2026-11, unit 2b). Each surface reads its own paging input: the
 *   route clamps per_page to 1..100 and the tool passes it as given, a difference the programme lists
 *   for the developer to decide.
 *
 *   WHO. The agent itself, or its owner in person (mayActOnAgent, utils/gaii.ts; QA audit 2026-10-14,
 *   K1). An MCP session is the agent itself, so the tool always passes the gate.
 *
 *   CONTENT RISK. Each message carries its content risk marks for an AI reader, and a held one's
 *   content is left out (services/content/risk-read.ts); the page answers the warning line as
 *   `contentRiskWarning`. Both surfaces read it here, so neither can leave the step out.
 *
 *   A STOPPED AGENT'S OWN READ leaves out the inbound messages still pending, the ones its inbox holds
 *   back too, and says `agentStopped` (start point 9, services/agent/own-work-reads.ts).
 * @structure messageHistoryFor(deps, auth, reader, agentGaii, query) → { messages, total, contentRiskWarning, agentStopped } | refusal
 * @usage
 *   const read = await messageHistoryFor({ storage, config }, req.auth, callerOf(req, …), agentGaii, { page, perPage });
 *   if (!read.ok) refuse();
 * @version-history
 *   2026-12-16 — A stopped agent's own read leaves out the pending inbound messages and says
 *     agentStopped; it handed the agent the messages its inbox held back (security review portion 19,
 *     coherence C5).
 *   v1.1.0 — 2026-12-15 — The content risk step of GET /v1/agents/:name/messages moved here, so
 *     aimeat_message_history carries the same marks (portion 15 coherence remark 20).
 *   v1.0.0 — 2026-11-13 — Moved from routes/agent-messages.ts and mcp/agent-messages.ts, which each held
 *     the read (structure programme 2026-11, unit 2b).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentMessageRecord } from '../../storage/interface.js';
import { mayActOnAgent } from '../../utils/gaii.js';
import { riskForRead, agentMessageRiskItems, withRisk, type RiskReader } from '../content/risk-read.js';
import type { ContentRisk } from '../content/risk-types.js';
import { ownReadHeld } from './own-work-reads.js';

type Deps = { storage: Storage; config: AimeatConfig };
type Query = Parameters<Storage['listMessages']>[1];

/** One page of the agent's messages, when the caller may read them, each with its marks for an AI reader. */
export async function messageHistoryFor(
    deps: Deps, auth: Parameters<typeof mayActOnAgent>[0], reader: RiskReader, agentGaii: string, query: Query,
): Promise<{ ok: true; messages: Array<AgentMessageRecord & { content_risk?: ContentRisk }>; total: number; contentRiskWarning: string | null; agentStopped: boolean }
    | { ok: false; code: 'NOT_YOURS' }> {
    if (!mayActOnAgent(auth, agentGaii, deps.config.nodeId)) return { ok: false, code: 'NOT_YOURS' };
    // The agent's own read while it is stopped leaves out the messages that wait for it (start point 9,
    // services/agent/own-work-reads.ts), as its inbox does. The owner's read is unchanged.
    const held = await ownReadHeld(deps.storage, reader.principal, agentGaii);
    const page = await deps.storage.listMessages(agentGaii, held ? { ...query, withoutPendingInbound: true } : query);
    const rr = await riskForRead(deps, reader, agentMessageRiskItems(page.messages));
    return {
        ...page,
        ok: true,
        messages: page.messages.map((m, i) => withRisk(m as unknown as Record<string, unknown>, rr.items[i] ?? null, ['content']) as unknown as AgentMessageRecord),
        contentRiskWarning: rr.warning,
        agentStopped: held,
    };
}
