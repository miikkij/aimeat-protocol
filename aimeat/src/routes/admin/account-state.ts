/**
 * @file src/routes/admin/account-state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator reads the state of one account and keeps it read only:
 *
 *     GET /v1/admin/owners/:name/state       active, read_only, closed or deleted, and since when
 *     PUT /v1/admin/owners/:name/read-only   { on, reason? }: only reads, or writes again
 *
 *   A program that sells accounts asks here where an account is, and holds an account whose bill is not
 *   paid. Both may be sent again with the same answer. Operator only, in person or an agent holding
 *   operator:admin. The work is services/operator/account-state.ts, which the MCP tools
 *   aimeat_admin_account_state and aimeat_admin_account_read_only run too.
 * @structure adminAccountStateRouter(config, storage)
 * @usage router.use(adminAccountStateRouter(config, storage)); in routes/admin.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 7).
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { MAX_REASON, accountStateView, setAccountReadOnly, type AccountStateAnswer } from '../../services/operator/account-state.js';
import { operatorActor } from '../../services/operator-record/access-audit.js';
import { resolveIdentity } from '../../utils/gaii.js';

const ReadOnlySchema = z.object({ on: z.boolean(), reason: z.string().max(MAX_REASON).optional() }).strict();

export function adminAccountStateRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { config, storage };

  const answer = (res: Response, out: AccountStateAnswer): void => {
    if (out.ok) res.json(success(config.nodeId, { ...out.view, ...(out.changed === undefined ? {} : { changed: out.changed }) }));
    else res.status(out.status).json(error(config.nodeId, out.code, out.message));
  };

  router.get('/v1/admin/owners/:name/state', requireAuth(), requireOperator(storage), async (req, res) => {
    answer(res, await accountStateView(deps, req.params.name as string));
  });

  router.put('/v1/admin/owners/:name/read-only', requireAuth(), requireOperator(storage), validateBody(ReadOnlySchema, config.nodeId), async (req, res) => {
    const { on, reason } = req.body as z.infer<typeof ReadOnlySchema>;
    answer(res, await setAccountReadOnly(deps, operatorActor(resolveIdentity(req.auth!, config.nodeId)), req.params.name as string, { on, reason }));
  });

  return router;
}
