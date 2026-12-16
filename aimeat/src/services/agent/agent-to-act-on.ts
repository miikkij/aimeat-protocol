/**
 * @file src/services/agent/agent-to-act-on.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent a caller may act on, loaded: the question every `/v1/agents/:name/...` route
 *   and its MCP twin asks before its own work. The caller may act on the agent (mayActOnAgent,
 *   utils/gaii.ts: the agent itself, or its own owner in person), then the agent exists.
 *
 *   WHY ONE FUNCTION. Nine route files wrote this preamble by hand, each with its own resolver
 *   (security review portion 20, coherence remark 1). They all agreed, and a rule written nine times
 *   drifts the tenth time it is written: the refusal decline and the skill bundle did. A route keeps
 *   its own answers (its 403 and 404 bodies); the decision is here.
 * @structure agentToActOn(deps, auth, agentGaii) → { ok, agent } | { ok: false, code }
 * @usage
 *   const target = await agentToActOn({ storage, config }, req.auth, agentGaii);
 *   if (!target.ok) refuse(target.code);   // 'NOT_YOURS' → 403, 'NOT_FOUND' → 404
 * @version-history
 *   v1.0.0 — 2026-12-16 — Moved from telemetry-append.ts (telemetryTarget) under a general name, so
 *     the agent routes, the telemetry, activity and onboarding reads ask one function (security review
 *     portion 20, coherence remark 1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { mayActOnAgent } from '../../utils/gaii.js';

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> };

/** The refusal codes agentToActOn answers, for a caller that passes them through. */
export type AgentToActOnRefusal = 'NOT_YOURS' | 'NOT_FOUND';

/**
 * The agent `agentGaii` when this caller may act on it, or the refusal: NOT_YOURS before the read
 * (nothing says whether another account's agent exists), NOT_FOUND when there is no such agent.
 */
export async function agentToActOn(
    deps: Deps, auth: Parameters<typeof mayActOnAgent>[0], agentGaii: string,
): Promise<{ ok: true; agent: AgentRecord } | { ok: false; code: AgentToActOnRefusal }> {
    if (!mayActOnAgent(auth, agentGaii, deps.config.nodeId)) return { ok: false, code: 'NOT_YOURS' };
    const agent = await deps.storage.getAgent(agentGaii);
    return agent ? { ok: true, agent } : { ok: false, code: 'NOT_FOUND' };
}
