/**
 * @file src/services/agent/activity-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading one agent's activity: who may read it, the agent record (whose activityStats
 *   both answers carry) and the time-series history. GET /v1/agents/:name/activity and
 *   aimeat_agent_activity both call it, so the gate and the reads are written once (structure
 *   programme 2026-11, unit 2b). Each surface still reads its own `days` from its own input: the route
 *   clamps it to 1..365 and the tool passes it as given, a difference the programme lists for the
 *   developer to decide.
 *
 *   WHO. The agent itself, or its owner in person (agentToActOn, ./agent-to-act-on.ts; QA audit
 *   2026-10-14, K1). An MCP session is the agent itself, so the tool always passes the gate.
 * @structure agentActivityFor(deps, auth, agentGaii, window) → { agent, history, recorded } | refusal
 * @usage
 *   const read = await agentActivityFor({ storage, config }, req.auth, agentGaii, { days, granularity });
 *   if (!read.ok) refuse(read.code);
 * @version-history
 *   2026-12-30 — The window is 1 to 365 days for the MCP tool too; it was the route's own clamp (security review portion 98).
 *   2026-12-16 — The gate and the agent read are agentToActOn (./agent-to-act-on.ts); same answers
 *     (security review portion 20, coherence remark 1).
 *   v1.1.0 — 2026-11-26 — `recorded`: the node's own record of the agent's calls over 24 hours
 *     (summarizeTrail, services/activity/place-trail.ts), beside the counters the agent reports itself.
 *   v1.0.0 — 2026-11-13 — Moved from routes/agent-activity.ts and mcp/agent-capabilities.ts, which each
 *     held the reads (structure programme 2026-11, unit 2b).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { type mayActOnAgent, ownerGhiiOf } from '../../utils/gaii.js';
import { summarizeTrail } from '../activity/place-trail.js';
import { agentToActOn } from './agent-to-act-on.js';

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> };
type History = Awaited<ReturnType<Storage['getActivityHistory']>>;

/** The agent and its activity history, as the caller may read them: the gate first, then the agent. */
export async function agentActivityFor(
    deps: Deps,
    auth: Parameters<typeof mayActOnAgent>[0],
    agentGaii: string,
    window: { days: number; granularity: 'daily' | 'hourly' },
): Promise<{ ok: true; agent: AgentRecord; history: History; recorded: RecordedByNode } | { ok: false; code: 'NOT_YOURS' | 'NOT_FOUND' }> {
    const target = await agentToActOn(deps, auth, agentGaii);
    if (!target.ok) return target;
    const { agent } = target;
    const history = await deps.storage.getActivityHistory(agentGaii, { ...window, days: Math.min(365, Math.max(1, Math.trunc(window.days) || 30)) });
    // What the node itself served this agent in the last 24 hours (services/activity/place-trail.ts), beside
    // the counters above, which come from what the agent reported (aimeat_agent_telemetry_report).
    const day = await summarizeTrail(deps.storage, { ownerGhii: ownerGhiiOf(agentGaii), actorGaii: agentGaii });
    const recorded: RecordedByNode = {
      ...day,
      note: 'Recorded by the node: every MCP tool call and REST change it served this agent. stats and history are what the agent reported about itself.',
    };
    return { ok: true, agent, history, recorded };
}

/** The node's own record of an agent's calls over the last 24 hours. */
export type RecordedByNode = Awaited<ReturnType<typeof summarizeTrail>> & { note: string };
