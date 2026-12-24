/**
 * @file src/routes/organisms/team-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How members' work reaches their team. Every handler calls services/team/, the functions
 *   the MCP tools aimeat_team_proposal and aimeat_team_start_message call.
 *
 *   GET  /v1/teams/:id/proposals          — what the caller's AI proposes to this team. organism:read.
 *   POST /v1/teams/:id/proposals          — propose; with `accept: true` it is written at once. organism:write.
 *   POST /v1/teams/:id/proposals/accept   — the caller's yes. organism:write.
 *   POST /v1/teams/:id/proposals/dismiss  — the caller's no. organism:write.
 *   POST /v1/teams/:id/proposals/mode     — ask each time, or write directly. organism:write.
 *   POST /v1/teams/:id/start-message      — a lead asks the members for a first matter; a dry run unless
 *                                           `dry_run: false`. organism:write.
 *   POST /v1/teams/:id/start-message/weekly — the same once a week, on or off. organism:write.
 *
 *   An agent that sends or turns the weekly sending on needs messages:send-as-owner as well; the
 *   service asks it.
 * @structure teamWorkRouter
 * @usage app.use(teamWorkRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-tiimin-tila-t-yttyy-ty-st, wish-viesti-tai-s-hk-posti-her-tt-yhteiseen-ty-h-n).
 */
import { Router, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import {
  TeamProposalBody, TeamProposalAcceptBody, TeamProposalDismissBody, TeamProposalModeBody, TeamStartMessageBody, TeamStartWeeklyBody,
} from '../../models/team-proposal-schemas.js';
import { acceptProposals, answeringProposal, dismissProposals, proposeToTeam, readProposals, setProposalMode } from '../../services/team/proposals.js';
import { sendStartMessages, setWeeklyStart } from '../../services/team/start-message.js';

export function teamWorkRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  const read = [requireAuth(), requireScope('organism:read')];
  const write = [requireAuth(), requireScope('organism:write')];
  const send = async <T>(res: Response, run: () => Promise<T>, status: (data: T) => number = () => 200): Promise<void> => {
    const r = await answeringProposal(run);
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message)); return; }
    res.status(status(r.data)).json(success(config.nodeId, r.data as object));
  };

  router.get('/v1/teams/:id/proposals', ...read, async (req, res) => {
    await send(res, () => readProposals(deps, callerOf(req, config.nodeId, storage), req.params.id as string));
  });

  router.post('/v1/teams/:id/proposals', ...write, validateBody(TeamProposalBody, config.nodeId), async (req, res) => {
    await send(res, () => proposeToTeam(deps, callerOf(req, config.nodeId, storage), req.params.id as string, req.body?.items, req.body?.accept === true),
      d => (d.proposed.length || d.written.length ? 201 : 200));
  });

  router.post('/v1/teams/:id/proposals/accept', ...write, validateBody(TeamProposalAcceptBody, config.nodeId), async (req, res) => {
    await send(res, () => acceptProposals(deps, callerOf(req, config.nodeId, storage), req.params.id as string,
      { ids: req.body?.ids, title: req.body?.title, detail: req.body?.detail }));
  });

  router.post('/v1/teams/:id/proposals/dismiss', ...write, validateBody(TeamProposalDismissBody, config.nodeId), async (req, res) => {
    await send(res, () => dismissProposals(deps, callerOf(req, config.nodeId, storage), req.params.id as string, { ids: req.body?.ids, reason: req.body?.reason }));
  });

  router.post('/v1/teams/:id/proposals/mode', ...write, validateBody(TeamProposalModeBody, config.nodeId), async (req, res) => {
    await send(res, () => setProposalMode(deps, callerOf(req, config.nodeId, storage), req.params.id as string, req.body?.direct === true));
  });

  router.post('/v1/teams/:id/start-message', ...write, validateBody(TeamStartMessageBody, config.nodeId), async (req, res) => {
    await send(res, () => sendStartMessages(deps, callerOf(req, config.nodeId, storage), req.params.id as string,
      { to: req.body?.to, note: req.body?.note, dryRun: req.body?.dry_run !== false }));
  });

  router.post('/v1/teams/:id/start-message/weekly', ...write, validateBody(TeamStartWeeklyBody, config.nodeId), async (req, res) => {
    await send(res, () => setWeeklyStart(deps, callerOf(req, config.nodeId, storage), req.params.id as string, req.body?.on === true));
  });

  return router;
}
