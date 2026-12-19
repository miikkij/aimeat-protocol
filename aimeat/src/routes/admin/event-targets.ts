/**
 * @file src/routes/admin/event-targets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's endpoints for the node's event targets and for the operator alerts:
 *   the outside systems the node sends its events to, and what the operators themselves are told by
 *   bell and by email. Each endpoint calls the service the MCP tools call
 *   (services/node-admin/event-targets/service.ts, services/notifications/operator-alerts.ts).
 * @structure adminEventTargetsRouter(config, storage)
 * @usage
 *   - GET    /v1/admin/event-targets            the targets, the settings' and the listed, with their counts
 *   - POST   /v1/admin/event-targets            add one { name, type, address, format?, kinds?, secret?, header?, ca?, enabled? }
 *   - PUT    /v1/admin/event-targets/:id        change one; a field left out keeps its value
 *   - DELETE /v1/admin/event-targets/:id        take one off the list
 *   - POST   /v1/admin/event-targets/:id/test   send one test event now and say whether it arrived
 *   - GET    /v1/admin/operator-alerts          what the operators are told, and how
 *   - PUT    /v1/admin/operator-alerts          { alerts?: { <alert>: off|bell|email|digest }, emails?: [...] }
 *   - POST   /v1/admin/operator-alerts/test     send one test alert on a channel { test: bell | email }
 * @version-history
 *   v1.0.1 — 2026-12-19 — The test endpoint's field is `test`, the name the MCP tool's parameter has:
 *     the CLI handler sent `channel`, which check:field-reach reads as a parameter no route reads.
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import {
  deleteEventTarget, listEventTargets, setEventTarget, testEventTarget, type Actor, type EventTargetResult,
} from '../../services/node-admin/event-targets/service.js';
import { SIEM_FORMATS } from '../../services/node-admin/siem-formats.js';
import { SIEM_KINDS } from '../../services/node-admin/siem-wire.js';
import {
  ALERT_CHANNELS, OPERATOR_ALERTS, operatorAlertsView, setOperatorAlerts, testOperatorAlert,
} from '../../services/notifications/operator-alerts.js';

const TargetFields = {
  name: z.string().max(60).optional(),
  type: z.enum(['syslog', 'otlp', 'webhook']).optional(),
  address: z.string().max(2048).optional(),
  format: z.enum(SIEM_FORMATS as unknown as [string, ...string[]]).optional(),
  kinds: z.array(z.enum(SIEM_KINDS)).max(SIEM_KINDS.length).optional(),
  enabled: z.boolean().optional(),
  secret: z.string().max(4096).optional(),
  header: z.string().max(64).optional(),
  ca: z.string().max(20_000).optional(),
};
const TargetBody = z.object(TargetFields).strict();
const AlertsBody = z.object({
  alerts: z.partialRecord(z.enum(OPERATOR_ALERTS), z.enum(ALERT_CHANNELS)).optional(),
  emails: z.array(z.string().max(254)).max(5).optional(),
}).strict();
const AlertTestBody = z.object({ test: z.enum(['bell', 'email']).optional() }).strict();
/** A request that takes no field: an empty object, or no body at all. */
const NoFields = z.object({}).strict().optional();

export function adminEventTargetsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const ctx = { storage, config };
  const by = (req: Request): Actor => {
    const c = callerOf(req, config.nodeId, storage);
    return { operatorGhii: c.ownerGhii, principal: c.principal };
  };
  const answer = <T>(res: Response, r: EventTargetResult<T>, okStatus = 200) => {
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message)); return; }
    res.status(okStatus).json(success(config.nodeId, r.data));
  };

  router.get('/v1/admin/event-targets', requireAuth(), requireOperator(storage), async (_req, res) => {
    res.json(success(config.nodeId, await listEventTargets(ctx), [
      { description: 'Add a target', method: 'POST', url: '/v1/admin/event-targets' },
      { description: 'What the operators are told, and how', method: 'GET', url: '/v1/admin/operator-alerts' },
    ]));
  });

  router.post('/v1/admin/event-targets', requireAuth(), requireOperator(storage), validateBody(TargetBody, config.nodeId), async (req, res) => {
    answer(res, await setEventTarget(ctx, by(req), req.body as Record<string, unknown>), 201);
  });

  router.put('/v1/admin/event-targets/:id', requireAuth(), requireOperator(storage), validateBody(TargetBody, config.nodeId), async (req, res) => {
    answer(res, await setEventTarget(ctx, by(req), { ...(req.body as Record<string, unknown>), id: req.params.id as string }));
  });

  router.delete('/v1/admin/event-targets/:id', requireAuth(), requireOperator(storage), async (req, res) => {
    answer(res, await deleteEventTarget(ctx, by(req), req.params.id as string));
  });

  router.post('/v1/admin/event-targets/:id/test', requireAuth(), requireOperator(storage), validateBody(NoFields, config.nodeId), async (req, res) => {
    answer(res, await testEventTarget(ctx, by(req), req.params.id as string));
  });

  router.get('/v1/admin/operator-alerts', requireAuth(), requireOperator(storage), async (_req, res) => {
    res.json(success(config.nodeId, await operatorAlertsView(ctx)));
  });

  router.put('/v1/admin/operator-alerts', requireAuth(), requireOperator(storage), validateBody(AlertsBody, config.nodeId), async (req, res) => {
    answer(res, await setOperatorAlerts(ctx, by(req), req.body as Record<string, unknown>));
  });

  router.post('/v1/admin/operator-alerts/test', requireAuth(), requireOperator(storage), validateBody(AlertTestBody, config.nodeId), async (req, res) => {
    answer(res, await testOperatorAlert(ctx, by(req), (req.body as { test?: 'bell' | 'email' }).test ?? 'email'));
  });

  return router;
}
