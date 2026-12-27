/**
 * @file src/services/agent/own-work-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's own reads of new work while it is stopped: start point 9 of
 *   services/agent-record/stop-rules.ts, written once for the REST routes and the MCP tools.
 *
 *   A STOPPED AGENT STARTS NO NEW WORK (the ruling of 2026-10-11): tasks and messages its owner gives
 *   it wait, and are handled after it is started. Its key and permissions are kept, so its MCP session
 *   still works; a read that handed it the waiting work would let it act on what its owner stopped it
 *   to keep it from. So the agent's OWN read answers no waiting message and no queued task, and says
 *   `agentStopped`; work in flight (an active task) is still listed. The owner's read of the same
 *   lists is unchanged, and so is the read of another agent that may read the task list (a sibling
 *   holding task:read and agent:write); no other agent reads the messages (mayActOnAgent). The callers
 *   ask these only for the agent itself.
 *
 *   EVERY READ OF THE WAITING WORK (2026-12-16, security review portion 19, coherence C5). The inbox
 *   and the task list held the waiting work back; the message history, the Messages overview and its
 *   thread list, a queued task read by its id (with its events), and the Agent v2 turns did not. Each
 *   of those reads now asks this file:
 *     - ownReadHeld: the agent's own read of its classic messages; the history, the overview and the
 *       thread list then leave out the pending inbound messages, in the query.
 *     - ownWaitingTaskHeld: a queued task read by its id by its own stopped agent is refused with
 *       AGENT_STOPPED (ownWaitsRefusal), on GET /v1/agents/{name}/tasks/{id}, its events and
 *       aimeat_task_get.
 *     - ownTurnsWhileStopped / ownTurnHeld: the agent's own Agent v2 turn list ends at the moment it
 *       was stopped, and a turn sent to it after that is refused by its id (AGENT_STOPPED, on GET
 *       /v1/agents/v2/messages/{id}; the list is also aimeat_v2_message_list). A v2 turn has no read
 *       state, so the cut is by time: a reader that catches up with `since` then misses nothing after
 *       it is started.
 *     - the agent's own DM inbox (aimeat_dm_inbox, GET /v1/messages/agent-inbox) ends at the moment it
 *       was stopped, by the same cut (services/agent/internal/stopped-since.ts), so the messages people sent it
 *       while it was stopped wait until it is started (services/agent/dm-reads.ts readAgentDmInbox;
 *       decision of 2026-12-16).
 *
 *   aimeat_message_inbox and aimeat_task_list gave a stopped agent its waiting work until 2026-12-15,
 *   while GET /v1/agents/:name/messages/inbox and GET /v1/agents/:name/tasks held it (portion 15
 *   coherence C3).
 *   The pending messages carry their content risk marks here too, so GET .../messages/inbox and
 *   aimeat_message_inbox give an AI reader the same marks (the REST read had none).
 * @structure ownPendingMessages(deps, reader, agentGaii) · ownTaskPageWhileStopped(storage, agentGaii, query) ·
 *   ownReadHeld(storage, reader, agentGaii) · ownWaitingTaskHeld(storage, reader, task) · ownWaitsRefusal(what) ·
 *   ownTurnsWhileStopped(storage, self, turns) · ownTurnHeld(storage, self, turn)
 * @usage
 *   const { messages, agentStopped, contentRiskWarning } = await ownPendingMessages({ storage, config }, caller, agentGaii);
 *   if (await ownWaitingTaskHeld(storage, caller.principal, task)) refuse(ownWaitsRefusal('task'));
 * @version-history
 *   2026-12-16 — stoppedSince moved to services/agent/internal/stopped-since.ts, so the agent's own DM inbox ends at
 *     its stop by the same cut without an import cycle (Lifecycle Central decision
 *     decision-a-stopped-agent-s-dm-inbox-holds-the-messages-that-arrived-w, security review portion 20).
 *   2026-12-16 — ownReadHeld, ownWaitingTaskHeld, ownTurnsWhileStopped and ownTurnHeld: the message
 *     history, the Messages overview and thread list, a queued task read by its id and the Agent v2
 *     turns hold the waiting work too (coherence C5). ownTaskPageWhileStopped reads one page, the queued
 *     tasks left out in the query (F-b7956142c5; it read every task the agent ever had on each call).
 *     The header no longer says a sibling agent reads the messages, which mayActOnAgent never admits
 *     (remark 2).
 *   v1.0.0 — 2026-12-15 — Initial (portion 15 coherence C3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentMessageRecord, AgentTaskRecord, AgentV2MessageRecord } from '../../storage/interface.js';
import { riskForRead, agentMessageRiskItems, withRisk, type RiskReader } from '../content/risk-read.js';
import type { ContentRisk } from '../content-risk/risk-types.js';
import { agentIsStopped } from './stop.js';
import { stoppedSince } from './internal/stopped-since.js';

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
 * status filter answers that status; no filter answers every task but the queued ones. Storage leaves
 * the queued ones out and pages, so one call is one page read, however many tasks the agent ever had.
 */
