/**
 * @file src/routes/organisms/team-unit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A team and the unit it belongs to. Every handler calls services/team/unit-*.ts, the
 *   functions the MCP tool aimeat_team_unit calls.
 *
 *   GET    /v1/teams/:id/unit                    — the unit, and for a lead the teams in it. organism:read.
 *   POST   /v1/teams/:id/unit                    — a team's lead asks to belong to a unit. organism:write.
 *   DELETE /v1/teams/:id/unit                    — a team's lead leaves the unit. organism:write.
 *   POST   /v1/teams/:id/unit/shares             — what the team shows its unit. organism:write.
 *   POST   /v1/teams/:id/unit/teams/:team        — a unit's lead accepts a team, or ends it. organism:write.
 *   POST   /v1/teams/:id/unit/blockers           — a unit's lead takes a team's blocker, or answers it. organism:write.
 *   POST   /v1/teams/:id/unit/for-teams          — a unit's lead marks a decision for the teams. organism:write.
 *   POST   /v1/teams/:id/unit/decisions/:decision — a team's lead adopts a decision of the unit, or not. organism:write.
 * @structure teamUnitRouter
 * @usage app.use(teamUnitRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-tieto-kulkee-projektista-tiimiin-ja-yksikk-n).
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import {
  TeamUnitAnswerBody, TeamUnitAskBody, TeamUnitBlockerBody, TeamUnitDecisionBody, TeamUnitForTeamsBody, TeamUnitSharesBody,
} from '../../models/team-unit-schemas.js';
import { answeringProposal } from '../../services/team/proposals.js';
import { answerTeam, askUnit, leaveUnit, setUnitShares } from '../../services/team/unit-links.js';
import { answerDecision, markForTeams, takeBlocker } from '../../services/team/unit-acts.js';
import { readUnitView } from '../../services/team/unit-view.js';

export function teamUnitRouter(config: AimeatConfig, storage: Storage): Router {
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

  router.get('/v1/teams/:id/unit', ...read, async (req, res) => {
    await send(res, () => readUnitView(deps, who(req), req.params.id as string));
  });

  router.post('/v1/teams/:id/unit', ...write, validateBody(TeamUnitAskBody, config.nodeId), async (req, res) => {
    await send(res, () => askUnit(deps, who(req), req.params.id as string, { to: req.body?.unit, blockers: req.body?.blockers, decisions: req.body?.decisions }));
  });

  router.delete('/v1/teams/:id/unit', ...write, async (req, res) => {
    await send(res, () => leaveUnit(deps, who(req), req.params.id as string));
  });

  router.post('/v1/teams/:id/unit/shares', ...write, validateBody(TeamUnitSharesBody, config.nodeId), async (req, res) => {
    await send(res, () => setUnitShares(deps, who(req), req.params.id as string, { blockers: req.body?.blockers, decisions: req.body?.decisions }));
  });

  router.post('/v1/teams/:id/unit/teams/:team', ...write, validateBody(TeamUnitAnswerBody, config.nodeId), async (req, res) => {
    await send(res, () => answerTeam(deps, who(req), req.params.id as string, req.params.team as string, { accept: req.body?.accept === true, reason: req.body?.reason }));
  });

  router.post('/v1/teams/:id/unit/blockers', ...write, validateBody(TeamUnitBlockerBody, config.nodeId), async (req, res) => {
    await send(res, () => takeBlocker(deps, who(req), req.params.id as string,
      { team: req.body?.team, item: req.body?.item, who: req.body?.who, note: req.body?.note, answer: req.body?.answer }));
  });

  router.post('/v1/teams/:id/unit/for-teams', ...write, validateBody(TeamUnitForTeamsBody, config.nodeId), async (req, res) => {
    await send(res, () => markForTeams(deps, who(req), req.params.id as string, { decision: req.body?.decision, on: req.body?.on === true }));
  });

  router.post('/v1/teams/:id/unit/decisions/:decision', ...write, validateBody(TeamUnitDecisionBody, config.nodeId), async (req, res) => {
    await send(res, () => answerDecision(deps, who(req), req.params.id as string, { decision: req.params.decision, adopt: req.body?.adopt === true, reason: req.body?.reason }));
  });

  return router;
}
