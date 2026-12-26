/**
 * @file src/routes/apps/compliance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the law still asks of an owner's apps, for the owner and their AI
 *   (services/app/internal/compliance-check.ts):
 *
 *   GET /v1/apps/:owner/:filename/compliance   one app's open matters and the prompt for the owner's AI
 *   GET /v1/compliance/apps                    every app of the caller's account with something open
 *
 *   Owner only, as the app's settings are; an agent needs app:write, the scope that reads an app's
 *   settings and log (routes/apps/legal.ts says why). MCP: aimeat_app_manage action compliance.
 * @structure appComplianceRouter(config, storage)
 * @usage app.use(appComplianceRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial (wish-compliance-asiat-n-kyviin-app-catalogin-listaan-ja-sovelluks).
 */
import { Router, type Request } from 'express';
import type { AimeatConfig } from '../../config-types.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { readAppComplianceOp, readOwnComplianceOp } from '../../services/app/compliance-ops.js';
import { sendAppOp } from '../app-op-answer.js';

const refOf = (req: Request) => ({ owner: String(req.params.owner ?? ''), filename: String(req.params.filename ?? '') });

export function appComplianceRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  router.get('/v1/apps/:owner/:filename/compliance', requireAuth(), requireScope('app:write'), async (req, res) =>
    sendAppOp(res, config.nodeId, await readAppComplianceOp(storage, config, req.auth!, refOf(req))));

  router.get('/v1/compliance/apps', requireAuth(), requireScope('app:write'), async (req, res) =>
    sendAppOp(res, config.nodeId, await readOwnComplianceOp(storage, config, req.auth!, {
      full: req.query.full === 'true', limit: req.query.limit, offset: req.query.offset,
    })));

  return router;
}
