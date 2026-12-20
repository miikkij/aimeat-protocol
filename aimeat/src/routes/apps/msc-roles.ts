/**
 * @file src/routes/apps/msc-roles.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The REST routes of an app's roles in Microservices Central services
 *   (services/app/msc-roles/service.ts), under /v1/apps/{appId}/msc-roles, where appId is the app's
 *   stable id. Thin: each route asks the service, which decides who may do what. Each route reads
 *   Central's catalogue, an outbound call, so they share one limit per caller. app:write on every
 *   route, as the MCP tool declares it (an owner in person passes without it). Mounted before the
 *   apps routers, as the organism routes are.
 * @structure appMscRolesRouter(config, storage)
 * @usage app.use(appMscRolesRouter(config, storage)); // before the apps routers
 * @version-history
 *   2026-12-20 — The grant and revoke routes pass each body field by name, not the body as one object.
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { isAppId } from '../../utils/app-id.js';
import {
  mscRolesStatus, linkMscService, unlinkMscService, grantMscRole, revokeMscRole, type MscRefusal,
} from '../../services/app/msc-roles/service.js';

const LinkSchema = z.object({
  extension: z.string().min(1).max(100),
  address: z.string().max(300).nullable().optional(),
}).strict();

const GrantSchema = z.object({
  service: z.string().min(1).max(40),
  role: z.string().min(1).max(64),
  person: z.string().max(200).optional(),
  agent: z.string().max(300).optional(),
  group: z.string().max(128).optional(),
}).strict();

export function appMscRolesRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  router.use('/v1/apps/:appId/msc-roles', (req, _res, next) => (isAppId(req.params.appId) ? next() : next('router')));

  const refuse = (res: Response, r: MscRefusal) => res.status(r.status).json(error(config.nodeId, r.code, r.message));
  const without = <T extends { ok: true }>(o: T) => { const { ok: _ok, ...rest } = o; void _ok; return rest; };
  const ask = (req: Request) => ({ caller: callerOf(req, config.nodeId, storage), appId: req.params.appId as string });
  // Every route reads the service's catalogue on Central; the MCP tool counts in the same limit.
  const limit = rateLimit({ windowMs: 60_000, max: 60 }, undefined, 'apps.msc-roles');

  router.get('/v1/apps/:appId/msc-roles', requireAuth(), requireScope('app:write'), limit, async (req, res) => {
    const service = typeof req.query.service === 'string' ? req.query.service : undefined;
    const out = await mscRolesStatus(deps, { ...ask(req), ...(service ? { service } : {}) });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.put('/v1/apps/:appId/msc-roles/services/:service', requireAuth(), requireScope('app:write'), limit, validateBody(LinkSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof LinkSchema> }).validated;
    const out = await linkMscService(deps, { ...ask(req), service: req.params.service as string, extension: body.extension, address: body.address });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.delete('/v1/apps/:appId/msc-roles/services/:service', requireAuth(), requireScope('app:write'), limit, async (req, res) => {
    const out = await unlinkMscService(deps, { ...ask(req), service: req.params.service as string });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/msc-roles/grants', requireAuth(), requireScope('app:write'), limit, validateBody(GrantSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof GrantSchema> }).validated;
    const out = await grantMscRole(deps, { ...ask(req), service: body.service, role: body.role, person: body.person, group: body.group, agent: body.agent });
    if (!out.ok) return refuse(res, out);
    res.status(out.granted ? 201 : 200).json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/msc-roles/grants/revoke', requireAuth(), requireScope('app:write'), limit, validateBody(GrantSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof GrantSchema> }).validated;
    const out = await revokeMscRole(deps, { ...ask(req), service: body.service, role: body.role, person: body.person, group: body.group, agent: body.agent });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  return router;
}
