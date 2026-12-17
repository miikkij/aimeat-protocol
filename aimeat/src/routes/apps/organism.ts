/**
 * @file src/routes/apps/organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The REST routes of an organism's app (services/app/organism-binding/service.ts), under
 *   /v1/apps/{appId}/organism, where appId is the app's stable id, and an organism's own list of its apps
 *   and open requests at /v1/organisms/{id}/app-bindings. Thin: each route asks the service, which
 *   decides who may do what. Mounted BEFORE the apps routers, as the transfer routes are.
 * @structure appOrganismRouter(config, storage)
 * @usage app.use(appOrganismRouter(config, storage)); // before the apps routers
 * @version-history
 *   v1.1.1 — 2026-12-17 — POST /v1/apps/{appId}/organism has a limit of its own, 30 a minute per caller,
 *     named so the MCP tool's bind counts in it (security review portion 24, F-0b2946162c).
 *   v1.1.0 — 2026-12-08 — GET /v1/me/organism-apps: the caller's organisms' apps (app space phase 4).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth } from '../../auth/middleware.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { isAppId } from '../../utils/app-id.js';
import {
  bindingStatus, organismApps, requestBinding, acceptBinding, declineBinding, cancelBinding, unbindApp,
  setOrganismBuilders, keepApp, myOrganismApps, type BindingRefusal,
} from '../../services/app/organism-binding/service.js';

const BindSchema = z.object({
  organism_id: z.string().min(1).max(128),
  note: z.string().max(500).optional(),
}).strict();

const BuildersSchema = z.object({
  group: z.string().min(1).max(128).nullable(),
  level: z.enum(['drafter', 'publisher', 'full']).optional(),
}).strict();

/** An accept, a decline or a keep carries no body of its own; an empty object is all it takes. */
const EmptySchema = z.object({}).strict().optional();

export function appOrganismRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  router.use('/v1/apps/:appId/organism', (req, _res, next) => (isAppId(req.params.appId) ? next() : next('router')));

  const refuse = (res: Response, r: BindingRefusal) => res.status(r.status).json(error(config.nodeId, r.code, r.message));
  const without = <T extends { ok: true }>(o: T) => { const { ok: _ok, ...rest } = o; void _ok; return rest; };
  const ask = (req: Request) => ({ caller: callerOf(req, config.nodeId, storage), appId: req.params.appId as string });

  router.get('/v1/apps/:appId/organism', requireAuth(), async (req, res) => {
    const out = await bindingStatus(deps, ask(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  // A request tells every owner and admin of the organism, so it is counted per caller; the MCP twin's
  // bind counts in the same limit (mcp/area-rate-limit.ts; security review portion 24, F-0b2946162c).
  const requestLimit = rateLimit({ windowMs: 60_000, max: 30 }, undefined, 'apps.organism-request');

  router.post('/v1/apps/:appId/organism', requireAuth(), requestLimit, validateBody(BindSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof BindSchema> }).validated;
    const out = await requestBinding(deps, { ...ask(req), organismId: body.organism_id, note: body.note });
    if (!out.ok) return refuse(res, out);
    res.status(out.bound ? 200 : 201).json(success(config.nodeId, without(out)));
  });

  router.delete('/v1/apps/:appId/organism', requireAuth(), async (req, res) => {
    const out = await unbindApp(deps, ask(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/organism/accept', requireAuth(), validateBody(EmptySchema, config.nodeId), async (req, res) => {
    const out = await acceptBinding(deps, ask(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/organism/decline', requireAuth(), validateBody(EmptySchema, config.nodeId), async (req, res) => {
    const out = await declineBinding(deps, ask(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.delete('/v1/apps/:appId/organism/request', requireAuth(), async (req, res) => {
    const out = await cancelBinding(deps, ask(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.put('/v1/apps/:appId/organism/builders', requireAuth(), validateBody(BuildersSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof BuildersSchema> }).validated;
    const out = await setOrganismBuilders(deps, { ...ask(req), group: body.group, level: body.level });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/organism/keep', requireAuth(), validateBody(EmptySchema, config.nodeId), async (req, res) => {
    const out = await keepApp(deps, ask(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  // Every organism of the caller's that has apps or open requests: App Catalog's Organisation apps view.
  router.get('/v1/me/organism-apps', requireAuth(), async (req, res) => {
    const out = await myOrganismApps(deps, { caller: callerOf(req, config.nodeId, storage) });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.get('/v1/organisms/:id/app-bindings', requireAuth(), async (req, res) => {
    const limit = typeof req.query.limit === 'string' && /^\d+$/.test(req.query.limit) ? Number(req.query.limit) : undefined;
    const out = await organismApps(deps, {
      caller: callerOf(req, config.nodeId, storage), organismId: req.params.id as string, limit,
      ...(typeof req.query.after === 'string' ? { after: req.query.after } : {}),
    });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  return router;
}
