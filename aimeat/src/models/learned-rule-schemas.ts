/**
 * @file src/models/learned-rule-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bodies the learned rule routes take (routes/learned-rules/learned-rules.ts), checked with
 *   validateBody before the service runs. The service (services/learned-rules/) keeps the exact limits
 *   and names them in its refusals; these are wider. LEARNED_RULE_ACTS and the field lists are the one
 *   list the route, the MCP tool, the CLI tool and the service read.
 * @structure LEARNED_RULE_ACTS · CHECK_RESULTS · PROPOSE_FIELDS · ACT_FIELDS · ruleCases · ruleResults ·
 *   LearnedRuleProposeBody · LearnedRuleActBody
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';

export const LEARNED_RULE_ACTS = ['approve', 'decline', 'check', 'confirm', 'remove'] as const;
export type LearnedRuleAct = typeof LEARNED_RULE_ACTS[number];

/** What happened when an AI worked by the rule: it held, it was missed, or it did not suit the case. */
export const CHECK_RESULTS = ['followed', 'missed', 'did_not_fit'] as const;
export type CheckResult = typeof CHECK_RESULTS[number];

export const PROPOSE_FIELDS = ['text', 'when', 'why', 'cases', 'matter', 'replaces', 'approve'] as const;
export const ACT_FIELDS = ['text', 'when', 'results', 'reason'] as const;

const words = () => z.string().max(20_000);
export const ruleCases = z.array(z.object({ asked: words(), wrong: words(), right: words() })).max(20);
export const ruleResults = z.array(z.object({
  case_id: z.string().max(INPUT_LIMITS.id).optional(), result: z.enum(CHECK_RESULTS), note: words().optional(),
})).min(1).max(20);

export const LearnedRuleProposeBody = z.object({
  text: words(),
  when: words().optional(),
  why: words().optional(),
  cases: ruleCases.optional(),
  matter: z.string().max(INPUT_LIMITS.id).optional(),
  replaces: z.string().max(INPUT_LIMITS.id).optional(),
  approve: z.boolean().optional(),
});

export const LearnedRuleActBody = z.object({
  action: z.enum(LEARNED_RULE_ACTS),
  text: words().optional(),
  when: words().optional(),
  results: ruleResults.optional(),
  reason: words().optional(),
});
