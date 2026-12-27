/**
 * @file src/routes/admin/account-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator reads and sets the limits of one account:
 *
 *     GET /v1/admin/owners/:name/limits   every limit: the node's number, the account's own, the one in force
 *     PUT /v1/admin/owners/:name/limits   a number gives the account its own, null gives the node's back
 *
 *   A program that sells accounts sets here what the account bought. Operator only, in person or an agent
 *   holding operator:admin. The work is services/operator/account-limits.ts, which the MCP tools
 *   aimeat_admin_account_limits and aimeat_admin_account_limits_set run too.
 * @structure adminAccountLimitsRouter(config, storage)
 * @usage router.use(adminAccountLimitsRouter(config, storage)); in routes/admin.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 6).
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { accountLimitsView, setAccountLimits, type AccountLimitsAnswer } from '../../services/operator/account-limits.js';
import { operatorActor } from '../../services/operator-record/access-audit.js';
import { resolveIdentity } from '../../utils/gaii.js';

/** Which limit takes what is asked in the service, which answers with the limit's own words. */
const AccountLimitsSchema = z.object({ limits: z.record(z.string().max(40), z.number().nullable()) }).strict();

export function adminAccountLimitsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { config, storage };

  const answer = (res: Response, out: AccountLimitsAnswer): void => {
    if (out.ok) res.json(success(config.nodeId, out.view));
    else res.status(out.status).json(error(config.nodeId, out.code, out.message));
  };

  router.get('/v1/admin/owners/:name/limits', requireAuth(), requireOperator(storage), async (req, res) => {
    answer(res, await accountLimitsView(deps, req.params.name as string));
  });

  router.put('/v1/admin/owners/:name/limits', requireAuth(), requireOperator(storage), validateBody(AccountLimitsSchema, config.nodeId), async (req, res) => {
    const { limits } = req.body as { limits: Record<string, unknown> };
    answer(res, await setAccountLimits(deps, operatorActor(resolveIdentity(req.auth!, config.nodeId)), req.params.name as string, limits));
  });

  return router;
}
