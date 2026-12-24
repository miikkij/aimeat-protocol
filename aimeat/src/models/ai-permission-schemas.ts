/**
 * @file src/models/ai-permission-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The input of the permission to use AI on an organism's material
 *   (services/ai-permission/service.ts), as routes/organisms/ai-permission.ts validates it.
 * @structure AiPermissionBody
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { z } from 'zod';

/** POST /v1/organisms/:id/ai-permission. "clear" reads `ws` only; the rest belong to "set". */
export const AiPermissionBody = z.strictObject({
  action: z.enum(['set', 'clear']),
  ws: z.string().max(200).nullable().optional(),
  allow: z.enum(['none', 'local', 'named', 'approved']).optional(),
  programs: z.array(z.string().max(200)).max(20).optional(),
  given_by: z.string().max(200).optional(),
  until: z.string().max(10).nullable().optional(),
  note: z.string().max(500).optional(),
});
