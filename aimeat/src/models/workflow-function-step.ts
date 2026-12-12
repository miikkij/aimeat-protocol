/**
 * @file src/models/workflow-function-step.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workflow `function` step action (an AI function called by name, as the run's
 *   principal, on that principal's AI) and the chain of functions a run belongs to when an AI
 *   function's body started it. workflow-schemas.ts puts the action into WorkflowStepAction and
 *   WorkflowStepActionSchema, and the chain onto WorkflowRun.
 * @structure WorkflowFunctionStepAction · WorkflowFunctionStepActionSchema · WorkflowRunFunctionChain
 * @usage imported by models/workflow-schemas.ts and models/workflow-step-action-schema.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import { z } from 'zod';

/**
 * Call one AI function and write its output to a key.
 *
 * `function` is the id (`aifn:<owner>/<name>`). `version` is pinned at save, as a sub-workflow step
 * is bound to a version: a save without one binds the function's version of that moment, and the
 * step runs that version until the workflow is saved with another. Inside an AI function's own body
 * the function's lock (`calls`) wins over the step's pin.
 *
 * The input is `input`, an object whose string values are templated with the run's variables, or
 * `input_key`, a memory record of the owner (under the run's key prefix) whose value is the input
 * object. The output object is written to `result_to_key` as the `ai` step writes its answer.
 */
export interface WorkflowFunctionStepAction {
  kind: 'function';
  function: string;
  version?: string;
  input?: Record<string, unknown>;
  input_key?: string;
  result_to_key?: string;
}

export const WorkflowFunctionStepActionSchema = z.object({
  kind: z.literal('function'),
  function: z.string().max(130).regex(/^aifn:[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{1,59}$/, 'function is an AI function id, aifn:<owner>/<name>'),
  version: z.string().max(20).regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/, 'version is MAJOR.MINOR.PATCH').optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  input_key: z.string().min(1).max(400).optional(),
  result_to_key: z.string().max(400).optional(),
}).strict().superRefine((a, ctx) => {
  if (a.input !== undefined && a.input_key !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'a function step takes input or input_key, not both' });
  }
});

/**
 * What a run started by an AI function's workflow body keeps of the chain of functions it belongs to
 * (services/ai-functions/chain.ts): the live chain's id in the process that started it, and a
 * snapshot of the depth, the path, the locks, the declared calls, the ceiling and the deadline.
 */
export interface WorkflowRunFunctionChain {
  id: string;
  depth: number;
  path: string[];
  locks: Record<string, string>;
  declared: string[] | null;
  remainingDepth: number;
  ceilingUsd?: number;
  spentAtStartUsd: number;
  deadline: number;
  dryRun: boolean;
  override?: Record<string, string>;
}
