/**
 * @file src/routes/learned-rules/learned-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Learned rules over REST: a correction a person gave one AI, as a sentence every AI of
 *   theirs follows once they approve it. Every handler calls services/learned-rules/, the functions the
 *   MCP tool aimeat_learned_rule calls.
 *
 *   - GET  /v1/learned-rules           — my rules, those that need me first
 *   - POST /v1/learned-rules           — propose one; with `approve: true` it is in force at once
 *   - GET  /v1/learned-rules/:id       — one rule whole, with its cases and checks
 *   - POST /v1/learned-rules/:id/act  — approve, decline, check, confirm, remove
 *
 *   Anything acting for a person needs rules:write, and rules:approve for every act but `check` (the
 *   service asks it); a person in person needs neither.
 * @usage app.use(learnedRulesRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { Router, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { LearnedRuleActBody, LearnedRuleProposeBody } from '../../models/learned-rule-schemas.js';
import { RULES_WRITE_SCOPE } from '../../utils/scope-coverage.js';
import { actOnRule, proposeAndRead } from '../../services/learned-rules/actions.js';
import { readRule, readRules } from '../../services/learned-rules/view.js';
import { answering } from '../../services/learned-rules/types.js';

export function learnedRulesRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  const gate = [requireAuth(), requireScope(RULES_WRITE_SCOPE)];
  const send = async <T>(res: Response, run: () => Promise<T>, status = 200): Promise<void> => {
    const r = await answering(run);
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message)); return; }
    res.status(status).json(success(config.nodeId, r.data));
  };

  router.get('/v1/learned-rules', ...gate, async (req, res) => {
    await send(res, () => readRules(deps, callerOf(req, config.nodeId, storage), { include_declined: req.query.include_declined === 'true' }));
  });

  router.get('/v1/learned-rules/:id', ...gate, async (req, res) => {
    await send(res, () => readRule(deps, callerOf(req, config.nodeId, storage), req.params.id as string));
  });

  router.post('/v1/learned-rules', ...gate, validateBody(LearnedRuleProposeBody, config.nodeId), async (req, res) => {
    await send(res, () => proposeAndRead(deps, callerOf(req, config.nodeId, storage), req.body), 201);
  });

  router.post('/v1/learned-rules/:id/act', ...gate, validateBody(LearnedRuleActBody, config.nodeId), async (req, res) => {
    const { action, ...body } = req.body as { action: string } & Record<string, unknown>;
    await send(res, () => actOnRule(deps, callerOf(req, config.nodeId, storage), req.params.id as string, action, body));
  });

  return router;
}
