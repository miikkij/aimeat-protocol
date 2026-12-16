/**
 * @file src/routes/apps/move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/apps/:owner/:filename/move { to }: the app's own addresses forward for good
 *   to another of its owner's apps, and the app is deleted. The work, the who-may test and the audit
 *   rows are in services/app/move-ops.ts, which aimeat_app_manage { action: "move" } calls too.
 * @structure registerMoveRoutes(router, config, storage)
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (wish-move-an-app-to-a-new-address-and-a-demo-server-s-privacy-lin).
 */
import type { Router, Request } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { z } from 'zod';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { moveAppFor } from '../../services/app/move-ops.js';
import { sendAppOp } from '../app-op-answer.js';

/** The app the addresses forward to; that it is the caller's own published app is the service's. */
const MoveSchema = z.object({
    to: z.string().min(1).max(INPUT_LIMITS.name),
});

/** The app this request names: `:owner` (`me` for the caller's own) and `:filename`. */
const refOf = (req: Request) => ({ owner: String(req.params.owner ?? ''), filename: String(req.params.filename ?? '') });

export function registerMoveRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
    // app:manage, the word an app's delete asks: a move deletes the app it moves.
    router.post('/v1/apps/:owner/:filename/move', requireAuth(), requireScope('app:manage'), validateBody(MoveSchema, config.nodeId), async (req, res) =>
        sendAppOp(res, config.nodeId, await moveAppFor(storage, config, req.auth!, refOf(req), req.body)));
}
