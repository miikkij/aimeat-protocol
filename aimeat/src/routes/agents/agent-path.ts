/**
 * @file src/routes/agents/agent-path.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent a `/v1/agents/:name/...` route works on: the identity its `:name` names
 *   (a bare name under the caller's account, or a whole GAII), and the agent itself once the caller
 *   may act on it. Nine route files wrote this preamble by hand with a local `resolveAgentGaii` each
 *   (security review portion 20, coherence remark 1); they call these now. The decision is
 *   services/agent/agent-to-act-on.ts; each route keeps its own 403 and 404 answers.
 * @structure pathAgentGaii(req, nodeId) → GAII · agentFromPath(req, res, deps, answers?) → { agentGaii, agent } | null
 * @usage
 *   const target = await agentFromPath(req, res, { config, storage });
 *   if (!target) return;   // the 403 or the 404 is answered
 * @version-history
 *   2026-12-16 — Moved from src/routes/ into src/routes/agents/ (check:services-flat); no code change.
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 20, coherence remark 1).
 */
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { error } from '../../middleware/envelope.js';
import { refuseNotYours } from '../../middleware/refusals.js';
import { agentGaiiFromIdentifier } from '../../utils/gaii.js';
import { agentToActOn } from '../../services/agent/agent-to-act-on.js';

/** The agent identity the route's `:name` names, under the caller's account when it is a bare name. */
export function pathAgentGaii(req: Pick<Request, 'params' | 'auth'>, nodeId: string): string {
    return agentGaiiFromIdentifier(req.params.name as string, req.auth!.owner as string, nodeId);
}

/** A route's own refusal bodies; a missing one is the common answer. */
export interface AgentPathAnswers {
    /** 403 body when the caller may not act on the agent. */
    notYours?: () => unknown;
    /** 404 body when there is no such agent. */
    notFound?: () => unknown;
}

/**
 * The agent the route's `:name` names, when the caller may act on it; otherwise the 403 or the 404 is
 * answered and the result is null. The common answers are refuseNotYours ("use") and NOT_FOUND
 * "Agent '<name>' not found".
 */
export async function agentFromPath(
    req: Request, res: Response, deps: { config: AimeatConfig; storage: Storage }, answers: AgentPathAnswers = {},
): Promise<{ agentGaii: string; agent: AgentRecord } | null> {
    const { config } = deps;
    const agentGaii = pathAgentGaii(req, config.nodeId);
    const target = await agentToActOn(deps, req.auth, agentGaii);
    if (target.ok) return { agentGaii, agent: target.agent };
    if (target.code === 'NOT_YOURS') {
        res.status(403).json(answers.notYours?.() ?? refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
    } else {
        res.status(404).json(answers.notFound?.() ?? error(config.nodeId, 'NOT_FOUND', `Agent '${req.params.name as string}' not found`));
    }
    return null;
}
