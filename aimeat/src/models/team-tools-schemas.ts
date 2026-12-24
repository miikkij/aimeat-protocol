/**
 * @file src/models/team-tools-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The input of the apps a team uses (services/team/tools.ts), as routes/organisms/team-tools.ts
 *   validates it.
 * @structure TeamToolsBody
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { z } from 'zod';

/** POST /v1/teams/:id/tools. `on` belongs to "everyone" and is true when left out; `note` to "add". */
export const TeamToolsBody = z.strictObject({
  action: z.enum(['add', 'remove', 'everyone']), app: z.string().min(1).max(2000),
  note: z.string().max(300).optional(), on: z.boolean().optional(),
});
