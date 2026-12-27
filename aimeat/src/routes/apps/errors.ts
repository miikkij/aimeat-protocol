/**
 * @file src/routes/apps/errors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's uncaught page errors, counted for its owner (services/app/error-reports.ts).
 *   The report from the page (public, answered 204 whatever happens, so it tells a caller nothing),
 *   and the owner's read and clear of an app's record.
 *
 *   THE REPORT is sent by the script every served app page carries (error-report-script.ts) with
 *   sendBeacon, so it arrives as text/plain and with no credentials. It is counted only for an app that
 *   exists under an owner of this node; a forged one can at most add counts to such an app, the record
 *   is capped, and the address is rate limited per caller address. Nothing of the caller is kept but
 *   a coarse label of its browser (services/signals/browser-label.ts), counted per error.
 *
 *   THE OWNER'S SIDE reads the record of an app of the account the caller acts in: the owner and their
 *   own agents with signals:read, a clear with app:write. A session from another node has no app here.
 *
 *   MANY APPS AT ONCE (services/app/error-overview.ts): the read without a filename answers every app
 *   of the account that has errors, and GET /v1/admin/app-errors every app of the node, for the
 *   operator (requireOperator). POST /v1/admin/app-errors/review marks one app's errors as looked at
 *   (services/app/error-review.ts): the operator's list changes, the owner's does not.
 * @structure appErrorsRouter — POST /v1/signals/errors · GET /v1/apps/errors · DELETE /v1/apps/errors ·
 *   GET /v1/admin/app-errors · POST /v1/admin/app-errors/review
 * @usage router.use(appErrorsRouter(config, storage));   // mounted from routes/signals.ts
 * @version-history
 *   v1.4.0 — 2026-12-23 — POST /v1/admin/app-errors/review: the operator marks an app's errors as looked at.
 *   v1.3.0 — 2026-12-21 — The read without a filename answers every app of the account with errors;
 *     GET /v1/admin/app-errors answers every app of the node for the operator.
 *   v1.2.0 — 2026-12-21 — The report's context: the browser label from the User-Agent, the page's
 *     sign-in state (si), its failed loads (fl) and whether it was offline (off).
 *   v1.1.0 — 2026-12-20 — A report for an app whose reporter the node (AIMEAT_APP_ERRORS) or the owner
 *     (marks.errorReports) switched off records nothing; the read says whether the app collects.
 *   v1.0.0 — 2026-12-20 — Initial (wish-sovelluksen-virheet-omistajalle-node-lis-ker-yksen-jokaiseen).
 */
import express, { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config-types.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator, requireScope } from '../../auth/middleware.js';
import { NODE_LIMIT, nodeAppErrorsOverview, ownerAppErrorsOverview } from '../../services/app/error-overview.js';
import { reviewAppErrors } from '../../services/app/error-review.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { logger } from '../../utils/logger.js';
import { resolveAppFilename } from '../../services/app-record/app-ref.js';
import { cleanContext, cleanReport, ownAppErrors, recordAppError } from '../../services/app/error-reports.js';
import { browserLabel } from '../../services/signals/browser-label.js';
import { servedErrorReportsOn } from '../../services/app-record/error-report-script.js';
import { localAccountName } from '../../utils/gaii.js';

/** What the script sends; every field is cut again by cleanReport. */
const ReportSchema = z.object({
  o: z.string().min(3).max(200),
  a: z.string().min(1).max(200),
  k: z.enum(['error', 'rejection']).optional(),
  m: z.string().max(2000),
  s: z.string().max(1000).optional(),
  l: z.number().int().nullable().optional(),
  c: z.number().int().nullable().optional(),
  st: z.string().max(6000).optional(),
  /** The page's sign-in: 0 none, 1 signed in, 2 the app's owner; absent from a page served before 2026-12-21. */
  si: z.number().int().min(-1).max(2).optional(),
  /** The scripts and stylesheets that had failed to load, with the HTTP status where the browser knew it. */
  fl: z.array(z.object({ u: z.string().max(1000), s: z.number().int().nullable().optional() })).max(10).optional(),
  /** 1 when the browser said it was offline. */
  off: z.number().int().min(0).max(1).optional(),
});

/** The operator's mark: whose app, and the newest `last_seen` they had in front of them. */
const ReviewSchema = z.object({
  owner: z.string().trim().min(1).max(200),
  app: z.string().trim().min(1).max(200),
  until: z.string().max(40).optional(),
});

