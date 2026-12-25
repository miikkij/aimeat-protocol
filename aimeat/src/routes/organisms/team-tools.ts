/**
 * @file src/routes/organisms/team-tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The apps a team uses. Both handlers call services/team/tools.ts, the functions the MCP tool
 *   aimeat_team_tools calls.
 *
 *   GET  /v1/teams/:id/tools — the apps the team uses, its unit's included; `q` and `limit` choose the candidates. organism:read.
 *   POST /v1/teams/:id/tools — take one into use, take it out, or (a unit's lead) into use for all its teams. organism:write.
 * @structure teamToolsRouter
 * @usage app.use(teamToolsRouter(config, storage));
 * @version-history
 *   v1.1.0 — 2026-12-25 — `q` and `limit` of the candidates.
 *   v1.0.0 — 2026-12-24 — Initial (wish-yhden-tekem-st-ty-kalusta-tulee-kaikkien-ty-kalu).
 */
import { Router, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { TeamToolsBody } from '../../models/team-tools-schemas.js';
import { answeringProposal } from '../../services/team/proposals.js';
import { readTeamTools, stopTool, useForEveryone, useTool } from '../../services/team/tools.js';

export function teamToolsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  const send = async (res: Response, run: () => Promise<object>): Promise<void> => {
    const r = await answeringProposal(run);
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message)); return; }
    res.json(success(config.nodeId, r.data));
  };

  router.get('/v1/teams/:id/tools', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const { q, limit } = req.query;
    await send(res, () => readTeamTools(deps, callerOf(req, config.nodeId, storage), req.params.id as string, {
      ...(typeof q === 'string' ? { q } : {}), ...(typeof limit === 'string' ? { limit: Number(limit) } : {}),
    }));
  });

  router.post('/v1/teams/:id/tools', requireAuth(), requireScope('organism:write'), validateBody(TeamToolsBody, config.nodeId), async (req, res) => {
    const [caller, org, app] = [callerOf(req, config.nodeId, storage), req.params.id as string, req.body?.app];
    await send(res, () => {
      if (req.body?.action === 'remove') return stopTool(deps, caller, org, { app });
      if (req.body?.action === 'everyone') return useForEveryone(deps, caller, org, { app, on: req.body?.on !== false });
      return useTool(deps, caller, org, { app, note: req.body?.note });
    });
  });

  return router;
}
