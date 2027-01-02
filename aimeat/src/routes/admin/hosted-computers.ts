/**
 * @file src/routes/admin/hosted-computers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The computers the operator runs for the accounts, for a program that sells them:
 *
 *     GET    /v1/admin/computers                             every one, by account and order (?name, limit, cursor)
 *     GET    /v1/admin/owners/:name/computers/:ref           where one is
 *     PUT    /v1/admin/owners/:name/computers/:ref           { public_key, name?, notice? }: give the account one
 *     PUT    /v1/admin/owners/:name/computers/:ref/key       { public_key }: a new key, the old one ends
 *     DELETE /v1/admin/owners/:name/computers/:ref           the order ends
 *
 *   Each may be sent again with the same answer. Operator only, in person or an agent holding
 *   operator:admin; the admin password of the fleet's calls (admin/owner-connector.ts) opens none of these.
 *   The work is services/operator/hosted-computers.ts, which the MCP tool aimeat_admin_computers runs too.
 * @structure adminHostedComputersRouter(config, storage)
 * @usage router.use(adminHostedComputersRouter(config, storage)); in routes/admin.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 9).
 *   v1.0.1 — 2027-01-02 — The account and the reference are two named arguments. As a spread, CodeQL took the
 *     request for the config argument beside them and reported unrelated code (#2003).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import {
  NOTICE_MAX, addHostedComputer, endHostedComputer, hostedComputerView, hostedComputersPage, replaceHostedKey, type HostedAnswer,
} from '../../services/operator/hosted-computers.js';
import { operatorActor } from '../../services/operator-record/access-audit.js';
import { INSTALL_NAME_MAX } from '../../services/connect-tunnel/roster.js';
import { resolveIdentity } from '../../utils/gaii.js';

const ComputerSchema = z.object({
  public_key: z.string().min(1).max(INPUT_LIMITS.id),
  name: z.string().max(INSTALL_NAME_MAX).nullable().optional(),
  notice: z.string().max(NOTICE_MAX).nullable().optional(),
}).strict();
const KeySchema = z.object({ public_key: z.string().min(1).max(INPUT_LIMITS.id) }).strict();

const word = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

export function adminHostedComputersRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { config, storage };
  const operator = [requireAuth(), requireOperator(storage)];

  const answer = (res: Response, out: HostedAnswer): void => {
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    res.status(out.status).json(success(config.nodeId, { ...out.view, changed: out.changed, ...(out.ended ? { ended: out.ended } : {}) }));
  };
  const actor = (req: Request) => operatorActor(resolveIdentity(req.auth!, config.nodeId));
  const owner = (req: Request) => req.params.name as string;
  const ref = (req: Request) => req.params.ref as string;

  router.get('/v1/admin/computers', operator, async (req: Request, res: Response) => {
    res.json(success(config.nodeId, await hostedComputersPage(deps, {
      owner: word(req.query.name), cursor: word(req.query.cursor), limit: req.query.limit === undefined ? undefined : Number(req.query.limit),
    })));
  });

  router.get('/v1/admin/owners/:name/computers/:ref', operator, async (req: Request, res: Response) => {
    answer(res, await hostedComputerView(deps, owner(req), ref(req)));
  });

  router.put('/v1/admin/owners/:name/computers/:ref', operator, validateBody(ComputerSchema, config.nodeId), async (req: Request, res: Response) => {
    answer(res, await addHostedComputer(deps, actor(req), owner(req), ref(req), req.body as z.infer<typeof ComputerSchema>));
  });

  router.put('/v1/admin/owners/:name/computers/:ref/key', operator, validateBody(KeySchema, config.nodeId), async (req: Request, res: Response) => {
    answer(res, await replaceHostedKey(deps, actor(req), owner(req), ref(req), (req.body as z.infer<typeof KeySchema>).public_key));
  });

  router.delete('/v1/admin/owners/:name/computers/:ref', operator, async (req: Request, res: Response) => {
    answer(res, await endHostedComputer(deps, actor(req), owner(req), ref(req)));
  });

  return router;
}
