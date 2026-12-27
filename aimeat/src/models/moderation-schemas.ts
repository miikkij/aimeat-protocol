/**
 * @file src/models/moderation-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bodies of the moderation routes (src/routes/moderation/moderation.ts): a moderator's
 *   decision about one piece of content, and a report from somebody without an account. The schemas hold
 *   the types and the lengths; what a decision needs (a reason, a target that exists) is asked in
 *   services/content-review/decide.ts and services/moderation/public-report.ts, which the MCP tools run too.
 * @structure ContentDecisionSchema · PublicReportSchema
 * @usage router.post('/v1/reports', validateBody(PublicReportSchema, config.nodeId), handler);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import { z } from 'zod';
import { INPUT_LIMITS, boundedText, safeText } from './input-limits.js';
import { FLAG_REASONS, FLAG_TARGET_ID_MAX, FLAG_TARGET_TYPES } from './tool-input-vocabulary.js';

/** The most characters of a report's own words when nobody signed in. */
export const PUBLIC_REPORT_TEXT_MAX = 4000;

/** POST /v1/moderation/decisions */
export const ContentDecisionSchema = z.object({
    type: z.enum(FLAG_TARGET_TYPES),
    id: boundedText(FLAG_TARGET_ID_MAX).min(1),
    act: z.enum(['hide', 'show', 'delete']),
    reason: safeText(INPUT_LIMITS.line).optional(),
    category: z.enum(FLAG_REASONS).optional(),
});
export type ContentDecisionInput = z.infer<typeof ContentDecisionSchema>;

/** POST /v1/reports */
export const PublicReportSchema = z.object({
    url: boundedText(FLAG_TARGET_ID_MAX).optional(),
    type: z.enum(FLAG_TARGET_TYPES).optional(),
    id: boundedText(FLAG_TARGET_ID_MAX).optional(),
    reason: z.enum(FLAG_REASONS),
    description: safeText(PUBLIC_REPORT_TEXT_MAX).optional(),
});
export type PublicReportInput = z.infer<typeof PublicReportSchema>;
