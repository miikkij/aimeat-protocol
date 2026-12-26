/**
 * @file src/services/workflow/internal/run-log-children.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A sub-workflow step's child runs in its run's log (run-log.ts; workflow pipelines plan 5.4 and 5.5,
 *   landing L5). The log's mark keeps each step's child runs as `<run id>:<status>` (the status empty while the child
 *   runs), and the events are what changed since: `child-started` with the child run's id, the workflow and the
 *   version it runs and its workspace, and `child-ended` with its status. The child's own log is the child's, read
 *   by its own rules: the parent's log names the child run and how it ended, nothing it did. Pure.
 * @structure childRefsOf · childMark · childEvents
 * @usage out.push(...childEvents(was?.children, rs, now));
 * @version-history
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L5).
 */
import type { WorkflowRunStep } from '../../../models/workflow-schemas.js';
import type { WorkflowChildRef } from '../../../models/workflow-subflow.js';

/** The child runs a step started, the step's own and its branches', each with its branch. */
export function childRefsOf(rs: Pick<WorkflowRunStep, 'child' | 'branches'>): Array<{ ref: WorkflowChildRef; branch?: number }> {
  const out: Array<{ ref: WorkflowChildRef; branch?: number }> = [];
  if (rs.child?.runId) out.push({ ref: rs.child });
  for (const b of rs.branches ?? []) if (b.child?.runId) out.push({ ref: b.child, branch: b.index });
  return out;
}

/** The step's child runs as the log's mark keeps them. */
export function childMark(rs: Pick<WorkflowRunStep, 'child' | 'branches'>): string | undefined {
  const refs = childRefsOf(rs);
  return refs.length ? refs.map(r => `${r.ref.runId}:${r.ref.status ?? ''}`).join(',') : undefined;
}

/** What one child event says. */
export interface ChildDraft { kind: 'child-started' | 'child-ended'; at: string; branch?: number; detail: Record<string, unknown> }

/** The child events between the mark (`was`) and the step now. */
export function childEvents(was: string | undefined, rs: WorkflowRunStep, now: string): ChildDraft[] {
  const before = new Map((was ?? '').split(',').filter(Boolean).map(e => { const i = e.lastIndexOf(':'); return [e.slice(0, i), e.slice(i + 1)] as const; }));
  const out: ChildDraft[] = [];
  for (const { ref, branch } of childRefsOf(rs)) {
    const b = branch !== undefined ? { branch } : {};
    if (!before.has(ref.runId)) {
      out.push({ kind: 'child-started', at: ref.startedAt ?? now, ...b, detail: {
        child_run: ref.runId, workflow: ref.workflow, version: ref.version, ...(ref.organism ? { organism: ref.organism } : {}), ...(ref.ws ? { ws: ref.ws } : {}), ...b,
      } });
    }
    if (ref.status && before.get(ref.runId) !== ref.status) {
      out.push({ kind: 'child-ended', at: ref.endedAt ?? now, ...b, detail: { child_run: ref.runId, workflow: ref.workflow, status: ref.status, ...b } });
    }
  }
  return out;
}
