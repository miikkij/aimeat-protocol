/**
 * @file src/routes/organisms/ai-permission.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission to use AI on an organism's material. Both handlers call
 *   services/ai-permission/service.ts, the functions the MCP tool aimeat_ai_permission calls.
 *
 *   GET  /v1/organisms/:id/ai-permission — what is written down, and what it lets the caller's AI read. organism:read.
 *   POST /v1/organisms/:id/ai-permission — a manager writes a permission down, or takes one away. organism:write.
 * @structure aiPermissionRouter
 * @usage app.use(aiPermissionRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-asiakkaan-lupa-ohjaa-teko-ly).
 */
import { Router, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { AiPermissionBody } from '../../models/ai-permission-schemas.js';
import { clearPermission, readPermission, setPermission } from '../../services/ai-permission/service.js';
import { answeringProposal } from '../../services/team/proposals.js';

export function aiPermissionRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  const send = async (res: Response, run: () => Promise<object>): Promise<void> => {
    const r = await answeringProposal(run);
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message)); return; }
    res.json(success(config.nodeId, r.data));
  };

  router.get('/v1/organisms/:id/ai-permission', requireAuth(), requireScope('organism:read'), async (req, res) => {
    await send(res, () => readPermission(deps, callerOf(req, config.nodeId, storage), req.params.id as string));
  });

  router.post('/v1/organisms/:id/ai-permission', requireAuth(), requireScope('organism:write'), validateBody(AiPermissionBody, config.nodeId), async (req, res) => {
    const [caller, org] = [callerOf(req, config.nodeId, storage), req.params.id as string];
    await send(res, () => (req.body?.action === 'clear' ? clearPermission(deps, caller, org, req.body) : setPermission(deps, caller, org, req.body ?? {})));
  });

  return router;
}
