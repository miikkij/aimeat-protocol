/**
 * @file src/models/person-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes a home move takes from outside (federation phase 4): a person's signed
 *   log, and the agents an account export names. One home for the route (routes/identity/person-move.ts)
 *   and the tool's catalog entry (tool-catalog/definitions/account-move.ts), so both take the same.
 * @structure PersonLogSchema · KeyMoveAgentsSchema
 * @usage validateBody(z.object({ log: PersonLogSchema }), nodeId)
 * @version-history
 *   2026-12-29 — `on_hosted_computer` on an export's agent (consumer accounts phase 9).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.3).
 */
import { z } from 'zod';

/** A person's log, as a node keeps it and an export carries it (services/identity-record/person-log.ts). */
export const PersonLogSchema = z.object({
  id: z.string().max(64),
  entries: z.array(z.object({
    text: z.string().max(400_000), signature: z.string().max(512), signer: z.enum(['home', 'move']), possession: z.string().max(512).optional(),
  }).strict()).min(1).max(1000),
}).strict();

/** The agents of an account export: what a move with the move key makes again here. */
export const KeyMoveAgentsSchema = z.array(z.object({
  gaii: z.string().max(300),
  public_key: z.string().max(512),
  on_hosted_computer: z.boolean().optional(),
  default_scopes: z.array(z.string().max(120)).max(200).nullable().optional(),
  display_name: z.string().max(200).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
}).passthrough()).max(500);
