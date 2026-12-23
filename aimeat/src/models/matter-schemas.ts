/**
 * @file src/models/matter-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bodies the shared matter routes take (routes/matters/matters.ts), checked with validateBody
 *   before the handler runs: types and outer bounds. What a value means (who the other person is,
 *   whether a proposal is still the one named) is decided in services/matters/, which answers with its
 *   own codes and names the exact limit. MATTER_ACTS is the one list of actions: the route, the MCP
 *   tool and the service read it.
 * @structure MATTER_ACTS · RETURN_WHYS · MATTER_START_FIELDS · MATTER_ACT_FIELDS · matterWork ·
 *   MatterStartBody · MatterActBody
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';

export const MATTER_ACTS = ['join', 'add', 'answer', 'withdraw', 'propose', 'send', 'agree', 'return', 'task_done', 'note', 'leave'] as const;
export type MatterAct = typeof MATTER_ACTS[number];

/** Why work comes back. The person's own words are in `reason`; this groups them. */
export const RETURN_WHYS = ['no_source', 'wrong', 'unclear', 'not_asked', 'unfinished', 'other'] as const;
export type ReturnWhy = typeof RETURN_WHYS[number];

export const MATTER_START_FIELDS = ['with', 'title', 'goal', 'points', 'note', 'work', 'agree'] as const;
export const MATTER_ACT_FIELDS = [
  'points', 'text', 'kind', 'basis', 'point_id', 'summary', 'decisions', 'tasks', 'work', 'agree', 'rev', 'reason', 'why', 'task_id', 'done', 'note',
] as const;

/** Room above the service's own limits, so its refusal, which names the field and the limit, is the one read. */
const words = () => z.string().max(20_000);
export const matterPoints = z.array(z.object({
  kind: z.enum(['info', 'question']).optional(), text: words(), basis: words().optional(),
})).max(100);
export const matterTasks = z.array(z.object({ what: words(), who: z.string().max(200), due: z.string().max(40).optional() })).max(100);
/** The work itself is the one long text; its exact limit is in services/matters/work.ts. */
export const matterWork = z.object({
  text: z.string().max(60_000).optional(),
  refs: z.array(words()).max(100).optional(),
  claims: z.array(z.object({ text: words(), source: words().optional() })).max(200).optional(),
  rests_on: words().optional(),
});

export const MatterStartBody = z.object({
  with: z.string().min(1).max(200),
  title: words(),
  goal: words(),
  points: matterPoints.optional(),
  note: words().optional(),
  work: matterWork.optional(),
  agree: z.boolean().optional(),
});

export const MatterActBody = z.object({
  action: z.enum(MATTER_ACTS),
  points: matterPoints.optional(),
  text: words().optional(),
  kind: z.enum(['info', 'question']).optional(),
  basis: words().optional(),
  point_id: z.string().max(INPUT_LIMITS.id).optional(),
  summary: words().optional(),
  decisions: z.array(words()).max(100).optional(),
  tasks: matterTasks.optional(),
  work: matterWork.optional(),
  agree: z.boolean().optional(),
  rev: z.number().int().optional(),
  reason: words().optional(),
  why: z.enum(RETURN_WHYS).optional(),
  task_id: z.string().max(INPUT_LIMITS.id).optional(),
  done: z.boolean().optional(),
  note: words().optional(),
});
