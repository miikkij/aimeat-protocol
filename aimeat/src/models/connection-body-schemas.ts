/**
 * @file src/models/connection-body-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The request bodies of the outbound connection routes that are checked with a schema
 *   (openapi.yaml holds the same shapes). The record types are in connection-schemas.ts.
 * @structure WaitingPostAnswerSchema
 * @usage router.post(path, ..., validateBody(WaitingPostAnswerSchema, config.nodeId), handler)
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';

/** POST /v1/connections/waiting/{id}: the answer to a waiting post, naming it as it was read. */
export const WaitingPostAnswerSchema = z.object({
  decision: z.enum(['approve', 'refuse']),
  fingerprint: z.string().min(1).max(INPUT_LIMITS.id),
});
