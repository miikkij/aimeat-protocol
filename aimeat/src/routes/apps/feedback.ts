/**
 * @file src/routes/apps/feedback.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The feedback people give on an app, and the author's handling of it. Registered on
 *   the app router like the roadmap.
 *
 *   Each handler is the route's gate, the body's schema and one call of services/app/feedback-ops.ts,
 *   which the MCP tools (mcp/app-feedback.ts) call too, so the who-may test, the refusals and the
 *   messages are written once.
 *
 *   SCOPES. Giving feedback is `social:write`, the word for leaving a wish on somebody's app: the
 *   people who give feedback hold no rights over the app. Handling it is `app:write`, the word every
 *   build endpoint asks. The two writing verbs of one item (PATCH, DELETE) name one guard that admits
 *   either word, because the giver withdraws with social:write and the build handles with app:write;
 *   the service asks the exact word for each act. Reading is open to anybody, who learns whether the
 *   app takes feedback; the items a caller sees depend on who they are (the service decides).
 * @structure registerFeedbackRoutes(router, config, storage) —
 *   GET /v1/apps/feedback · GET/POST .../feedback · PATCH/DELETE .../feedback/:id · POST .../feedback/:id/roadmap
 * @usage registerFeedbackRoutes(router, config, storage);
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluksen-palautekanava-k-ytt-j-tai-agentti-antaa-palautet).
 */
import type { Router, Request } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { optionalAuth, requireAnyScope, requireAuth, requireScope } from '../../auth/middleware.js';
import { validateBody } from '../../models/schemas.js';
import { safeText, INPUT_LIMITS } from '../../models/input-limits.js';
import { AiProvenanceBodyFields } from '../../tool-catalog/ai-provenance-schema.js';
import {
  readFeedbackFor, sendFeedbackFor, updateFeedbackFor, raiseFeedbackFor, withdrawFeedbackFor, myAppsFeedbackFor,
} from '../../services/app/feedback-ops.js';
import { FEEDBACK_KINDS, FEEDBACK_REPLY_MAX, FEEDBACK_STATUSES, FEEDBACK_TEXT_MAX } from '../../services/app/feedback.js';
import { sendAppOp } from '../app-op-answer.js';

/** The shape and bounds of a feedback item; the kind, the length rules per field and the caps are the service's. */
const SendSchema = z.object({
  kind: z.enum(FEEDBACK_KINDS).optional(),
  text: safeText(FEEDBACK_TEXT_MAX),
  context: z.object({
    version: z.number().int().positive().optional(),
    view: safeText(300).optional(),
    lang: safeText(20).optional(),
    browser: safeText(300).optional(),
  }).optional(),
  ...AiProvenanceBodyFields,
});

/** A status, an answer, or both, for one item. */
const UpdateSchema = z.object({
  status: z.enum(FEEDBACK_STATUSES).optional(),
  reply: safeText(FEEDBACK_REPLY_MAX).optional(),
  version: z.union([z.number().int().positive(), z.literal('next')]).optional(),
  duplicate_of: safeText(INPUT_LIMITS.id).optional(),
  ...AiProvenanceBodyFields,
});

/** The wish an item is raised into, in one sentence. */
const RaiseSchema = z.object({ what: safeText(600).optional() });

/** The app this request names: `:owner` (`me` for the caller's own) and `:filename`. */
const refOf = (req: Request) => ({ owner: String(req.params.owner ?? ''), filename: String(req.params.filename ?? '') });
const idOf = (req: Request) => String(req.params.id ?? '');

export function registerFeedbackRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  // ── GET /v1/apps/feedback — the open feedback on every app of the caller's own ──
  router.get('/v1/apps/feedback', requireAuth(), requireScope('app:write'), async (req, res) =>
    sendAppOp(res, config.nodeId, await myAppsFeedbackFor(storage, config, req.auth!, { status: req.query.status, app: req.query.app })));

  // ── GET .../feedback — whether the app takes feedback, and the items this caller may read ──
  router.get('/v1/apps/:owner/:filename/feedback', optionalAuth(), async (req, res) =>
    sendAppOp(res, config.nodeId, await readFeedbackFor(storage, config, req.auth ?? null, refOf(req), { status: req.query.status, mine: req.query.mine })));

  // ── POST .../feedback — give feedback ──
  router.post('/v1/apps/:owner/:filename/feedback', requireAuth(), requireScope('social:write'), validateBody(SendSchema, config.nodeId), async (req, res) =>
    sendAppOp(res, config.nodeId, await sendFeedbackFor(storage, config, req.auth!, refOf(req), req.body)));

  // ── PATCH .../feedback/:id — the build sets the status, answers, or both ──
  router.patch('/v1/apps/:owner/:filename/feedback/:id', requireAuth(), requireAnyScope('app:write', 'social:write'), validateBody(UpdateSchema, config.nodeId), async (req, res) =>
    sendAppOp(res, config.nodeId, await updateFeedbackFor(storage, config, req.auth!, refOf(req), idOf(req), req.body)));

  // ── POST .../feedback/:id/roadmap — the build raises the item into the app's wish list ──
  router.post('/v1/apps/:owner/:filename/feedback/:id/roadmap', requireAuth(), requireScope('app:write'), validateBody(RaiseSchema, config.nodeId), async (req, res) =>
    sendAppOp(res, config.nodeId, await raiseFeedbackFor(storage, config, req.auth!, refOf(req), idOf(req), req.body)));

  // ── DELETE .../feedback/:id — the giver withdraws their own item, or the owner removes any ──
  router.delete('/v1/apps/:owner/:filename/feedback/:id', requireAuth(), requireAnyScope('app:write', 'social:write'), async (req, res) =>
    sendAppOp(res, config.nodeId, await withdrawFeedbackFor(storage, config, req.auth!, refOf(req), idOf(req))));
}