export async function ownTaskPageWhileStopped(
    storage: Pick<Storage, 'listAgentTasks'>, agentGaii: string,
    query: { status?: string; page: number; perPage: number },
): Promise<{ tasks: AgentTaskRecord[]; total: number }> {
    if (query.status === 'queued') return { tasks: [], total: 0 };
    if (query.status) return storage.listAgentTasks(agentGaii, query);
    return storage.listAgentTasks(agentGaii, { excludeStatus: 'queued', page: query.page, perPage: query.perPage });
}

/**
 * Is this the agent's OWN read of its work while it is stopped? `reader` is the caller's resolved
 * identity; the owner in person and any other caller are never held.
 */
export async function ownReadHeld(storage: Pick<Storage, 'getAgent'>, reader: string, agentGaii: string): Promise<boolean> {
    return reader === agentGaii && await agentIsStopped(storage as Storage, agentGaii);
}

/** A queued task read by its id by its own agent, while that agent is stopped. */
export async function ownWaitingTaskHeld(
    storage: Pick<Storage, 'getAgent'>, reader: string, task: Pick<AgentTaskRecord, 'status' | 'agentGaii'>,
): Promise<boolean> {
    return task.status === 'queued' && await ownReadHeld(storage, reader, task.agentGaii);
}

/** The answer to ownWaitingTaskHeld and ownTurnHeld, the same on REST and MCP. */
export function ownWaitsRefusal(what: 'task' | 'turn'): { status: 409; code: 'AGENT_STOPPED'; message: string } {
    return {
        status: 409,
        code: 'AGENT_STOPPED',
        message: `This ${what} waits: you are stopped, and a stopped agent takes no new work. It is yours to read after your owner starts you.`,
    };
}

/**
 * The caller's own Agent v2 turn list while it is stopped: the turns from before the stop. The list is
 * oldest first, so the cut leaves a whole prefix and a reader catching up with `since` misses nothing.
 */
export async function ownTurnsWhileStopped(
    storage: Pick<Storage, 'getAgent'>, self: string, turns: AgentV2MessageRecord[],
): Promise<{ turns: AgentV2MessageRecord[]; agentStopped: boolean }> {
    const since = await stoppedSince(storage, self);
    if (since === null) return { turns, agentStopped: false };
    return { turns: turns.filter(t => t.createdAt < since), agentStopped: true };
}

/** A turn sent to the caller after it was stopped, read by its id. */
export async function ownTurnHeld(storage: Pick<Storage, 'getAgent'>, self: string, turn: Pick<AgentV2MessageRecord, 'to' | 'createdAt'>): Promise<boolean> {
    if (turn.to !== self) return false;
    const since = await stoppedSince(storage, self);
    return since !== null && turn.createdAt >= since;
}
