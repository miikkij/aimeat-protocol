/**
 * @file src/routes/moderation/moderation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The moderator's work on content, and a report from somebody without an account.
 *
 *   GET  /v1/moderation/content        one piece of content, with the reports on it
 *   GET  /v1/moderation/content/file   its bytes, always as a download
 *   POST /v1/moderation/decisions      hide it, show it again, or delete it
 *   POST /v1/reports                   a report without an account (moderation.public_reports)
 *
 *   The three first are for an operator or a moderator (requireModerator). What each may open and decide is
 *   services/content-review/decide.ts, which the tools aimeat_admin_content and aimeat_admin_content_decide run too.
 * @structure moderationRouter(config, storage)
 * @usage app.use(moderationRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, rows 6 and 7).
 */
import { Router, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth } from '../../auth/middleware.js';
import { requireModerator } from '../../auth/operator-gate.js';
import { closeMcpSessionsForGaii } from '../../mcp/session-registry.js';
import { success, error } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { singleQuery } from '../../middleware/single-query.js';
import { ContentDecisionSchema, PublicReportSchema, type ContentDecisionInput, type PublicReportInput } from '../../models/moderation-schemas.js';
import { validateBody } from '../../models/schemas.js';
import { decideContent, readContent, readContentBytes } from '../../services/content-review/decide.js';
import { receivePublicReport } from '../../services/moderation/public-report.js';
import type { Refusal } from '../../services/moderation/review.js';
import { attachmentDisposition } from '../../utils/file-download-headers.js';

export function moderationRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config, closeMcpSessions: closeMcpSessionsForGaii };
  const refuse = (res: Response, r: Refusal): void => { res.status(r.status).json(error(config.nodeId, r.code, r.message, undefined, r.details)); };
  const asked = [requireAuth(), requireModerator(storage), singleQuery(config.nodeId, 'type', 'id')];

  router.get('/v1/moderation/content', ...asked, async (req, res) => {
    const out = await readContent(deps, req.auth!, req.query.type, req.query.id);
    if (!out.ok) { refuse(res, out); return; }
    res.set('Cache-Control', 'no-store').json(success(config.nodeId, out.item, [
      { description: 'Decide about it: act hide, show or delete, with a reason', method: 'POST', url: '/v1/moderation/decisions' },
    ]));
  });

  router.get('/v1/moderation/content/file', ...asked, async (req, res) => {
    const out = await readContentBytes(deps, req.auth!, req.query.type, req.query.id);
    if (!out.ok) { refuse(res, out); return; }
    // Reported content is never a page on this origin: always a download, with a type no browser runs.
    res.set({
      'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': attachmentDisposition(out.bytes.filename),
    });
    res.send(out.bytes.data);
  });

  router.post('/v1/moderation/decisions', requireAuth(), requireModerator(storage), validateBody(ContentDecisionSchema, config.nodeId), async (req, res) => {
    const { type, id, act, reason, category } = req.body as ContentDecisionInput;
    const out = await decideContent(deps, req.auth!, { type, id, act, reason, category });
    if (!out.ok) { refuse(res, out); return; }
    res.json(success(config.nodeId, { ...out, ok: undefined }, [{ description: 'The reports and the decisions', method: 'GET', url: '/v1/flags' }]));
  });

  // No account: the page /v1/report and any program send here. One network address sends ten an hour.
  router.post('/v1/reports', rateLimit({ windowMs: 3_600_000, max: 10, keyBy: 'ip' }), validateBody(PublicReportSchema, config.nodeId), async (req, res) => {
    const { url, type, id, reason, description } = req.body as PublicReportInput;
    const out = await receivePublicReport({ storage, config }, { url, type, id, reason, description });
    if (!out.ok) { refuse(res, out); return; }
    res.status(201).json(success(config.nodeId, {
      received: true, reference: out.reference,
      message: 'Thank you. The people who run this server read the report and decide.',
    }));
  });

  return router;
}
