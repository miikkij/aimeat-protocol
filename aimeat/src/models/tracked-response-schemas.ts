/**
 * @file src/models/tracked-response-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bodies of the tracked-response requests, each field in its own type and size. An
 *   optional field may be null, which the clients send for a field a person left empty. openapi.yaml
 *   states the same limits.
 * @structure TrackedResponseCreateSchema · TrackedResponseClassifySchema · TrackedResponseFillSchema ·
 *   TrackedResponseRepliedSchema
 * @usage const parsed = TrackedResponseCreateSchema.safeParse(req.body ?? {});
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-2).
 */
import { z } from 'zod';
import { boundedJson, boundedText, requiredText, safeText, INPUT_LIMITS } from './input-limits.js';
import { MESSAGE_BODY_MAX } from './message-schemas.js';

const text = (max: number) => safeText(max).nullish();

/** POST /v1/tracked-responses */
export const TrackedResponseCreateSchema = z.object({
  message_id: requiredText(INPUT_LIMITS.id),
  title: text(INPUT_LIMITS.title),
  tier: text(INPUT_LIMITS.name),
  watch: z.object({
    key: requiredText(INPUT_LIMITS.key),
    condition: z.object({
      field: requiredText(INPUT_LIMITS.id),
      equals: boundedJson(z.unknown()),
    }).refine(c => c.equals !== undefined, { message: 'equals is required', path: ['equals'] }),
  }),
  references: boundedJson(z.record(z.string(), z.unknown())).nullish(),
  response: z.object({
    /** `auto` sends; any other word drafts, as it always has. */
    mode: text(INPUT_LIMITS.name),
    template: boundedText(INPUT_LIMITS.text).nullish(),
    inject: z.object({ from: text(INPUT_LIMITS.id), field: text(INPUT_LIMITS.id) }).nullish(),
  }).nullish(),
});

/** POST /v1/tracked-responses/classify */
export const TrackedResponseClassifySchema = z.object({
  text: boundedText(MESSAGE_BODY_MAX).refine(s => s.trim().length > 0, { message: 'is required' }),
});

/** POST /v1/tracked-responses/fill */
export const TrackedResponseFillSchema = z.object({
  organism_id: requiredText(INPUT_LIMITS.id),
  ws: requiredText(INPUT_LIMITS.id),
  namespace: requiredText(INPUT_LIMITS.id),
  record_id: requiredText(INPUT_LIMITS.id),
  message: boundedText(MESSAGE_BODY_MAX).min(1),
  title: boundedText(INPUT_LIMITS.title).nullish(),
  content: boundedText(INPUT_LIMITS.text).nullish(),
});

/** POST /v1/tracked-responses/{id}/replied */
export const TrackedResponseRepliedSchema = z.object({ sent_message_id: text(INPUT_LIMITS.id) });
