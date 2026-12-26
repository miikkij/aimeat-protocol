/**
 * @file src/services/workflow/health.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow's run-health trend, derived from its recent runs: the last status, the
 *   last success, the mean duration and each step's green and red counts. The "did it produce"
 *   trend, as opposed to the last run alone. Moved unchanged from routes/workflows.ts so the MCP
 *   tool and the REST route answer from the same function.
 * @structure computeHealth(def, runs) · healthWithMetrics(storage, holderGhii, def, runs)
 * @usage  const health = computeHealth(def, (await listRuns(storage, ownerGhii, id)).slice(0, 20));
 * @version-history
 *   v1.1.0 — 2026-12-09 — healthWithMetrics: the trend and, as `metrics`, what the runs' logs say per step and per doer
 *     (health-metrics.ts; workflow pipelines plan 5.7, landing L6). computeHealth is unchanged. HEALTH_TOOL names the
 *     tool that answers the metrics, which a read of the workflow points to instead of reading the logs.
 *   v1.0.0 — 2026-12-05 — Moved from routes/workflows.ts, unchanged.
 */
import type { WorkflowDef, WorkflowRun } from '../../models/workflow-schemas.js';
import type { Storage } from '../../storage/interface.js';
import { readHealthMetrics } from './internal/health-metrics.js';

/** How many of the newest runs the trend above reads. */
export const HEALTH_TREND_RUNS = 20;
/** The tool whose health carries the metrics; a read of the workflow names it beside the trend, which costs no log read. */
export const HEALTH_TOOL = 'aimeat_workflow_health';

/**
 * The trend of the last HEALTH_TREND_RUNS runs, as computeHealth answers it, and beside it `metrics`: per step and
 * per doer the durations, rounds, first-pass rate, failures and cost, read from the runs' logs (health-metrics.ts).
 * `runs` are the holder's runs of the workflow, newest first.
 */
export async function healthWithMetrics(storage: Storage, holderGhii: string, def: WorkflowDef, runs: WorkflowRun[]) {
  return { ...computeHealth(def, runs.slice(0, HEALTH_TREND_RUNS)), metrics: await readHealthMetrics(storage, holderGhii, def, runs) };
}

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
