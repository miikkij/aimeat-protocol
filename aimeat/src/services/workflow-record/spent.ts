/**
 * @file spent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a workflow run has spent on the owner's AI, read from the run.
 * @structure amount · spentUsd · ownSpentUsd
 * @usage import { amount } from '../workflow-record/spent.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from workflow/run-cost.ts unchanged (folder boundaries, phase 4).
 */
import type { WorkflowRun } from '../../models/workflow-schemas.js';

/** A recorded cost that is an amount, else nothing. */
export const amount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * What the run has spent on the owner's AI, in US dollars: what its steps recorded as their own model
 * calls, and what the node's model cost judging the run's `llm` signals. A run in a tree of sub-workflows
 * counts what the rest of its tree spent and holds as well (treeCost), so its admission sees the tree.
 */
export function spentUsd(run: Pick<WorkflowRun, 'steps' | 'signalCostUsd'> & Partial<Pick<WorkflowRun, 'treeCost'>>): number {
  return ownSpentUsd(run) + amount(run.treeCost?.extraUsd);
}

/** What the run itself spent, its tree left out: a run's summary and its row report this. */
export function ownSpentUsd(run: Pick<WorkflowRun, 'steps' | 'signalCostUsd'>): number {
  let sum = amount(run.signalCostUsd);
  for (const rs of Object.values(run.steps)) sum += amount(rs.costUsd);
  return sum;
}
