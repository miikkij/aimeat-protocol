/**
 * @file src/models/workflow-fanout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Join conditions and fan-out over a list (workflow pipelines plan 5.3, landing L4).
 *   A step's `join` says how many of its `after` predecessors must produce before it starts: all of
 *   them (today's rule, the default), the first (`any`) or `count` of them; `rest` says whether the
 *   predecessors still open go on or are cancelled once it holds. A step's `for_each` runs an agent or
 *   ai step once per item of a list, read from a record or a run variable when the step is dispatched:
 *   each branch has the variables `{<as>}` (the item) and `{<as>_index}` (0-based), so its keys and its
 *   success signal are its own. `for_each.join` says how many branches must produce for the step to be
 *   green (all by default). The save checks the rest (services/workflow/internal/fanout-validation.ts); the
 *   schema only bounds the shape, so a wrong count or max is refused there with a sentence.
 * @structure FANOUT_MAX_BRANCHES · FANOUT_MAX_TASKS · BRANCH_VALUE_MAX · FANOUT_VAR_RE · WorkflowJoin ·
 *   WorkflowJoinSchema · WorkflowForEach · WorkflowForEachSchema · BranchState · WorkflowRunBranch ·
 *   SETTLED_SKIPS · branchVars · branchRunView · joinNeed
 * @usage import { WorkflowForEachSchema, branchVars } from './workflow-fanout.js';
 * @version-history
 *   v1.1.0 -- 2026-12-09 -- A sub-workflow step fans out too: a branch keeps its child run (`child`, landing L5).
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4).
 */
import { z } from 'zod';
import type { WorkflowRun, WorkflowStep } from './workflow-schemas.js';
import type { WorkflowChildRef } from './workflow-subflow.js';

/** The most branches one fan-out may have; a longer list fails the step with LIST_TOO_LONG and dispatches nothing. */
export const FANOUT_MAX_BRANCHES = 100;
/** The most branch dispatches a definition may make in one run: each fan-out's max, times its agents, times the rounds of the loops around it. */
export const FANOUT_MAX_TASKS = 10_000;
/** The most characters one item keeps as its variable; an object item is its JSON. A larger item fails the step. */
export const BRANCH_VALUE_MAX = 1000;
/** The name of a branch's variable: it is `{<as>}` and `{<as>_index}` in key templates. */
export const FANOUT_VAR_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;

/** How many of a set (a step's predecessors, or a fan-out's branches) must produce, and what happens to the rest. */
export interface WorkflowJoin {
  mode: 'all' | 'any' | 'count';
  count?: number;
  rest?: 'continue' | 'cancel';
}

export const WorkflowJoinSchema = z.object({
  mode: z.enum(['all', 'any', 'count']),
  count: z.number().optional(),
  rest: z.enum(['continue', 'cancel']).optional(),
}).strict();

/** Run the step once per item of a list. Exactly one of `from_key` and `from_var`; `path` is a dotted path into the value. */
export interface WorkflowForEach {
  from_key?: string;
  from_var?: string;
  path?: string;
  as: string;
  max: number;
  join?: WorkflowJoin;
}

export const WorkflowForEachSchema = z.object({
  from_key: z.string().min(1).max(400).optional(),
  from_var: z.string().min(1).max(80).optional(),
  path: z.string().min(1).max(200).optional(),
  as: z.string().min(1).max(40),
  max: z.number(),
  join: WorkflowJoinSchema.optional(),
}).strict();

/** Where one branch of a fan-out step is. `failed` and `timed-out` are its failures, `skipped` a branch cancelled by the step's join. */
export type BranchState = 'pending' | 'dispatched' | 'green' | 'failed' | 'timed-out' | 'skipped';

/** One branch of a fan-out step in a run (WorkflowRunStep.branches): its item, its state, its tasks and why it failed. */
export interface WorkflowRunBranch {
  index: number;
  value: string;
  state: BranchState;
  taskIds?: string[];
  startedAt?: string;
  endedAt?: string;
  failure?: { code: string; message: string; at: string };
  skipReason?: string;
  /** A sub-workflow step's branch: its child run (services/workflow/internal/engine-child.ts). */
  child?: WorkflowChildRef;
  /** The input keys the model did not get in this branch's latest answer, because their records are held; the step's own list is made of these. */
  heldInputs?: string[];
}

/**
 * Why a step was skipped when the skip is no failure: `empty-list`, a fan-out over an empty list, and
 * `join-cancelled`, a predecessor a join with `rest: cancel` no longer waited for. Such a step counts as
 * ended well: the steps after it start, and the run can end done.
 */
export const SETTLED_SKIPS = new Set(['empty-list', 'join-cancelled']);

/** A branch's own variables: the item and its index. */
export function branchVars(fe: Pick<WorkflowForEach, 'as'>, b: Pick<WorkflowRunBranch, 'index' | 'value'>): Record<string, string> {
  return { [fe.as]: b.value, [`${fe.as}_index`]: String(b.index) };
}

/** The run as one branch of a step sees it: the same record, with the branch's variables added to the run's. */
export function branchRunView(run: WorkflowRun, step: Pick<WorkflowStep, 'for_each'>, index: number): WorkflowRun {
  const fe = step.for_each;
  const b = fe ? run.steps?.[(step as WorkflowStep).id]?.branches?.find(x => x.index === index) : undefined;
  if (!fe || !b) return run;
  return { ...run, vars: { ...(run.vars ?? {}), ...branchVars(fe, b) } };
}

/** How many of `n` must produce under this join: all, one, or its count. */
export function joinNeed(join: WorkflowJoin | undefined, n: number): number {
  if (!join || join.mode === 'all') return n;
  if (join.mode === 'any') return Math.min(1, n);
  return typeof join.count === 'number' ? join.count : n;
}
