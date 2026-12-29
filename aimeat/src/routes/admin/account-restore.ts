/**
 * @file src/routes/admin/account-restore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator brings the content of ONE account back from a backup of the whole server:
 *
 *     GET  /v1/admin/owners/:name/restore           what the last comparison found, what the last restore did
 *     POST /v1/admin/owners/:name/restore/compare   { backup, password? }: compare the account with a backup
 *     POST /v1/admin/owners/:name/restore           { backup, password?, missing?, replace? }: bring it back
 *
 *   Both writes answer 202 and go on in the background; the GET says when they are done. All may be sent
 *   again. Operator only, in person or an agent holding operator:admin: only a backup this server made is
 *   read (services/node-backup/internal/account-read.ts), so no request brings content of its own. The work is
 *   services/node-backup/account-restore.ts, which the MCP tool aimeat_admin_account_restore runs too.
 * @structure adminAccountRestoreRouter(config, storage)
 * @usage router.use(adminAccountRestoreRouter(config, storage)); in routes/admin.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { INPUT_LIMITS, boundedText } from '../../models/input-limits.js';
import { validateBody } from '../../models/schemas.js';
import { requestLocale, validationDetails, validationFailure } from '../../models/validation-issues.js';
import { MAX_CHOSEN, RESTORE_KINDS, accountRestoreView, startAccountCheck, startAccountRestore } from '../../services/node-backup/account-restore.js';
import type { DeskAnswer } from '../../services/node-backup/desk.js';
import { operatorActor } from '../../services/operator-record/access-audit.js';
import { resolveIdentity } from '../../utils/gaii.js';

const Ids = z.array(boundedText(INPUT_LIMITS.id)).max(MAX_CHOSEN);
const CompareBody = z.object({ backup: boundedText(INPUT_LIMITS.name), password: boundedText(INPUT_LIMITS.id).optional() }).strict();
const RestoreBody = CompareBody.extend({ missing: z.union([z.enum(['all', 'none']), Ids]).optional(), replace: Ids.optional() }).strict();
const ViewQuery = z.object({
  state: z.enum(['missing', 'changed']).optional(),
  kind: z.enum(RESTORE_KINDS).optional(),
  offset: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(500).default(100),
});

export function adminAccountRestoreRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const ctx = { config, storage };
  const actorOf = (req: Request) => operatorActor(resolveIdentity(req.auth!, config.nodeId));
  const next = (name: string) => [{ description: 'Read what was found and what was done.', method: 'GET', url: `/v1/admin/owners/${encodeURIComponent(name)}/restore` }];

  const started = (res: Response, name: string, out: DeskAnswer): void => {
    if (out.ok) res.status(202).json(success(config.nodeId, { started: true, owner: name, backup: out.id }, next(name)));
    else res.status(out.status).json(error(config.nodeId, out.code, out.message));
  };

  router.get('/v1/admin/owners/:name/restore', requireAuth(), requireOperator(storage), async (req, res) => {
    const name = req.params.name as string;
    const page = ViewQuery.safeParse(req.query);
    if (!page.success) {
      const locale = requestLocale(req);
      res.status(400).json(validationFailure(config.nodeId, validationDetails(page.error.issues, req.query, locale), locale));
      return;
    }
    const view = await accountRestoreView(ctx, name, page.data);
    if (!view) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `There is no account named ${name} on this server.`)); return; }
    res.json(success(config.nodeId, view));
  });

  router.post('/v1/admin/owners/:name/restore/compare', requireAuth(), requireOperator(storage), validateBody(CompareBody, config.nodeId), async (req, res) => {
    const name = req.params.name as string;
    const { backup, password } = req.body as z.infer<typeof CompareBody>;
    started(res, name, await startAccountCheck(ctx, actorOf(req), { owner: name, backup, password }));
  });

  router.post('/v1/admin/owners/:name/restore', requireAuth(), requireOperator(storage), validateBody(RestoreBody, config.nodeId), async (req, res) => {
    const name = req.params.name as string;
    const { backup, password, missing, replace } = req.body as z.infer<typeof RestoreBody>;
    started(res, name, await startAccountRestore(ctx, actorOf(req), { owner: name, backup, password }, { missing, replace }));
  });

  return router;
}
