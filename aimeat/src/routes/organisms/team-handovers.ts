/**
 * @file src/routes/organisms/team-handovers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work that goes from one team to another. Every handler calls services/team/handovers.ts or
 *   handover-view.ts, the functions the MCP tool aimeat_team_handover calls.
 *
 *   GET  /v1/teams/:id/handovers            — what came in and went out; ?to= the terms of another team. organism:read.
 *   GET  /v1/teams/:id/handovers/:handover  — one work whole. organism:read.
 *   POST /v1/teams/:id/handovers            — send a work, or a returned one again. organism:write.
 *   POST /v1/teams/:id/handovers/intake     — a lead writes what the team takes in and its terms. organism:write.
 *   POST /v1/teams/:id/handovers/:handover  — take, return, mark done, or withdraw. organism:write.
 * @structure teamHandoversRouter
 * @usage app.use(teamHandoversRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-ty-siirtyy-tiimilt-toiselle-ilman-aukkoja).
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { TeamHandoverActBody, TeamHandoverSendBody, TeamIntakeBody } from '../../models/team-handover-schemas.js';
import { answeringProposal } from '../../services/team/proposals.js';
import { finishWork, returnWork, sendWork, setIntake, takeWork, withdrawWork } from '../../services/team/handovers.js';
import { readHandover, readHandovers, readIntake } from '../../services/team/handover-view.js';

export function teamHandoversRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  const read = [requireAuth(), requireScope('organism:read')];
  const write = [requireAuth(), requireScope('organism:write')];
  const send = async (res: Response, run: () => Promise<object>): Promise<void> => {
    const r = await answeringProposal(run);
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message)); return; }
    res.json(success(config.nodeId, r.data));
  };
  const who = (req: Request) => callerOf(req, config.nodeId, storage);

  router.get('/v1/teams/:id/handovers', ...read, async (req, res) => {
    const to = typeof req.query.to === 'string' ? req.query.to : '';
    await send(res, () => (to ? readIntake(deps, who(req), req.params.id as string, to) : readHandovers(deps, who(req), req.params.id as string)));
  });

  router.get('/v1/teams/:id/handovers/:handover', ...read, async (req, res) => {
    await send(res, () => readHandover(deps, who(req), req.params.id as string, req.params.handover as string));
  });

  router.post('/v1/teams/:id/handovers', ...write, validateBody(TeamHandoverSendBody, config.nodeId), async (req, res) => {
    await send(res, () => sendWork(deps, who(req), req.params.id as string, {
      to: req.body?.to, id: req.body?.id, item: req.body?.item, title: req.body?.title, text: req.body?.text, refs: req.body?.refs, checks: req.body?.checks,
    }));
  });

  router.post('/v1/teams/:id/handovers/intake', ...write, validateBody(TeamIntakeBody, config.nodeId), async (req, res) => {
    await send(res, () => setIntake(deps, who(req), req.params.id as string,
      { on: req.body?.on === true, takes: req.body?.takes, terms: req.body?.terms, receivers: req.body?.receivers }));
  });

  router.post('/v1/teams/:id/handovers/:handover', ...write, validateBody(TeamHandoverActBody, config.nodeId), async (req, res) => {
    const [caller, org, id] = [who(req), req.params.id as string, req.params.handover as string];
    await send(res, () => {
      if (req.body?.action === 'withdraw') return withdrawWork(deps, caller, org, id);
      if (req.body?.action === 'return') return returnWork(deps, caller, org, id, { reason: req.body?.reason, checks: req.body?.checks });
      if (req.body?.action === 'done') return finishWork(deps, caller, org, id, { answer: req.body?.answer });
      return takeWork(deps, caller, org, id, { who: req.body?.who, checks: req.body?.checks });
    });
  });

  return router;
}
