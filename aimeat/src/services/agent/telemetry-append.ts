/**
 * @file src/services/agent/telemetry-append.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Appending one telemetry event for an agent: who may append it, the agent read, the
 *   event, the buffered write, the activity counters and the usage ledger. POST
 *   /v1/agents/:name/telemetry and aimeat_agent_telemetry_report both call it, so the two surfaces
 *   ask the same gate around the same read (structure programme 2026-11, unit 2b).
 *
 *   WHO. The agent itself, or its owner in person: agentToActOn (./agent-to-act-on.ts; QA audit
 *   2026-10-14, K1). An MCP session is the agent itself, so the tool always passes the gate.
 * @structure appendAgentTelemetry(deps, agent, input) → event id
 * @usage
 *   const target = await agentToActOn({ storage, config }, req.auth, agentGaii);   // a tool: caller().auth
 *   if (!target.ok) refuse(target.code);
 *   const id = await appendAgentTelemetry({ storage, config }, target.agent, { type, data });
 * @version-history
 *   2026-12-23 — The caller says whether the account holder reports in person, which the usage ledger
 *     asks before a report reaches the bill (security review portion 43, F-9a47317052).
 *   2026-12-16 — telemetryTarget moved to ./agent-to-act-on.ts as agentToActOn, the question every
 *     agent route asks (security review portion 20, coherence remark 1).
 *   v1.0.0 — 2026-11-13 — Moved from routes/agent-telemetry.ts and mcp/agent-telemetry.ts, which each
 *     held a copy (structure programme 2026-11, unit 2b).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, TelemetryEvent, AgentRecord } from '../../storage/interface.js';
import { pushTelemetry, recordTelemetryActivity } from '../activity/telemetry-buffer.js';
import { recordTelemetryUsage } from '../usage-metering/metering.js';

export interface TelemetryInput {
    type: TelemetryEvent['type'];
    data?: Record<string, unknown>;
    session_id?: string;
    task_id?: string;
    /** True when the account holder reports in person, false for an agent (metering.ts, WHOSE KEY). */
    ownerInPerson: boolean;
}

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> };

/** Append one event for an agent agentToActOn (./agent-to-act-on.ts) returned. Answers the event's id. */
export async function appendAgentTelemetry(deps: Deps, agent: Pick<AgentRecord, 'gaii' | 'owner'>, input: TelemetryInput): Promise<string> {
    const agentGaii = agent.gaii;
    const data = input.data ?? {};
    const event: TelemetryEvent = {
        id: randomUUID(),
        agentGaii,
        type: input.type,
        data,
        sessionId: input.session_id,
        taskId: input.task_id,
        createdAt: new Date().toISOString(),
    };
    // Buffered in memory: the raw event lands in a bounded per-agent ring and the derived activity
    // counters accumulate; both are flushed to storage on an interval (telemetry-buffer.ts).
    pushTelemetry(event);
    recordTelemetryActivity(agentGaii, { type: input.type, data });
    // LEDGER (TARGET-016): an llm_call carrying a model becomes a priced, append-only usage event
    // (services/usage-metering/metering.ts decides which).
    await recordTelemetryUsage(deps.storage,
        { agentGaii, ownerGhii: `${agent.owner}@${deps.config.nodeId}`, taskId: input.task_id, ownerInPerson: input.ownerInPerson },
        input.type, data);
    return event.id;
}
