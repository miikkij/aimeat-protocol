/**
 * @file src/services/workflow/internal/run-log-branches.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A fan-out step's branches in its run's log (run-log.ts; workflow pipelines plan 5.3 and 5.5,
 *   landing L4). The log's mark keeps each step's branches as one letter per branch (p d g f t s: pending,
 *   dispatched, green, failed, timed-out, skipped), and the events are what changed since: a branch
 *   dispatched (`step-dispatched` with detail.branch, the attempt and its task ids), produced (`step-produced`
 *   with detail.branch and the fingerprint of the branch's own output), failed (`step-failed` with why) or
 *   skipped (`step-skipped` with why). The step's own events stay as they were and come around them: the
 *   step dispatched before its branches, the step produced or failed after them. A new attempt of the step
 *   logs its branches dispatched again. Pure: it reads only what it is given.
 * @structure branchMark · branchEvents
 * @usage out.push(...branchEvents(was?.branches, wasAttempt, rs, (kind, at, detail, fp) => ({ ...base(kind), at, detail })));
 * @version-history
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4).
 */
import type { BranchState } from '../../../models/workflow-fanout.js';
import type { WorkflowRunStep } from '../../../models/workflow-schemas.js';

const LETTER: Record<BranchState, string> = { pending: 'p', dispatched: 'd', green: 'g', failed: 'f', 'timed-out': 't', skipped: 's' };

/** The branches as the log's mark keeps them: one letter per branch, in branch order. */
export function branchMark(rs: Pick<WorkflowRunStep, 'branches'>): string | undefined {
  return rs.branches?.length ? rs.branches.map(b => LETTER[b.state] ?? '?').join('') : undefined;
}

/** What one branch event says; `fingerprint` asks the log for the hash of the branch's output. */
export interface BranchDraft {
  kind: 'step-dispatched' | 'step-produced' | 'step-failed' | 'step-skipped';
  at: string;
  branch: number;
  detail: Record<string, unknown>;
  fingerprint?: boolean;
}

/**
 * The branch events between the mark (`was`, the letters the log last said, and `wasAttempt`, the step's
 * attempt then) and the step now. A new attempt starts every branch's history again.
 */
export function branchEvents(was: string | undefined, wasAttempt: number, rs: WorkflowRunStep, now: string): BranchDraft[] {
  const out: BranchDraft[] = [];
  const fresh = (rs.attempt ?? 0) !== wasAttempt;
  for (const b of rs.branches ?? []) {
    const before = fresh ? undefined : was?.[b.index];
    const letter = LETTER[b.state];
    if (before === letter) continue;
    const branch = b.index;
    if (b.state === 'dispatched') {
      out.push({ kind: 'step-dispatched', at: b.startedAt ?? now, branch, detail: { branch, attempt: rs.attempt ?? 0, ...(b.taskIds?.length ? { task_ids: b.taskIds.slice(0, 20) } : {}) } });
    } else if (b.state === 'green') {
      out.push({ kind: 'step-produced', at: b.endedAt ?? now, branch, fingerprint: true, detail: { branch, attempt: rs.attempt ?? 0 } });
    } else if (b.state === 'failed' || b.state === 'timed-out') {
      out.push({ kind: 'step-failed', at: b.endedAt ?? now, branch, detail: { branch, state: b.state, attempt: rs.attempt ?? 0, ...(b.failure ? { failure: { code: b.failure.code, message: b.failure.message } } : {}) } });
    } else if (b.state === 'skipped') {
      out.push({ kind: 'step-skipped', at: b.endedAt ?? now, branch, detail: { branch, reason: b.skipReason ?? null } });
    }
  }
  return out;
}
