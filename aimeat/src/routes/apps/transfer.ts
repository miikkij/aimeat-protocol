/**
 * @file src/routes/apps/transfer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The REST routes of moving an app to another owner (services/app/transfer/service.ts),
 *   under /v1/apps/{appId}/transfer, where appId is the app's stable id, and the caller's own offers at
 *   /v1/me/app-offers, and what deleting the caller's account would do to its apps at
 *   /v1/me/erasure-plan. Thin: each route asks the service, which decides who may do what. Mounted
 *   BEFORE the apps routers, as the app space routes are.
 * @structure appTransferRouter(config, storage)
 * @usage app.use(appTransferRouter(config, storage)); // before the apps routers
 * @version-history
 *   2027-01-02 — The erasure plan asks mayReadErasurePlan, as the MCP tool does; an ecosystem app is refused.
 *   2026-12-17 — The accept takes `offered_at`, the offer the recipient read (F-fdcc8dfd91); an offer
 *     counts in the named limit apps.transfer-offer, 10 a minute per caller (F-fec0967db1).
 *   v1.1.0 — 2026-12-08 — An offer takes `keep_organism` (an organism's app given out of the organism
 *     with false; app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import {
  offerTransfer, cancelTransfer, declineTransfer, acceptTransfer, listTransfers, previewTransfer, type TransferRefusal,
} from '../../services/app/transfer/service.js';
import { isAppId } from '../../utils/app-id.js';
import { erasurePlanOf, mayReadErasurePlan, readErasureChoices } from '../../services/app/transfer/erasure-plan.js';

const OfferSchema = z.object({
  to: z.string().min(1).max(64),
  choices: z.object({
    domains: z.enum(['remove', 'move']).optional(),
    opening: z.enum(['end', 'keep']).optional(),
    formerOwner: z.enum(['none', 'drafter', 'publisher', 'full']).optional(),
  }).strict().optional(),
  note: z.string().max(500).optional(),
  keep_organism: z.boolean().optional(),
}).strict();

/** A decline carries no body of its own; an empty object is all it takes. */
const EmptySchema = z.object({}).strict().optional();

/** An accept names the offer the recipient read, by its offered_at (F-fdcc8dfd91); without it, an offer never changed. */
const AcceptSchema = z.object({ offered_at: z.string().min(1).max(64).optional() }).strict().optional();

export function appTransferRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  router.use('/v1/apps/:appId/transfer', (req, _res, next) => (isAppId(req.params.appId) ? next() : next('router')));

  const refuse = (res: Response, r: TransferRefusal) => res.status(r.status).json(error(config.nodeId, r.code, r.message));
  const without = <T extends { ok: true }>(o: T) => { const { ok: _ok, ...rest } = o; void _ok; return rest; };
  const ask = (req: Request) => ({ caller: callerOf(req, config.nodeId, storage), appId: req.params.appId as string });

  router.get('/v1/apps/:appId/transfer', requireAuth(), async (req, res) => {
    const out = await previewTransfer(deps, ask(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  // Each offer tells the named account, so offers are counted per caller; the MCP twin's offer counts in
  // the same limit (mcp/area-rate-limit.ts; security review portion 25, F-fec0967db1).
  const offerLimit = rateLimit({ windowMs: 60_000, max: 10 }, undefined, 'apps.transfer-offer');

  router.post('/v1/apps/:appId/transfer', requireAuth(), offerLimit, validateBody(OfferSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof OfferSchema> }).validated;
    const out = await offerTransfer(deps, { ...ask(req), to: body.to, choices: body.choices, note: body.note, keepOrganism: body.keep_organism });
    if (!out.ok) return refuse(res, out);
    res.status(201).json(success(config.nodeId, without(out)));
  });

  router.delete('/v1/apps/:appId/transfer', requireAuth(), async (req, res) => {
    const out = await cancelTransfer(deps, ask(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/transfer/accept', requireAuth(), validateBody(AcceptSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated?: z.infer<typeof AcceptSchema> }).validated;
    const out = await acceptTransfer(deps, { ...ask(req), offeredAt: body?.offered_at });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/transfer/decline', requireAuth(), validateBody(EmptySchema, config.nodeId), async (req, res) => {
    const out = await declineTransfer(deps, ask(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.get('/v1/me/app-offers', requireAuth(), async (req, res) => {
    const limit = typeof req.query.limit === 'string' && /^\d+$/.test(req.query.limit) ? Number(req.query.limit) : undefined;
    const out = await listTransfers(deps, {
      caller: callerOf(req, config.nodeId, storage), limit,
      ...(typeof req.query.after === 'string' ? { after: req.query.after } : {}),
    });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  // What deleting the caller's account would do to each of its apps, and why (erasure-plan.ts): for
  // the person, or their own agent, to choose before the erasure. `apps`: the choices to try, as JSON.
  router.get('/v1/me/erasure-plan', requireAuth(), async (req, res) => {
    const caller = callerOf(req, config.nodeId, storage);
    if (!mayReadErasurePlan(caller)) {
      return refuse(res, { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'The erasure plan of an account is read by its owner and the agents of that owner.' });
    }
    let raw: unknown;
    if (typeof req.query.apps === 'string' && req.query.apps) {
      try { raw = JSON.parse(req.query.apps); } catch (err) {
        return refuse(res, { ok: false, status: 400, code: 'INVALID_INPUT', message: `apps must be a JSON object (${String(err)}).` });
      }
    }
    const choices = readErasureChoices(raw);
    if (typeof choices === 'string') return refuse(res, { ok: false, status: 400, code: 'INVALID_INPUT', message: choices });
    const apps = await erasurePlanOf(deps, caller.ownerGhii, choices);
    res.json(success(config.nodeId, { owner: caller.owner, legal_records: config.appLegalRecords, apps }));
  });

  return router;
}
