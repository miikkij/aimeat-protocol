/**
 * @file src/routes/admin/compliance-mail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The compliance report by e-mail over REST: the operator's list of addresses, a test
 *   mail, and the endpoint a reader's stop link and a mail program's unsubscribe button call.
 *
 *   The operator's four routes hold the two compliance scopes, as the report they mail does, for the
 *   operator account only (REPORT_MAIL_WORDS in services/compliance-report/report-mail.ts): the list is
 *   read with compliance:read, an address is taken off with compliance:write, and adding one or sending
 *   a test asks both, because the mail gives the report's content away. The MCP tool
 *   aimeat_compliance_snapshot asks the same words and calls the same functions.
 *
 *   THE STOP ENDPOINT has no session: a reader of the mail may have no account. Its credential is the
 *   token of the address, the kind 'report-mail-stop'. It is a POST, because mail scanners open every
 *   link, and it accepts the token in the address too, where RFC 8058's one-click request carries it.
 * @structure
 *   - GET    /v1/admin/compliance/report-mail                  — the addresses
 *   - PUT    /v1/admin/compliance/report-mail/recipients       — add an address or change one
 *   - DELETE /v1/admin/compliance/report-mail/recipients/:who  — remove one (its id or the address)
 *   - POST   /v1/admin/compliance/report-mail/test             — send one report now
 *   - POST   /v1/public/compliance-report-mail/stop            — the reader stops the mails
 * @usage app.use(adminComplianceMailRouter(config, storage));
 * @version-history
 *   v1.1.0 — 2026-12-29 — Adding an address and sending a test ask compliance:read beside compliance:write,
 *     and DELETE answers the list only to a caller that may read it (security review portion 90, C-1).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperatorPrincipal } from '../../auth/middleware.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { callerOf } from '../../middleware/caller.js';
import { success, error } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { validateBody } from '../../models/schemas.js';
import { COMPLIANCE_READ_SCOPE } from '../../utils/scope-coverage.js';
import {
  REPORT_MAIL_WORDS, reportMailView, setReportMailRecipient, stopReportMail, takeOffReportMail, testReportMail,
  type Actor, type ReportMailResult,
} from '../../services/compliance-report/report-mail.js';

const RecipientBody = z.object({
  email: z.string().max(254),
  every: z.enum(['week', 'month']).optional(),
  full: z.boolean().optional(),
  lang: z.enum(['en', 'fi', 'es']).optional(),
}).strict();
const TestBody = z.object({ who: z.string().max(254) }).strict();
/** Not strict: a mail program's one-click request sends List-Unsubscribe=One-Click and no token. */
const StopBody = z.preprocess((v) => v ?? {}, z.object({ token: z.string().max(100).optional() }));

export function adminComplianceMailRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const ctx = { storage, config };
  const canList = [requireAuth(), ...REPORT_MAIL_WORDS.list.map(w => requireOperatorPrincipal(storage, w))];
  const canSet = [requireAuth(), ...REPORT_MAIL_WORDS.set.map(w => requireOperatorPrincipal(storage, w))];
  const canTest = [requireAuth(), ...REPORT_MAIL_WORDS.test.map(w => requireOperatorPrincipal(storage, w))];
  const canRemove = [requireAuth(), ...REPORT_MAIL_WORDS.remove.map(w => requireOperatorPrincipal(storage, w))];
  const by = (req: Request): Actor => {
    const c = callerOf(req, config.nodeId, storage);
    return { operatorGhii: c.ownerGhii, principal: c.principal };
  };
  const answer = <T>(res: Response, r: ReportMailResult<T>): void => {
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message)); return; }
    res.json(success(config.nodeId, r.data));
  };

  router.get('/v1/admin/compliance/report-mail', ...canList, async (_req, res) => {
    res.json(success(config.nodeId, await reportMailView(ctx), [
      { description: 'Add an address, or change how often it gets the report', method: 'PUT', url: '/v1/admin/compliance/report-mail/recipients' },
      { description: 'The report itself', method: 'GET', url: '/v1/admin/compliance/report' },
    ]));
  });

  router.put('/v1/admin/compliance/report-mail/recipients', ...canSet, validateBody(RecipientBody, config.nodeId), async (req, res) => {
    answer(res, await setReportMailRecipient(ctx, by(req), req.body as z.infer<typeof RecipientBody>));
  });

  router.delete('/v1/admin/compliance/report-mail/recipients/:who', ...canRemove, async (req, res) => {
    const readsList = await callerOf(req, config.nodeId, storage).operator(COMPLIANCE_READ_SCOPE);
    answer(res, await takeOffReportMail(ctx, by(req), req.params.who as string, readsList));
  });

  router.post('/v1/admin/compliance/report-mail/test', ...canTest, validateBody(TestBody, config.nodeId), async (req, res) => {
    answer(res, await testReportMail(ctx, by(req), (req.body as z.infer<typeof TestBody>).who));
  });

  router.post('/v1/public/compliance-report-mail/stop', rateLimit({ windowMs: 60_000, max: 30, keyBy: 'ip' }),
    validateBody(StopBody, config.nodeId), acceptCredential('report-mail-stop', { storage, config }), async (req, res) => {
      res.json(success(config.nodeId, await stopReportMail(ctx, credentialOf(req, 'report-mail-stop').id)));
    });

  return router;
}
