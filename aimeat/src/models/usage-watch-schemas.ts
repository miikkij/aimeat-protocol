/**
 * @file usage-watch-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bodies of the usage watch's writing REST routes (routes/admin/usage-watch*.ts),
 *   checked with validateBody before a handler reads them: a decision on a finding, the demo profile,
 *   a Sigma rule to import, a step to take, a decision on a step, and a person's review request. Each
 *   string is bounded by models/input-limits.ts; what a value means (a kind the watch knows, an
 *   operator's account) is still checked by the service, which the MCP tools call too.
 * @structure FindingDecisionBody · ProfileBody · RuleImportBody · TakeStepBody · StepDecisionBody · ReviewBody
 * @usage router.post(path, requireAuth(), requireOperator(storage), validateBody(TakeStepBody, config.nodeId), handler)
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';

const line = z.string().max(INPUT_LIMITS.line);
const id = z.string().max(INPUT_LIMITS.id);

export const FindingDecisionBody = z.object({
  decision: z.enum(['correct', 'confirm', 'dismiss']),
  class: z.enum(['attack', 'malicious', 'suspicious', 'harmless']).optional(),
  note: line.optional(),
});

export const ProfileBody = z.object({ profile: z.literal('demo') });

export const RuleImportBody = z.object({
  sigma: z.string().min(1).max(INPUT_LIMITS.text),
  save: z.boolean().optional(),
});

export const TakeStepBody = z.object({
  kind: z.enum(['mark', 'slow', 'block_action', 'block_source', 'stop_agent', 'suspend']),
  target: z.object({ source: line.optional(), account: id.optional(), actor: id.optional(), act: line.optional() }),
  reason: z.string().min(1).max(INPUT_LIMITS.line),
  hours: z.number().int().min(0).max(720).optional(),
  delay_ms: z.number().int().min(100).max(30_000).optional(),
  defer_hours: z.number().int().min(0).max(168).optional(),
  finding: id.optional(),
  external: z.boolean().optional(),
});

export const StepDecisionBody = z.object({
  decision: z.enum(['approve', 'decline', 'lift', 'answer']),
  defer_hours: z.number().int().min(0).max(168).optional(),
  answer: line.optional(),
});

export const ReviewBody = z.object({ note: z.string().min(1).max(INPUT_LIMITS.line) });
