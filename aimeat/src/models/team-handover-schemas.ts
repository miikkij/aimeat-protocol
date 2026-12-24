/**
 * @file src/models/team-handover-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The input of work that goes from one team to another (services/team/handovers.ts), as the
 *   REST routes of routes/organisms/team-handovers.ts validate it.
 * @structure HANDOVER_CHECK_STATES · HandoverChecks · TeamIntakeBody · TeamHandoverSendBody · TeamHandoverActBody
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';

export const HANDOVER_CHECK_STATES = ['met', 'missing', 'not_needed'] as const;
export type HandoverCheckState = typeof HANDOVER_CHECK_STATES[number];

const id = z.string().min(1).max(INPUT_LIMITS.id);

/** An answer to one term of the receiving team: its state, and what the answer rests on. */
export const HandoverChecks = z.array(z.strictObject({ term: id, state: z.enum(HANDOVER_CHECK_STATES), basis: z.string().max(500).optional() })).max(20);

/** POST /v1/teams/:id/handovers/intake. A field left out keeps its value. */
export const TeamIntakeBody = z.strictObject({
  on: z.boolean(), takes: z.string().max(500).optional(), terms: z.array(z.string().max(300)).max(20).optional(), receivers: z.array(id).max(20).optional(),
});

/** POST /v1/teams/:id/handovers. `id` sends a returned work again; `item` sends an open matter of the team. */
export const TeamHandoverSendBody = z.strictObject({
  to: z.string().min(1).max(2000).optional(), id: id.optional(), item: id.optional(), title: z.string().max(200).optional(),
  text: z.string().max(8000).optional(), refs: z.array(z.string().max(500)).max(10).optional(), checks: HandoverChecks,
});

/** POST /v1/teams/:id/handovers/:handover */
export const TeamHandoverActBody = z.strictObject({
  action: z.enum(['withdraw', 'take', 'return', 'done']), who: id.optional(), reason: z.string().max(1000).optional(),
  answer: z.string().max(2000).optional(), checks: HandoverChecks.optional(),
});
