/**
 * @file src/services/workflow/internal/run-lists.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which records a run holds the list items of. A fan-out step reads its list from a record
 *   (`for_each.from_key`), and a child run started for one item holds that item in its variables. A run is
 *   shown by the labels of these records (run-served.ts), so a child run names them (WorkflowRunParent.lists).
 * @structure RunList · listOf(run, step, holderGhii) · listsAbove(storage, run)
 * @usage parent.lists = [...await listsAbove(storage, run), ...listOf(run, step, ownerGhii)];   // engine-child.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 39, coherence C4).
 */
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowStep } from '../../../models/workflow-schemas.js';
import { SUBFLOW_MAX_DEPTH } from '../../../models/workflow-subflow.js';
import { template } from '../../workflow-authority/engine-util.js';
import { readRun } from '../../workflow-authority/run-store.js';

/** One record a list was read from: the member whose record it is, and its key with the run's prefix. */
export interface RunList { holderGhii: string; key: string }

/** The record a fan-out step's list is read from; none for a step with no list, or with a list in a variable. */
export function listOf(run: Pick<WorkflowRun, 'vars' | 'keyPrefix'>, step: Pick<WorkflowStep, 'for_each'> | undefined, holderGhii: string): RunList[] {
  const key = step?.for_each?.from_key;
  return key ? [{ holderGhii, key: (run.keyPrefix ?? '') + template(key, run.vars ?? {}) }] : [];
}

/**
 * The records the variables of a child run came from: what the run keeps, or, for a run started before a
 * child run kept them, what its parent runs say. A parent run that is gone says nothing.
 */
export async function listsAbove(storage: Storage, run: WorkflowRun): Promise<RunList[]> {
  const out: RunList[] = [];
  let at = run.parent;
  for (let level = 0; at && level <= SUBFLOW_MAX_DEPTH; level++) {
    if (at.lists) return [...out, ...at.lists];
    const { holderGhii, stepId, branch } = at;
    const above = await readRun(storage, holderGhii, at.workflowId, at.runId);
    if (!above) return out;
    if (branch !== undefined) out.push(...listOf(above, above.defSnapshot?.steps?.find(s => s.id === stepId), holderGhii));
    at = above.parent;
  }
  return out;
}
