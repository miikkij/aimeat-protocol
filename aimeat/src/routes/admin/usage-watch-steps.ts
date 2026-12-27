/**
 * @file src/routes/admin/usage-watch-steps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The steps of the usage watch over REST (E1 to E7, F9), for the operator and for the
 *   person a step holds. Every endpoint calls services/usage-watch/steps.ts, which the MCP tools call
 *   too, so the rules are written once.
 *
 *   THE OPERATOR. Lists the steps; takes one (it holds at once: an operator's own decision), or asks
 *   for one as an outside tool does (`external: true`: it holds at once only when it is one of
 *   usage_watch.auto_steps, and otherwise waits for approval, F9); approves, declines or lifts one;
 *   answers a person's review request.
 *
 *   THE PERSON. Reads the steps on their own account they have been told of, and asks for one to be
 *   looked at again (E6). Their own agent may do both for them; an app, another node's visitor and
 *   another account may not.
 * @structure usageWatchStepsRouter(config, storage)
 *   - GET  /v1/admin/usage-watch/steps                 ?status=proposed|active|lifted|declined|expired
 *   - POST /v1/admin/usage-watch/steps                 { kind, target, hours, reason, finding?, delay_ms?, defer_hours?, external? }
 *   - POST /v1/admin/usage-watch/steps/:id/decide      { decision: approve | decline | lift | answer, defer_hours?, answer? }
 *   - GET  /v1/usage-watch/mine
 *   - POST /v1/usage-watch/mine/:id/review             { note }
 * @version-history
 *   v1.1.0 — 2026-12-17 — GET /v1/usage-watch/mine also answers the findings about the person (G6).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 5).
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireOperator, requireScope } from '../../auth/middleware.js';
import { validateBody } from '../../models/schemas.js';
import { ReviewBody, StepDecisionBody, TakeStepBody } from '../../models/usage-watch-schemas.js';
import { callerOf } from '../../middleware/caller.js';
import { autoStepsOf } from '../../services/usage-watch/steps-policy.js';
import { answerReview, decideStep, listSteps, requestReview, stepsOfPerson, takeStep, type StepAnswer } from '../../services/usage-watch/steps.js';
import { NEVER_AUTOMATIC, type StepKind } from '../../services/usage-watch-record/types.js';
import { findingsOfPerson } from '../../services/usage-watch/bundle.js';

const STATUSES = ['proposed', 'active', 'lifted', 'declined', 'expired'];
const str = (v: unknown, max = 500) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : undefined);

export function usageWatchStepsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const send = (res: Response, r: StepAnswer) => {
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message)); return; }
    res.json(success(config.nodeId, { step: r.step }));
  };

  router.get('/v1/admin/usage-watch/steps', requireAuth(), requireOperator(storage), async (req, res) => {
    const status = str(req.query.status);
    if (status && !STATUSES.includes(status)) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `status is one of ${STATUSES.join(', ')}`)); return; }
    res.json(success(config.nodeId, { steps: await listSteps(storage, config.nodeId, status), auto_steps: [...autoStepsOf(config.usageWatchAutoSteps)] }));
  });

  router.post('/v1/admin/usage-watch/steps', requireAuth(), requireOperator(storage), validateBody(TakeStepBody, config.nodeId), async (req, res) => {
    const b = req.body ?? {};
    const principal = callerOf(req, config.nodeId, storage).principal;
    const kind = str(b.kind) as StepKind | undefined;
    const external = b.external === true;
    // An outside tool's request follows the same rules as the watch's own: it holds at once only when
    // the operator lets the watch take that step by itself (F9).
    const hold = !external || (!!kind && autoStepsOf(config.usageWatchAutoSteps).has(kind) && !NEVER_AUTOMATIC.has(kind));
    send(res, await takeStep({
      kind: (kind ?? '') as StepKind, target: (b.target && typeof b.target === 'object') ? b.target : {},
      reason: str(b.reason) ?? '', hours: int(b.hours) ?? 24, delay_ms: int(b.delay_ms), defer_hours: int(b.defer_hours),
      finding: str(b.finding, 100), by: principal, via: external ? 'external' : 'operator', hold,
    }));
  });

  router.post('/v1/admin/usage-watch/steps/:id/decide', requireAuth(), requireOperator(storage), validateBody(StepDecisionBody, config.nodeId), async (req, res) => {
    const principal = callerOf(req, config.nodeId, storage).principal;
    const decision = str(req.body?.decision);
    const id = req.params.id as string;
    if (decision === 'answer') { send(res, await answerReview(id, req.body?.answer, principal)); return; }
    send(res, await decideStep(id, decision, principal, { defer_hours: int(req.body?.defer_hours) }));
  });

  /** The person behind the caller: the account holder, or their own agent. Null for anyone else. */
  const personOf = (req: Request): string | null => {
    const c = callerOf(req, config.nodeId, storage);
    if (c.visitor || (c.kind !== 'owner' && c.kind !== 'agent')) return null;
    return c.ownerGhii;
  };

  // memory:read, the word aimeat_usage_watch_mine asks: the person's own record about their account.
  router.get('/v1/usage-watch/mine', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const ghii = personOf(req);
    if (!ghii) { res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the account holder or their own agent reads the steps on an account.')); return; }
    res.json(success(config.nodeId, {
      steps: await stepsOfPerson(storage, config.nodeId, ghii),
      findings: await findingsOfPerson(storage, config, ghii),
    }));
  });

  router.post('/v1/usage-watch/mine/:id/review', requireAuth(), requireScope('memory:read'), validateBody(ReviewBody, config.nodeId), async (req, res) => {
    const ghii = personOf(req);
    if (!ghii) { res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the account holder or their own agent asks for a review.')); return; }
    send(res, await requestReview(ghii, req.params.id as string, req.body?.note));
  });

  return router;
}
