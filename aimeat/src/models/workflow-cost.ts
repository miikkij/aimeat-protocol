/**
 * @file src/models/workflow-cost.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes of a workflow's cost guards for paid loops and fan-outs (workflow pipelines plan,
 *   landing L4b; decision 2026-12-08 "Maksullisten silmukoiden ja haarojen kulusuojat"). A paid step is an ai
 *   step, or a step whose checks have an `llm` leaf; a paid repetition is a loop block that holds one, or a
 *   fan-out (for_each) step that is one. The services that use these are services/workflow/internal/cost-paid.ts,
 *   cost-estimate.ts and cost-guards.ts.
 *
 *   - WorkflowCostConfirmation: what a definition carries when one paid step may run more than
 *     COST_CONFIRM_ABOVE times in a run. It repeats the worst case the node computes for the definition,
 *     so the save shows that someone saw the price.
 *   - WorkflowRunCostGuard: what a run records of its guards: the one notice at 80 % of the cap, and each
 *     raise of the cap its holder gave when the run paused at the cap.
 *   - WorkflowCostHold: the hold a step is in while the run waits at its cap for the holder's answer.
 * @structure COST_CONFIRM_ABOVE · COST_WARN_SHARE · COST_RAISE_MAX_USD · COST_CONFIRM_TOLERANCE_USD ·
 *   WorkflowCostConfirmation(+Schema) · WorkflowRunCostGuard · WorkflowCostHold
 * @usage import { WorkflowCostConfirmationSchema } from './workflow-cost.js';
 * @version-history
 *   v1.1.0 -- 2026-12-08 -- The confirmation holds its structure; ON_COST_LIMIT and ON_NO_PROGRESS, what a run does at
 *     its cap and after a round with no progress, neither waiting for a person unless the definition says `ask`
 *     (decision 2026-12-08 "Kulusuojat eivät pysäytä ajoa odottamaan ihmistä oletuksena").
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4b).
 */
import { z } from 'zod';

/** A paid step that may run more times than this in one run needs the definition's cost_confirmation. */
export const COST_CONFIRM_ABOVE = 20;
/** The share of the cap at which the run's holder is told, once per run. */
export const COST_WARN_SHARE = 0.8;
/** The most one answer may add to a run's cap, in US dollars. */
export const COST_RAISE_MAX_USD = 10_000;
/** How far the confirmed worst case may be from the one the node computes: one cent. */
export const COST_CONFIRM_TOLERANCE_USD = 0.01;

/**
 * The confirmation of a definition whose paid step may run more than COST_CONFIRM_ABOVE times. With an
 * estimate, `worst_case_usd` is the worst case the node computes now (within one cent). Without one it is
 * null, and `max_paid_calls` is the most paid calls a run may make, as the node counts them.
 */
export interface WorkflowCostConfirmation {
  worst_case_usd: number | null;
  max_paid_calls?: number;
  /**
   * The structure confirmed (cost-save.ts structureOf): the loops' limits, the branches, the paid steps and
   * their models. While it is the same, the confirmation holds, whatever past runs do to the price.
   */
  structure?: string;
}

export const WorkflowCostConfirmationSchema = z.object({
  worst_case_usd: z.number().min(0).max(1e9).nullable(),
  max_paid_calls: z.number().int().min(0).max(1e9).optional(),
  structure: z.string().max(64).regex(/^[0-9a-f]{64}$/, 'structure is the 64-character hash the refusal states').optional(),
}).strict();

/** What a run does at its cost cap: end `stopped` (the default), or pause and ask its holder. */
export const ON_COST_LIMIT = ['stop', 'ask'] as const;
/** What a loop does after a round with no progress: end and let the run go on (the default), or pause and ask. */
export const ON_NO_PROGRESS = ['exit-loop', 'ask'] as const;

/** What a run records of its cost guards (services/workflow/internal/cost-guards.ts). */
export interface WorkflowRunCostGuard {
  /** When the run's spend and holds reached 80 % of its cap and its holder was told; set once. */
  warnedAt?: string;
  /** What the holder added to this run's cap, in US dollars, in all. */
  raisedUsd?: number;
  /** Each raise: how much, who answered, when. */
  raises?: Array<{ usd: number; by: string; at: string }>;
  /** When a loop first ended for no progress and the holder was told; set once (engine-loops.ts). */
  noProgressAt?: string;
  /** The dearest call of the node's judge in this run, in US dollars: the hold of the next judge call (cost-guards.ts admitJudgeCall). */
  judgeMaxUsd?: number;
}

/**
 * The hold of a step while the run waits at its cap (WorkflowRunStep.human.cost): the state the step had,
 * the cap in force, what the run had spent, and the step's estimate when that is what did not fit.
 */
export interface WorkflowCostHold {
  held: string;
  capUsd: number;
  spentUsd: number;
  neededUsd?: number;
}
