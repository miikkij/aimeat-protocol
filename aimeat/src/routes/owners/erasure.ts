/**
 * @file src/routes/owners/erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/owners/:name/erasure: what deleting the account would do and how the person
 *   confirms it (services/owner/erasure-preview.ts). The delete itself is DELETE /v1/owners/:name
 *   (routes/owners.ts).
 * @structure registerOwnerErasureRoutes(router, config, storage)
 * @usage registerOwnerErasureRoutes(router, config, storage);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-poista-tilini-painike-data-wallet-sivulle-ja-mcp-ty-kaluksi).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { erasurePreviewFor } from '../../services/owner/erasure-preview.js';

export function registerOwnerErasureRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  router.get('/v1/owners/:name/erasure', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const out = await erasurePreviewFor({ storage, config }, callerOf(req, config.nodeId, storage), String(req.params.name ?? ''), req.auth!.sessionId);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, out.data));
  });
}
