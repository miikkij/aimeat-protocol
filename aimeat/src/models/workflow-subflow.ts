/**
 * @file src/models/workflow-subflow.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A sub-workflow step (workflow pipelines plan 5.4, landing L5): a step whose work is a run
 *   of another workflow. The step names the workflow and the version it is bound to; a save that leaves
 *   the version out binds it to the version published then and says which (`version` is written into the
 *   stored definition), so a newer version of the child changes nothing until the parent is saved with
 *   it. A personal workflow calls the owner's own personal workflows; a workspace workflow calls a
 *   published workflow of its own workspace or of another workspace of the same organism (`ws`), which
 *   runs there with that workspace's rights and its doers' consent. `vars` gives the child's variables,
 *   templated with the parent's. The save checks the rest (services/workflow/internal/subflow-validation.ts).
 * @structure SUBFLOW_MAX_DEPTH · SUBFLOW_MAX_VARS · WorkflowChildAction · WorkflowChildActionSchema · WorkflowForkSchema ·
 *   WorkflowChildRef · WorkflowRunParent · WorkflowRunTreeCost · WorkflowTreeLedger · SUBFLOW_TREE_MAX ·
 *   CHILD_STARTS_PER_PASS · CHILD_ENDED
 * @usage import { WorkflowChildActionSchema, type WorkflowChildAction } from './workflow-subflow.js';
 * @version-history
 *   v1.2.0 -- 2026-12-23 -- WorkflowRunParent.lists: the records a child run's variables came from (security review
 *     portion 39, coherence C4).
 *   v1.1.0 -- 2026-12-09 -- Security review of L5: WorkflowTreeLedger (the tree's spend on its root, CAS), the tree's
 *     size limit SUBFLOW_TREE_MAX and CHILD_STARTS_PER_PASS, WorkflowRunTreeCost.heldElsewhereUsd.
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L5).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';

/** The most levels of sub-workflows under one workflow: a child, its child, and so on. A sixth level is refused at save. */
export const SUBFLOW_MAX_DEPTH = 5;
/** The most variables a sub-workflow step hands its child. */
export const SUBFLOW_MAX_VARS = 30;

/**
 * Run another workflow as this step. `workflow` is its id: the owner's own workflow, or for a workspace
 * workflow the id in its workspace. `version` binds the step to that version; absent at save, the save
 * writes the version published then. `ws` (a workspace workflow only) names another workspace of the
 * same organism; absent, the parent's own. `organism`, when given, must be the parent's own organism.
 */
export interface WorkflowChildAction {
  kind: 'workflow';
  workflow: string;
  version?: number;
  ws?: string;
  organism?: string;
  vars?: Record<string, string>;
}

const ID_PART = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;

export const WorkflowChildActionSchema = z.object({
  kind: z.literal('workflow'),
  workflow: z.string().min(1).max(100),
  version: z.number().int().min(1).optional(),
  ws: z.string().max(INPUT_LIMITS.id).regex(ID_PART, 'ws is a workspace id').optional(),
  organism: z.string().max(INPUT_LIMITS.id).regex(ID_PART, 'organism is an organism id').optional(),
  vars: z.record(z.string().min(1).max(80).regex(/^[a-zA-Z0-9_]+$/, 'a variable name is [a-zA-Z0-9_]'), z.string().max(1000))
    .refine(v => Object.keys(v).length <= SUBFLOW_MAX_VARS, `a sub-workflow step hands at most ${SUBFLOW_MAX_VARS} variables`).optional(),
}).strict();

/** The body of POST /v1/workflows/:id/fork: the id of the copy, and the version to copy (the current one when absent). */
export const WorkflowForkSchema = z.object({
  new_id: z.string().min(1).max(100),
  version: z.number().int().min(1).optional(),
});

/** A child run a sub-workflow step started: where it is held, what it runs, and how it ended once the parent knows. */
export interface WorkflowChildRef {
  runId: string;
  /** The member whose engine keyspace holds the child run, and the id the engine knows the child by. */
  holderGhii: string;
  workflowId: string;
  /** The workflow as the step names it, and the version it runs. */
  workflow: string;
  version: number;
  organism?: string;
  ws?: string;
  /** The step's attempt the child was started for (run-cost.ts callIdOf). */
  call: number;
  startedAt: string;
  /** Set when the parent learned the child ended: its status, and when. */
  status?: string;
  endedAt?: string;
  /** Set when no child run started (runId empty): why, which the step's failure then says. */
  failure?: { code: string; message: string };
}

/** On a child run: the run and step that started it, and the root of its tree, whose cost cap covers the tree. */
export interface WorkflowRunParent {
  runId: string;
  workflowId: string;
  holderGhii: string;
  stepId: string;
  branch?: number;
  call: number;
  /** 1 for a child of the root, 2 for its child, and so on. */
  depth: number;
  root: { runId: string; workflowId: string; holderGhii: string };
  /**
   * The records whose lists gave this run its variables: the list of the fan-out step that started it, and
   * those of every fan-out above it. The run is shown by their labels (run-served.ts). Absent on a run
   * started before 2026-12-23, whose parent run is asked instead.
   */
  lists?: Array<{ holderGhii: string; key: string }>;
}

/**
 * What the rest of a run's tree has spent and holds, read when the run's engine pass starts, and the cap of
 * the tree's root. The run's own admission counts it (run-cost.ts spentUsd, runCapUsd).
 */
export interface WorkflowRunTreeCost {
  extraUsd: number; capUsd: number | null; at: string;
  /** What the other runs of the tree hold for calls under way: room may still come back when they answer. */
  heldElsewhereUsd?: number;
}

/**
 * The one record of what a tree of sub-workflows spends, kept on its ROOT run's row and written only with
 * compare-and-set (services/workflow/internal/tree-ledger.ts): the root's cap, what the tree spent and holds, each
 * hold by its call, the dearest call so far, and the runs that wait for room. Every paid call in the tree is
 * admitted against it, so passes of different runs at the same moment cannot spend past the cap together.
 */
export interface WorkflowTreeLedger {
  capUsd: number | null;
  spentUsd: number;
  heldUsd: number;
  /** `<runId>|<stepId>|<call>|<branch>` → what that call holds. */
  holds: Record<string, number>;
  /** The dearest single call answered in the tree; unset until the first answers (that one goes alone). */
  maxCallUsd?: number;
  /** The dearest judge call (an `llm` leaf) answered in the tree; until one answered, a judge call holds all the room left. */
  maxJudgeUsd?: number;
  /** Runs refused room while others held it: `<holderGhii>|<workflowId>|<runId>`, told when room comes back. */
  waiters: string[];
}

/** The most child runs and dispatches one run of a tree of sub-workflows may make, counted over the whole tree at save. */
export const SUBFLOW_TREE_MAX = 10_000;
/** The most child runs a fan-out sub-workflow step starts in one engine pass; the rest start in the passes after it. */
export const CHILD_STARTS_PER_PASS = 10;

/** The statuses a child run ends with. */
export const CHILD_ENDED = new Set(['done', 'partial', 'red', 'cancelled', 'stopped', 'refused']);
