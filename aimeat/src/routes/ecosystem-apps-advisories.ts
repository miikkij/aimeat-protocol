/**
 * @file src/routes/ecosystem-apps-advisories.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The advisory approval gate (B7) and delivery (B8): the owner's surface to the
 *   pending advisories a recipe with requireApproval parked, plus the approve/reject decision.
 *   Extracted from ecosystem-apps.ts by pure move to satisfy max-file-lines — the three routes and
 *   their one loader are a self-contained concern that names itself in the file it came from.
 * @structure registerEcosystemAdvisoryRoutes(router, config, storage)
 * @usage registerEcosystemAdvisoryRoutes(router, config, storage) from ecosystemAppsRouter().
 * @version-history
 *   2026-12-25 — Approve and reject take the `digest` of the text the owner read, and an approval claims the
 *     advisory before it is delivered (security review portion 54, F-4c751ec66d).
 *   v1.0.0 — 2026-08-15 — Extracted from ecosystem-apps.ts (max-file-lines), unchanged.
 */
import type { Request, Router, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { validateBody } from '../models/schemas.js';
import { INPUT_LIMITS, safeText } from '../models/input-limits.js';
import { emitChange } from '../services/event-bus.js';
import {
  deliverAdvisory, pendingPrefix, pendingAdvisoryViews, claimAdvisory, settleAdvisory, rejectAdvisory,
  type AdvisoryRefusal,
} from '../services/ecosystem/automation-advisories.js';

/** The body of an approval or a rejection. Both are taken without one, as before the digest existed. */
const AdvisoryAnswerSchema = z.object({ digest: safeText(INPUT_LIMITS.id).nullish() }).nullish();

export function registerEcosystemAdvisoryRoutes(router: Router, config: AimeatConfig, storage: Storage): void {

  // ── Advisory approval gate (B7) + delivery (B8) ──
  // When a recipe has requireApproval:true, the advisory-drain (processAutomationAdvisories) parks each
  // wisdom-agent advisory at the owner-namespace key eco.<app>.advisory.pending.<id> instead of
  // delivering it. These three routes are the owner's surface to that pending list and the approve/
  // reject decision. Approving invokes the app's `deliver-advisory` capability over the connector
  // tunnel (the exact path the schedule executor uses); rejecting drops the advisory. Both resolve the
  // pending memory record (mark decided + clean up). This reuses the existing ecosystem-apps owner
  // surface + owner-namespace memory — it is NOT a separate approval inbox.

  /** The digest of the advisory the owner read, as the list gave it. */
  const digestOf = (req: Request): string | undefined =>
    (req as Request & { validated: z.infer<typeof AdvisoryAnswerSchema> }).validated?.digest ?? undefined;
  const refused = (res: Response, r: AdvisoryRefusal) => res.status(r.status)
    .json(error(config.nodeId, r.code, r.message, undefined, r.details));

  // ── GET /v1/ecosystem-apps/:app/advisories/pending — owner lists awaiting-approval advisories ──
  router.get('/v1/ecosystem-apps/:app/advisories/pending', requireAuth(), requireRole('owner'), async (req, res) => {
    const app = req.params.app as string;
    const owner = req.auth!.owner;
    const ownerGhii = `${owner}@${config.nodeId}`;

    const record = await storage.getEcosystemAppByOwnerAndApp(owner, app);
    if (!record) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Ecosystem app "${app}" not found under owner "${owner}"`));
      return;
    }

    const items = await storage.listMemory(ownerGhii, { prefix: pendingPrefix(app) });
    const pending = pendingAdvisoryViews(items);
    res.json(success(config.nodeId, { pending, total: pending.length }));
  });

  // ── POST /v1/ecosystem-apps/:app/advisories/:id/approve — approve → deliver over the tunnel ──
  router.post('/v1/ecosystem-apps/:app/advisories/:id/approve', requireAuth(), requireRole('owner'), validateBody(AdvisoryAnswerSchema, config.nodeId), async (req, res) => {
    const app = req.params.app as string;
    const id = req.params.id as string;
    const owner = req.auth!.owner;
    const ownerGhii = `${owner}@${config.nodeId}`;

    // Claimed before the delivery: a second approval meanwhile is refused, and what is delivered is the
    // text the claim holds, which is the one the owner read.
    const claimed = await claimAdvisory(storage, ownerGhii, app, id, digestOf(req));
    if (!claimed.ok) { refused(res, claimed); return; }

    // B8 — deliver the approved advisory into the app's guidance sink over the connector tunnel.
    // deliverAdvisory answers an outcome for every failure, so the claim always ends here.
    const outcome = await deliverAdvisory(config, app, owner, claimed.record.advisory);
    await settleAdvisory(storage, ownerGhii, claimed.record, outcome.state === 'delivered');

    if (outcome.state === 'delivered') {
      res.json(success(config.nodeId, { id, app, status: 'approved', delivery: 'delivered', delivered_id: outcome.deliveredId }));
      emitChange('ecosystem-apps');
      return;
    }

    // Not delivered (offline/timeout or refusal/error): the owner DID approve, but delivery couldn't
    // complete. Keep the record pending (so a later approve retries) and surface the outcome so the
    // owner knows to retry once the app reconnects. We do NOT delete the payload here.
    const delivery = outcome.state === 'offline-retry' ? 'offline-retry' : 'failed';
    res.status(202).json(success(config.nodeId, { id, app, status: 'pending', delivery, reason: outcome.reason }, [
      { description: 'Retry approval once the app is connected', method: 'POST', url: `/v1/ecosystem-apps/${app}/advisories/${id}/approve` },
    ]));
  });

  // ── POST /v1/ecosystem-apps/:app/advisories/:id/reject — reject → drop the advisory ──
  router.post('/v1/ecosystem-apps/:app/advisories/:id/reject', requireAuth(), requireRole('owner'), validateBody(AdvisoryAnswerSchema, config.nodeId), async (req, res) => {
    const app = req.params.app as string;
    const id = req.params.id as string;
    const owner = req.auth!.owner;
    const ownerGhii = `${owner}@${config.nodeId}`;

    // Reject → no delivery. Drop the pending record entirely.
    const dropped = await rejectAdvisory(storage, ownerGhii, app, id, digestOf(req));
    if (!dropped.ok) { refused(res, dropped); return; }
    res.json(success(config.nodeId, { id, app, status: 'rejected' }));
    emitChange('ecosystem-apps');
  });
}
