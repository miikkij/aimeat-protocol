/**
 * @file src/routes/apps/app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The REST routes of an app's own addresses (services/app-domains/). Thin: each calls the
 *   service function the MCP tools call (mcp/app-domains.ts).
 *     GET    /v1/apps/:owner/:filename/domains                  the app's addresses, whose turn each one is
 *     POST   /v1/apps/:owner/:filename/domains                  add one (or ask again after a decline)
 *     PATCH  /v1/apps/:owner/:filename/domains                  the primary, and what the others do
 *     POST   /v1/apps/:owner/:filename/domains/:domain/check    check its DNS now
 *     DELETE /v1/apps/:owner/:filename/domains/:domain          remove it
 *     GET    /v1/admin/app-domains                              every address on the node (operator)
 *     POST   /v1/admin/app-domains/:domain/decision             approve or decline (operator)
 *     POST   /v1/admin/app-domains/:domain/suspend              suspend at once (operator)
 *     POST   /v1/admin/app-domains/:domain/resume               serve again (operator)
 *     DELETE /v1/admin/app-domains/:domain                      remove any (operator)
 *     GET    /v1/app-domains/task                               the server's certificate task: its work
 *     POST   /v1/app-domains/task                               ... and its report
 *   The task routes take no session: the task sends app_domains.task_token as a bearer token, and
 *   without a token set they answer 404 as if they did not exist.
 * @structure appDomainsRouter(config, storage)
 * @usage app.use(appDomainsRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial (wish-appille-oma-domain-fqdn).
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { localAccountName } from '../../utils/gaii.js';
import { actorOf } from '../../services/internet-opening/opening-door.js';
import { addDomain, setDomains, removeDomain, checkOwnDomain, type DomainFail } from '../../services/app-domains/service.js';
import { decideDomain, suspendDomain, resumeDomain } from '../../services/app-domains/operator.js';
import { appDomainsView, operatorDomainsView, domainToApi } from '../../services/app-domains/view.js';
import { taskTokenOk, taskWork, taskReport, type TaskResult } from '../../services/app-domains/cert-task.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';

// The bodies, bounded. The service checks what each value means (the domain's shape, the reason's length,
// a date after today) and answers with its own codes; these hold the types and the sizes.
const AddSchema = z.object({
  domain: z.string().max(INPUT_LIMITS.url),
  primary: z.boolean().optional(),
  reason: z.string().max(INPUT_LIMITS.line).optional(),
  until: z.string().max(INPUT_LIMITS.id).optional(),
}).strict();
const SetSchema = z.object({ primary: z.string().max(INPUT_LIMITS.url).optional(), others: z.enum(['redirect', 'site']).optional() }).strict();
const DecisionSchema = z.object({ decision: z.enum(['approve', 'decline']), note: z.string().max(INPUT_LIMITS.line).optional() }).strict();
const SuspendSchema = z.object({ reason: z.string().max(INPUT_LIMITS.line).optional() }).strict();
// A route that takes no body: none, or an empty object.
const EmptySchema = z.object({}).strict().optional();
const ReportSchema = z.object({
  results: z.array(z.object({
    domain: z.string().max(INPUT_LIMITS.url),
    outcome: z.enum(['issued', 'failed', 'present', 'absent', 'removed']),
    expires_at: z.string().max(INPUT_LIMITS.id).optional(),
    error: z.string().max(INPUT_LIMITS.line).optional(),
  }).strict()).max(5000),
}).strict();

export function appDomainsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const ctx = { storage, config };
  const refused = (res: Response, r: DomainFail) => res.status(r.status).json(error(config.nodeId, r.code, r.message));
  const notFound = (res: Response) => res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'App not found'));

  /** The caller acts for the app's owner (an operator only reads and removes through the admin routes). */
  async function ownerActor(req: Request, res: Response) {
    const c = callerOf(req, config.nodeId, storage);
    if (c.visitor || c.owner !== localAccountName(req.params.owner as string)) { notFound(res); return null; }
    return actorOf(c);
  }

  // The word the app's other owner views ask (the internet opening, the audit log).
  router.get('/v1/apps/:owner/:filename/domains', requireAuth(), requireScope('app:write'), async (req, res) => {
    const c = callerOf(req, config.nodeId, storage);
    const owner = localAccountName(req.params.owner as string);
    const operator = await c.operator();
    if (c.visitor || (c.owner !== owner && !operator)) { notFound(res); return; }
    const view = await appDomainsView(ctx, owner, req.params.filename as string, operator);
    if (!view) { notFound(res); return; }
    res.json(success(config.nodeId, view));
  });

  router.post('/v1/apps/:owner/:filename/domains', requireAuth(), requireScope('app:write'), validateBody(AddSchema, config.nodeId), async (req, res) => {
    const actor = await ownerActor(req, res);
    if (!actor) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const r = await addDomain(ctx, actor, { filename: req.params.filename as string, domain: body.domain, primary: body.primary, reason: body.reason, until: body.until });
    if (!r.ok) { refused(res, r); return; }
    res.status(r.data.outcome === 'added' ? 201 : 202).json(success(config.nodeId, { outcome: r.data.outcome, domain: domainToApi(config, r.data.domain) }));
  });

  router.patch('/v1/apps/:owner/:filename/domains', requireAuth(), requireScope('app:write'), validateBody(SetSchema, config.nodeId), async (req, res) => {
    const actor = await ownerActor(req, res);
    if (!actor) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const r = await setDomains(ctx, actor, { filename: req.params.filename as string, primary: body.primary, others: body.others });
    if (!r.ok) { refused(res, r); return; }
    res.json(success(config.nodeId, { domains: r.data.map(d => domainToApi(config, d)) }));
  });

  router.post('/v1/apps/:owner/:filename/domains/:domain/check', requireAuth(), requireScope('app:write'), validateBody(EmptySchema, config.nodeId), async (req, res) => {
    const actor = await ownerActor(req, res);
    if (!actor) return;
    const r = await checkOwnDomain(ctx, actor, req.params.domain);
    if (!r.ok || r.data.filename !== req.params.filename) { refused(res, r.ok ? { ok: false, status: 404, code: 'NOT_FOUND', message: 'Domain not found' } : r); return; }
    res.json(success(config.nodeId, { domain: domainToApi(config, r.data) }));
  });

  router.delete('/v1/apps/:owner/:filename/domains/:domain', requireAuth(), requireScope('app:write'), async (req, res) => {
    const actor = await ownerActor(req, res);
    if (!actor) return;
    const r = await removeDomain(ctx, { ...actor, operator: false }, req.params.domain);
    if (!r.ok) { refused(res, r); return; }
    res.json(success(config.nodeId, r.data));
  });

  // ── The operators ─────────────────────────────────────────────────────────────────────────────

  const operatorActor = async (req: Request) => ({ ...(await actorOf(callerOf(req, config.nodeId, storage))), operator: true });

  router.get('/v1/admin/app-domains', requireAuth(), requireOperator(storage), async (req, res) => {
    const state = typeof req.query.state === 'string' ? req.query.state : undefined;
    res.json(success(config.nodeId, await operatorDomainsView(ctx, { state })));
  });

  router.post('/v1/admin/app-domains/:domain/decision', requireAuth(), requireOperator(storage), validateBody(DecisionSchema, config.nodeId), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const r = await decideDomain(ctx, await operatorActor(req), { domain: req.params.domain, decision: body.decision, note: body.note });
    if (!r.ok) { refused(res, r); return; }
    res.json(success(config.nodeId, { domain: domainToApi(config, r.data) }));
  });

  router.post('/v1/admin/app-domains/:domain/suspend', requireAuth(), requireOperator(storage), validateBody(SuspendSchema, config.nodeId), async (req, res) => {
    const r = await suspendDomain(ctx, await operatorActor(req), { domain: req.params.domain, reason: (req.body ?? {}).reason });
    if (!r.ok) { refused(res, r); return; }
    res.json(success(config.nodeId, { domain: domainToApi(config, r.data) }));
  });

  router.post('/v1/admin/app-domains/:domain/resume', requireAuth(), requireOperator(storage), validateBody(EmptySchema, config.nodeId), async (req, res) => {
    const r = await resumeDomain(ctx, await operatorActor(req), { domain: req.params.domain });
    if (!r.ok) { refused(res, r); return; }
    res.json(success(config.nodeId, { domain: domainToApi(config, r.data) }));
  });

  router.delete('/v1/admin/app-domains/:domain', requireAuth(), requireOperator(storage), async (req, res) => {
    const r = await removeDomain(ctx, await operatorActor(req), req.params.domain);
    if (!r.ok) { refused(res, r); return; }
    res.json(success(config.nodeId, r.data));
  });

  // ── The server's certificate task ─────────────────────────────────────────────────────────────

  const taskOnly = (req: Request, res: Response): boolean => {
    res.setHeader('Cache-Control', 'no-store');
    if (taskTokenOk(config, req.get('authorization'))) return true;
    res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Not found'));
    return false;
  };

  /** The task's token, checked before anything else is read; without it the route does not exist. */
  const taskGate = (req: Request, res: Response, next: NextFunction) => { if (taskOnly(req, res)) next(); };

  router.get('/v1/app-domains/task', taskGate, async (_req, res) => {
    res.json(success(config.nodeId, await taskWork(ctx)));
  });

  router.post('/v1/app-domains/task', taskGate, validateBody(ReportSchema, config.nodeId), async (req, res) => {
    const results = (req.body as { results: TaskResult[] }).results;
    res.json(success(config.nodeId, { applied: await taskReport(ctx, results) }));
  });

  return router;
}
