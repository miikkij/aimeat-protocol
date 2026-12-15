/**
 * @file src/services/agent/own-work-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's own reads of new work while it is stopped: start point 9 of
 *   services/agent/stop-rules.ts, written once for the REST routes and the MCP tools.
 *
 *   A STOPPED AGENT STARTS NO NEW WORK (the ruling of 2026-10-11): tasks and messages its owner gives
 *   it wait, and are handled after it is started. Its key and permissions are kept, so its MCP session
 *   still works; a read that handed it the waiting work would let it act on what its owner stopped it
 *   to keep it from. So the agent's OWN read answers no waiting message and no queued task, and says
 *   `agentStopped`; work in flight (an active task) is still listed. The owner's read, and a sibling
 *   agent's read, of the same lists are unchanged: the callers ask these only for the agent itself.
 *
 *   aimeat_message_inbox and aimeat_task_list gave a stopped agent its waiting work until 2026-12-15,
 *   while GET /v1/agents/:name/messages/inbox and GET /v1/agents/:name/tasks held it (portion 15
 *   coherence C3).
 *   The pending messages carry their content risk marks here too, so GET .../messages/inbox and
 *   aimeat_message_inbox give an AI reader the same marks (the REST read had none).
 * @structure ownPendingMessages(deps, reader, agentGaii) · ownTaskPageWhileStopped(storage, agentGaii, query)
 * @usage
 *   const { messages, agentStopped, contentRiskWarning } = await ownPendingMessages({ storage, config }, caller, agentGaii);
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (portion 15 coherence C3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentMessageRecord, AgentTaskRecord } from '../../storage/interface.js';
import { riskForRead, agentMessageRiskItems, withRisk, type RiskReader } from '../content/risk-read.js';
import type { ContentRisk } from '../content/risk-types.js';
import { agentIsStopped } from './stop.js';

/**
 * The agent's own pending messages: none while it is stopped, and `agentStopped` says why. Each
 * message carries its content risk marks for an AI reader, and a held one's content is left out
 * (services/content/risk-read.ts); `contentRiskWarning` is the answer's warning line.
 */
export async function ownPendingMessages(
    deps: { storage: Storage; config: AimeatConfig }, reader: RiskReader, agentGaii: string,
): Promise<{ messages: Array<AgentMessageRecord & { content_risk?: ContentRisk }>; agentStopped: boolean; contentRiskWarning: string | null }> {
    if (await agentIsStopped(deps.storage, agentGaii)) return { messages: [], agentStopped: true, contentRiskWarning: null };
    const messages = await deps.storage.listPendingMessages(agentGaii);
    const rr = await riskForRead(deps, reader, agentMessageRiskItems(messages));
    return {
        messages: messages.map((m, i) => withRisk(m as unknown as Record<string, unknown>, rr.items[i] ?? null, ['content']) as unknown as AgentMessageRecord),
        agentStopped: false,
        contentRiskWarning: rr.warning,
    };
}

/**
 * One page of a STOPPED agent's own task list: no queued task. A `queued` filter answers empty; another
 * status filter answers that status; no filter answers every task but the queued ones, paged here.
 */
export async function ownTaskPageWhileStopped(
    storage: Pick<Storage, 'listAgentTasks'>, agentGaii: string,
    query: { status?: string; page: number; perPage: number },
): Promise<{ tasks: AgentTaskRecord[]; total: number }> {
    if (query.status === 'queued') return { tasks: [], total: 0 };
    if (query.status) return storage.listAgentTasks(agentGaii, query);
    const kept: AgentTaskRecord[] = [];
    for (let p = 1; ; p++) {
        const r = await storage.listAgentTasks(agentGaii, { page: p, perPage: 200 });
        kept.push(...r.tasks.filter(t => t.status !== 'queued'));
        if (r.tasks.length === 0 || p * 200 >= r.total) break;
    }
    const start = (query.page - 1) * query.perPage;
    return { tasks: kept.slice(start, start + query.perPage), total: kept.length };
}
