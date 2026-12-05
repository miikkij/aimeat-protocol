/**
 * @file src/services/workflow/health.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow's run-health trend, derived from its recent runs: the last status, the
 *   last success, the mean duration and each step's green and red counts. The "did it produce"
 *   trend, as opposed to the last run alone. Moved unchanged from routes/workflows.ts so the MCP
 *   tool and the REST route answer from the same function.
 * @structure computeHealth(def, runs)
 * @usage  const health = computeHealth(def, (await listRuns(storage, ownerGhii, id)).slice(0, 20));
 * @version-history
 *   v1.0.0 — 2026-12-05 — Moved from routes/workflows.ts, unchanged.
 */
import type { WorkflowDef, WorkflowRun } from '../../models/workflow-schemas.js';

/** Derive a run-health trend from the recent runs (the "did it produce" trend, not just last run). */
export function computeHealth(def: WorkflowDef, runs: WorkflowRun[]) {
  const sample = runs.length;
  const lastRun = runs[0];
  const lastSuccess = runs.find(r => r.status === 'done');
  // Mean wall-clock duration over completed runs (those with both timestamps). A refused start never
  // ran, so it has no duration to count.
  const durations = runs
    .filter(r => r.endedAt && r.startedAt && r.status !== 'refused')
    .map(r => new Date(r.endedAt!).getTime() - new Date(r.startedAt).getTime())
    .filter(ms => ms >= 0);
  const meanDurationMs = durations.length
    ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
    : null;
  const steps = def.steps.map(s => {
    let green = 0, red = 0;
    for (const run of runs) {
      const st = run.steps[s.id]?.state;
      if (st === 'green') green++;
      else if (st === 'input-red' || st === 'output-red' || st === 'timed-out' || st === 'agent-offline') red++;
    }
    return { stepId: s.id, green, red, sample };
  });
  return {
    workflowId: def.id,
    sample,
    lastStatus: lastRun?.status ?? null,
    lastRunAt: lastRun?.startedAt ?? null,
    lastSuccessAt: lastSuccess?.startedAt ?? null,
    meanDurationMs,
    steps,
  };
}
