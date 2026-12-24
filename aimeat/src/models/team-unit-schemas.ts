/**
 * @file src/models/team-unit-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The input of the link between a team and its unit (services/team/unit-links.ts and
 *   unit-acts.ts), as the REST routes of routes/organisms/team-unit.ts validate it.
 * @structure TeamUnitAskBody · TeamUnitSharesBody · TeamUnitAnswerBody · TeamUnitBlockerBody ·
 *   TeamUnitForTeamsBody · TeamUnitDecisionBody
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';

const id = z.string().min(1).max(INPUT_LIMITS.id);

/** POST /v1/teams/:id/unit. `unit` is the unit's organism_id or the address of its page. */
export const TeamUnitAskBody = z.strictObject({ unit: z.string().min(1).max(2000), blockers: z.boolean().optional(), decisions: z.boolean().optional() });

/** POST /v1/teams/:id/unit/shares */
export const TeamUnitSharesBody = z.strictObject({ blockers: z.boolean().optional(), decisions: z.boolean().optional() });

/** POST /v1/teams/:id/unit/teams/:team */
export const TeamUnitAnswerBody = z.strictObject({ accept: z.boolean(), reason: z.string().max(300).optional() });

/** POST /v1/teams/:id/unit/blockers */
export const TeamUnitBlockerBody = z.strictObject({ team: id, item: id, who: id.optional(), note: z.string().max(2000).optional(), answer: z.string().max(2000).optional() });

/** POST /v1/teams/:id/unit/for-teams */
export const TeamUnitForTeamsBody = z.strictObject({ decision: id, on: z.boolean() });

/** POST /v1/teams/:id/unit/decisions/:decision */
export const TeamUnitDecisionBody = z.strictObject({ adopt: z.boolean(), reason: z.string().max(1000).optional() });
