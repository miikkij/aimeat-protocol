/**
 * @file src/services/workflow-authority/run-end.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Wait for one workflow run to end, for a caller that holds a request open while the
 *   run works: an AI function whose body is a workflow (services/ai-functions/internal/body-workflow.ts).
 *
 *   The engine says a run ended when it saves it (engine-child.ts afterPersist calls notifyRunEnded),
 *   so the waiter in this process wakes at once. A run advanced by another process is not heard here,
 *   so the waiter also reads the run's record once every few seconds until its deadline: the record
 *   is the truth, the signal only makes the answer come sooner.
 * @structure awaitRunEnd · notifyRunEnded
 * @usage
 *   const ended = await awaitRunEnd(storage, owner, workflowId, runId, deadlineMs);
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import type { Storage } from '../../storage/interface.js';
import type { WorkflowRun } from '../../models/workflow-schemas.js';
import { readRun } from './run-store.js';

const LIVE = new Set(['running', 'waiting-step']);
/** How often a waiter reads the record when no signal came. */
const RECHECK_MS = 3_000;

// The waiters of this process, by run id.
// process-local: a run that another process ends wakes no waiter here; the waiter's own read of the record every RECHECK_MS finds it
const WAITERS = new Map<string, Set<() => void>>();

/** The engine saved `run`; a run that ended wakes whoever waits for it in this process. */
export function notifyRunEnded(run: Pick<WorkflowRun, 'runId' | 'status' | 'mode'>): void {
  if (LIVE.has(run.status) || run.mode === 'signals-only') return;
  const waiting = WAITERS.get(run.runId);
  if (!waiting) return;
  WAITERS.delete(run.runId);
  for (const wake of waiting) wake();
}

/**
 * The run once it ended, or null when the deadline came first (the run goes on; the caller decides
 * whether to cancel it). Never throws for a run it cannot read: that is null at the deadline.
 */
export async function awaitRunEnd(storage: Storage, ownerGhii: string, workflowId: string, runId: string, deadline: number): Promise<WorkflowRun | null> {
  for (;;) {
    const run = await readRun(storage, ownerGhii, workflowId, runId);
    if (run && !LIVE.has(run.status)) return run;
    const left = deadline - Date.now();
    if (left <= 0) return null;
    await new Promise<void>(resolve => {
      const set = WAITERS.get(runId) ?? new Set<() => void>();
      const timer = setTimeout(done, Math.min(left, RECHECK_MS));
      function done(): void { clearTimeout(timer); set.delete(done); if (set.size === 0 && WAITERS.get(runId) === set) WAITERS.delete(runId); resolve(); }
      set.add(done);
      WAITERS.set(runId, set);
    });
  }
}
