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
 * @structure messageHistoryFor(deps, auth, reader, agentGaii, query) → { messages, total, contentRiskWarning } | refusal
 * @usage
 *   const read = await messageHistoryFor({ storage, config }, req.auth, callerOf(req, …), agentGaii, { page, perPage });
 *   if (!read.ok) refuse();
 * @version-history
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

type Deps = { storage: Storage; config: AimeatConfig };
type Query = Parameters<Storage['listMessages']>[1];

/** One page of the agent's messages, when the caller may read them, each with its marks for an AI reader. */
export async function messageHistoryFor(
    deps: Deps, auth: Parameters<typeof mayActOnAgent>[0], reader: RiskReader, agentGaii: string, query: Query,
): Promise<{ ok: true; messages: Array<AgentMessageRecord & { content_risk?: ContentRisk }>; total: number; contentRiskWarning: string | null }
    | { ok: false; code: 'NOT_YOURS' }> {
    if (!mayActOnAgent(auth, agentGaii, deps.config.nodeId)) return { ok: false, code: 'NOT_YOURS' };
    const page = await deps.storage.listMessages(agentGaii, query);
    const rr = await riskForRead(deps, reader, agentMessageRiskItems(page.messages));
    return {
        ...page,
        ok: true,
        messages: page.messages.map((m, i) => withRisk(m as unknown as Record<string, unknown>, rr.items[i] ?? null, ['content']) as unknown as AgentMessageRecord),
        contentRiskWarning: rr.warning,
    };
}
