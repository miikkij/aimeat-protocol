/**
 * @file src/middleware/agent-known.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description With visibility.hide_unlisted_agents on, a route that names an agent of another account
 *   answers an unlisted agent the caller has no relation to and an agent that does not exist with one
 *   404, before the route's own checks. Off (the default), it passes every request.
 *
 *   One gate before the routers, because about forty routes under /v1/agents/:name and the A2A, AG-UI
 *   and OASF addresses each load the agent and word their own refusal. The rule is
 *   services/agent/known-to.ts agentHiddenFrom, which aimeat_agent_profile and the direct message ask too.
 *
 *   Passed on untouched: a name without an account (the caller's own agent), an agent of the caller's
 *   own account, an agent of another node, and an agent that moved to another node, whose old address
 *   still answers with its new one (services/agent/port-redirect.ts).
 * @structure agentKnownGate(config, storage) → RequestHandler
 * @usage
 *   // middleware/known-gates.ts
 *   router.use('/v1/agents/:name', agentKnownGate(config, storage));
 *   router.use(['/v1/a2a/:owner/:agent', '/v1/agui/:owner/:agent', '/v1/oasf/:owner/:agent'], agentKnownGate(config, storage));
 * @version-history
 *   2026-12-25 — Initial (consumer accounts phase 1, row 7).
 */
import type { RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { error } from './envelope.js';
import { buildGAII, ownerGhiiOf, resolveIdentity } from '../utils/gaii.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { agentHiddenFrom } from '../services/agent/known-to.js';
import { portRedirectFor } from '../services/agent/port-redirect.js';

export function agentKnownGate(config: AimeatConfig, storage: Storage): RequestHandler {
  return async (req, res, next) => {
    if (!config.hideUnlistedAgents) { next(); return; }
    const { name, owner, agent: agentName } = req.params as Record<string, string | undefined>;
    const gaii = name ?? (owner && agentName ? buildGAII(agentName, owner, config.nodeId) : '');
    if (!gaii.includes('#') || !gaii.endsWith(`@${config.nodeId}`)) { next(); return; }
    const who = req.auth && !isAnonymousPrincipal(req.auth)
      ? { principal: resolveIdentity(req.auth, config.nodeId), auth: req.auth } : null;
    if (who && ownerGhiiOf(who.principal) === ownerGhiiOf(gaii)) { next(); return; }
    const agent = await storage.getAgent(gaii);
    if (agent ? !(await agentHiddenFrom(storage, config, agent, who)) : !!(await portRedirectFor(storage, gaii))) { next(); return; }
    res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${gaii}`));
  };
}
