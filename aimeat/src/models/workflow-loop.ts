/**
 * @file src/models/workflow-loop.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow loop: a block of steps that runs again, either a set number of rounds (`for`)
 *   or while a condition holds (`while`), always under a round limit of at most LOOP_MAX_ROUNDS. The
 *   steps' `after` dependencies stay acyclic; a loop is its own structure, never a jump to a step. The
 *   block is every step reachable from `first` along the `after` edges from which `last` is reachable,
 *   both included (services/workflow/internal/loop-validation.ts). Workflow pipelines plan, section 5.2, landing L3.
 * @structure LOOP_MAX_ROUNDS · LOOP_ID_RE · WorkflowLoop · WorkflowLoopSchema · WorkflowRunLoop · loopRoundVar
 * @usage import { WorkflowLoopSchema, type WorkflowLoop } from './workflow-loop.js';
 * @version-history
 *   v1.2.0 -- 2026-12-08 -- WorkflowRunLoop.asking (the limit, or no progress) and .prints, each paid step's output
 *     fingerprint in the round that ended last, and the end reason `no-progress` (cost guards, landing L4b).
 *   v1.1.0 -- 2026-12-08 -- WorkflowRunLoop.total and the end reason `limit-reached`: no step runs more than
 *     LOOP_MAX_ROUNDS times in a run, however rounds were added (security review of L3, finding 1).
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L3).
 */
import { z } from 'zod';
import { SignalSchema, type Signal } from './workflow-signals.js';

/** The most rounds one loop may run, its extra rounds included, and the most the nested loops' limits may multiply to. */
export const LOOP_MAX_ROUNDS = 1000;

/** A loop's id: lowercase letters, digits and `_`, because the round variable `{round_<id>}` is built from it. */
export const LOOP_ID_RE = /^[a-z0-9][a-z0-9_]{0,39}$/;

/**
 * A loop over a block of steps. `max` is required for both kinds (1..LOOP_MAX_ROUNDS). A `for` loop
 * runs `count` rounds: a number, or a declared variable `{name}` whose value is read when the run starts;
 * count <= max. A `while` loop runs another round while `while` holds after the block's last step, and
 * asks the workflow's owner when it still holds at `max`. `feedback_key` names a record of feedback the
 * block's agent steps are pointed to from round 2 on, as data, templated with `{round_<id>}` of the round
 * that just ended. The save validates the rest (loop-validation.ts); the schema only bounds the shape,
 * so a missing or wrong `max` or `count` is refused there with a sentence that says what to do.
 */
export interface WorkflowLoop {
  id: string;
  kind: 'for' | 'while';
  first: string;
  last: string;
  count?: number | string;
  while?: Signal;
  max?: number;
  feedback_key?: string;
}

export const WorkflowLoopSchema = z.object({
  id: z.string().min(1).max(40).regex(LOOP_ID_RE, 'a loop id is lowercase letters, digits and _ (it names the variable {round_<id>})'),
  kind: z.enum(['for', 'while']),
  first: z.string().min(1).max(100),
  last: z.string().min(1).max(100),
  count: z.union([z.number(), z.string().max(100)]).optional(),
  while: SignalSchema.optional(),
  max: z.number().optional(),
  feedback_key: z.string().min(1).max(400).optional(),
}).strict();

/**
 * Where one loop of a run is (WorkflowRun.loops): its round (1-based), whether it runs, asks its owner at
 * its limit, or has ended and why, the count a `for` loop resolved at the start, and the rounds the owner
 * added at the limit. `held` is the state of the last step before it was put on hold for the question.
 */
export interface WorkflowRunLoop {
  round: number;
  status: 'running' | 'asking' | 'ended';
  count?: number;
  /** Rounds the owner added at the limit question; they stay when a loop around this one starts it over. */
  extra?: number;
  /** Every round this loop started in the run, across the rounds of the loops around it; never goes back. */
  total?: number;
  /** `limit-reached`: another round would have run a step more than LOOP_MAX_ROUNDS times in the run. */
  endReason?: 'count-reached' | 'condition-false' | 'accepted' | 'stopped' | 'failed' | 'limit-reached' | 'no-progress';
  held?: string;
  /** What the loop asks while `asking`: its limit, or whether to go on after a round with no progress (L4b). */
  asking?: 'limit' | 'no-progress';
  /** The output fingerprint of each paid step of the block in the round that ended last (loop-progress.ts). */
  prints?: Record<string, string | null>;
}

/** The variable that holds a loop's round in key templates. */
export const loopRoundVar = (loopId: string): string => `round_${loopId}`;
