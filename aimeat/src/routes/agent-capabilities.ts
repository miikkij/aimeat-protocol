/**
 * @file agent-capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST endpoints for agent capability reporting and retrieval.
 *   Agents report their technical capabilities (MCP servers, skills, tools),
 *   domain expertise, and language support. Owners can view capabilities
 *   alongside activity stats.
 * @structure
 *   - PUT  /v1/agents/:name/capabilities -- Agent reports its capabilities
 *   - GET  /v1/agents/:name/capabilities -- Get agent capabilities + activity stats
 * @version-history
 *   2026-12-16 — The agent named in the path is read with pathAgentGaii and agentFromPath
 *     (routes/agents/agent-path.ts) instead of a local resolver; the answers are unchanged (security review
 *     portion 20, coherence remark 1).
 *   2026-10-24 — PUT refuses the shared anonymous principal with 401 AUTH_REQUIRED
 *     (refuseAnonymousPrincipal): the capabilities are the shared agent's public card (secaudit2026oct22).
 *   2026-10-14 — The agent access check is mayActOnAgent (utils/gaii.ts): the agent itself or its own owner in person. An owner in person reached another account's agent named by its whole GAII (QA audit 2026-10-14, K1).
 *   v1.3.1 -- 2026-10-05 -- The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.3.0 -- 2026-08-11 -- The write moved to services/agent-profile-write.ts, which
 *                            aimeat_agent_capabilities_report now calls too. That tool had kept
 *                            the pre-v1.2.0 behaviour of folding languages into the domain list.
 *   v1.2.0 -- 2026-05-28 -- Stop merging languages into domain_capabilities; persist
 *                            and return them as a dedicated languages array.
 *   v1.1.0 -- 2026-05-22 -- Add modules_loaded and limitations to PUT/GET
 *   v1.0.0 -- 2026-05-22 -- Initial creation for Agent Dashboard Phase 2
 */

import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { refuseNotYours } from '../middleware/refusals.js';
import { requireAuth } from '../auth/middleware.js';
import { refuseAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { mayActOnAgent } from '../utils/gaii.js';
import { agentFromPath, pathAgentGaii } from './agents/agent-path.js';
import { setAgentCapabilities } from '../services/agent/profile-write.js';

export function agentCapabilitiesRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /* ── PUT /v1/agents/:name/capabilities -- Agent reports its capabilities ── */
  // The shared anonymous agent reports no capabilities: they are its public agent card, and every
  // holder of the minted token is that one agent.
  router.put('/v1/agents/:name/capabilities', requireAuth(), refuseAnonymousPrincipal(), async (req, res) => {
    const agentName = req.params.name as string;
    const agentGaii = pathAgentGaii(req, config.nodeId);

    // The agent itself, or its own owner in person (QA audit 2026-10-14, K1). The agent read is the
    // write's own (setAgentCapabilities answers AGENT_NOT_FOUND).
    if (!mayActOnAgent(req.auth, agentGaii, config.nodeId)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    // Validation, the record shape and the verified flag are services/agent/profile-write.ts,
    // shared with aimeat_agent_capabilities_report. An agent session implies a live MCP
    // connection, which is what makes an mcp-type capability verified.
    const outcome = await setAgentCapabilities({ storage, config }, agentGaii, req.body,
      { liveMcpSession: req.auth!.roles.includes('agent') });

    if (!outcome.ok) {
      if (outcome.code === 'AGENT_NOT_FOUND') {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
        return;
      }
      if (outcome.code === 'INVALID_INPUT') {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', outcome.message));
        return;
      }
      res.status(500).json(error(config.nodeId, 'UPDATE_FAILED', 'Failed to update capabilities'));
      return;
    }
    const updated = outcome.agent;

    res.json(success(config.nodeId, {
      technical_capabilities: updated.technicalCapabilities ?? [],
      domain_capabilities: updated.domainCapabilities ?? [],
      languages: updated.languages ?? [],
      modules_loaded: updated.modulesLoaded ?? [],
      limitations: updated.agentLimitations ?? [],
    }, [
      { description: 'View capabilities', method: 'GET', url: `/v1/agents/${agentName}/capabilities` },
    ]));
  });

  /* ── GET /v1/agents/:name/capabilities -- Get capabilities + activity stats ── */
  router.get('/v1/agents/:name/capabilities', requireAuth(), async (req, res) => {
    // The agent itself, or its own owner in person, then the agent exists (routes/agents/agent-path.ts).
    const target = await agentFromPath(req, res, { config, storage });
    if (!target) return;
    const { agent } = target;

    res.json(success(config.nodeId, {
      technical_capabilities: agent.technicalCapabilities ?? [],
      domain_capabilities: agent.domainCapabilities ?? [],
      languages: agent.languages ?? [],
      modules_loaded: agent.modulesLoaded ?? [],
      limitations: agent.agentLimitations ?? [],
      activity_stats: agent.activityStats ?? null,
    }));
  });

  return router;
}