export function appErrorsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // ── The report (public) ─────────────────────────────────────────────────────────────────────
  router.post('/v1/signals/errors',
    rateLimit({ windowMs: 60_000, max: 30, keyBy: 'ip' }),
    express.text({ type: 'text/plain', limit: '16kb' }),
    async (req, res) => {
      res.status(204).end();
      try {
        let body: unknown = req.body;
        if (typeof body === 'string') {
          try { body = JSON.parse(body); } catch (e) {
            logger.debug('app-errors: a report body was not JSON', { error: String(e) });
            return;
          }
        }
        const parsed = ReportSchema.safeParse(body);
        if (!parsed.success) return;
        const b = parsed.data;
        // The owner as the script wrote it, which is this node's GHII; anything else is not ours.
        if (!b.o.endsWith(`@${config.nodeId}`)) return;
        const app = await storage.getApp(b.o, b.a);
        // An app the node or its owner switched the reporter off for records nothing, also from a
        // page loaded before the switch or a report sent by hand.
        if (!app || !servedErrorReportsOn(config, app.manifest)) return;
        const report = cleanReport(b);
        if (!report) return;
        // The browser as a coarse label; the User-Agent itself is not kept.
        const context = cleanContext(b, browserLabel(req.get('user-agent')));
        await recordAppError({ storage, config }, { ownerGhii: b.o, filename: b.a, version: app.versionNumber, report, context });
      } catch (e) {
        logger.warn('app-errors: a report could not be counted', { error: String(e) });
      }
    });

  // ── The owner's side ────────────────────────────────────────────────────────────────────────

  /**
   * The read or clear of one of the caller's own apps, answered as the MCP tool answers it (both call
   * ownAppErrors). The account is the one the caller acts in; a filename never names another.
   */
  async function own(req: Request, res: Response, action: 'read' | 'clear'): Promise<void> {
    const caller = callerOf(req, config.nodeId, storage);
    if (caller.visitor) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'A session from another node has no app here.'));
      return;
    }
    const filename = req.query.filename;
    // No app named on a read: every app of the account that has errors (error-overview.ts).
    if (action === 'read' && (filename === undefined || filename === '')) {
      res.json(success(config.nodeId, await ownerAppErrorsOverview(storage, config, caller.ownerGhii)));
      return;
    }
    if (typeof filename !== 'string' || !filename.trim() || filename.length > 200) {
      res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'Name the app: filename for one of your own apps'));
      return;
    }
    // `shop` names `shop.html` (services/app-record/app-ref.ts).
    const file = await resolveAppFilename(storage, { ownerName: localAccountName(caller.ownerGhii) }, filename.trim());
    const out = await ownAppErrors(storage, caller.ownerGhii, file, action, config);
    if ('refusal' in out) {
      res.status(404).json(error(config.nodeId, out.refusal.code, out.refusal.message));
      return;
    }
    res.json(success(config.nodeId, out.answer, action === 'read' ? [
      { description: 'Empty the list once the errors are fixed', method: 'DELETE', url: `/v1/apps/errors?${new URLSearchParams({ filename: file })}` },
    ] : []));
  }

  /** GET /v1/apps/errors?filename=shop.html — the app's counted errors, the most recent first; without filename, every app of the account that has errors. */
  router.get('/v1/apps/errors', requireAuth(), requireScope('signals:read'), (req: Request, res: Response) => own(req, res, 'read'));

  /** GET /v1/admin/app-errors?limit=200 — every app of the node that has errors, for the operator. */
  router.get('/v1/admin/app-errors', requireAuth(), requireOperator(storage), async (req: Request, res: Response) => {
    const raw = Number(req.query.limit);
    const limit = Number.isFinite(raw) && raw > 0 ? raw : NODE_LIMIT;
    res.json(success(config.nodeId, await nodeAppErrorsOverview(storage, config, limit)));
  });

  /** POST /v1/admin/app-errors/review { owner, app, until? } — the operator has looked at the app's errors. */
  router.post('/v1/admin/app-errors/review', requireAuth(), requireOperator(storage), async (req: Request, res: Response) => {
    const parsed = ReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'Name the app: owner and app as the list gives them, and until (its last_seen)'));
      return;
    }
    const out = await reviewAppErrors(storage, config, parsed.data);
    if ('refusal' in out) {
      res.status(out.refusal.status).json(error(config.nodeId, out.refusal.code, out.refusal.message));
      return;
    }
    res.json(success(config.nodeId, out.answer));
  });

  /** DELETE /v1/apps/errors?filename=shop.html — empty the app's list once its errors are fixed. */
  router.delete('/v1/apps/errors', requireAuth(), requireScope('app:write'), (req: Request, res: Response) => own(req, res, 'clear'));

  return router;
}
