/**
 * @file src/services/workflow/internal/health-metrics.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a workflow is slow and where its work comes back, read from its runs' logs (run-log.ts;
 *   workflow pipelines plan 5.7, landing L6). Per step and per doer, over the last METRICS_MAX_RUNS runs:
 *
 *   - runs: the runs in which the step ran (produced or failed at least once);
 *   - executions, mean_ms and p90_ms: one execution is the step's work in one round, from its first dispatch or
 *     question to its last produced or final failed event (retries and reruns inside it included);
 *   - rounds_mean: the rounds the step ran in per run (1 outside loops);
 *   - first_pass and first_pass_rate: the runs in which the step produced with no failed attempt, no rerun, and,
 *     inside a while loop, in one round. A while loop repeats because its condition (a review) sent the work
 *     back, so such a run is no first-pass success; a for loop's rounds are planned and do not count against it.
 *     The rate is first passes over step-runs (one per step per run in which it ended): for a step that is its
 *     runs, for a doer the steps it ended in each run, so a doer of two steps never reads over 100 %;
 *   - failures: the failed events by their failure code (a retried attempt counts too);
 *   - cost_usd: what the node measured the step's own model calls cost; reported_cost_usd: what its agents
 *     reported, as reported.
 *
 *   A doer is the identity on the event that ended an execution: a person, an agent, or for the node's own work
 *   `ai:<model>` when a model answered and `engine` otherwise.
 *
 *   BOUNDED. At most METRICS_MAX_RUNS runs (the whole runs a workflow keeps, decision 5) and METRICS_MAX_EVENTS
 *   events are read, newest run first, through the holder's own log reads; a run whose log would pass the budget
 *   is left out and `sample.cut` says so. The sample says how many runs were read.
 * @structure StepMetrics · DoerMetrics · HealthMetrics · RunEvents · metricsFromEvents (pure) · readHealthMetrics
 * @usage const metrics = await readHealthMetrics(storage, holderGhii, def, runs);
 * @version-history
 *   v1.2.0 -- 2026-12-09 -- A doer's first_pass_rate divides its first passes by its step-runs, not by its runs: a doer
 *     of two steps read 200 % (found on the Workflows page, landing L8).
 *   v1.1.0 -- 2026-12-09 -- A run's events are grouped by step and by round in one pass each, so a run of thousands of
 *     rounds is measured in linear time (security review of L6).
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L6).
 */
import type { Storage, WorkflowRunEventRow } from '../../../storage/interface.js';
import type { WorkflowDef, WorkflowRun } from '../../../models/workflow-schemas.js';
import { loopBlocks, loopsAround } from './loop-validation.js';

/** The most runs read, newest first: the runs a workflow keeps whole (run-retention.ts RETENTION.keepRuns). */
export const METRICS_MAX_RUNS = 50;
/** The most log events read for one answer. */
export const METRICS_MAX_EVENTS = 50_000;
const PAGE = 500;

interface Totals { runs: number; executions: number; mean_ms: number | null; p90_ms: number | null; first_pass: number; first_pass_rate: number | null; failures: Record<string, number>; cost_usd: number; reported_cost_usd: number }
export interface StepMetrics extends Totals { stepId: string; rounds_mean: number | null }
export interface DoerMetrics extends Totals { doer: string; steps: string[] }
export interface HealthMetrics {
  sample: { runs: number; max_runs: number; events: number; cut: boolean };
  steps: StepMetrics[];
  doers: DoerMetrics[];
}
export interface RunEvents { runId: string; events: Array<Pick<WorkflowRunEventRow, 'kind' | 'at' | 'stepId' | 'round' | 'actor' | 'model' | 'detail'>> }

type Ev = RunEvents['events'][number];
const STARTS = new Set(['step-dispatched', 'question-asked']);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
const isBranch = (e: Ev): boolean => typeof e.detail?.branch === 'number';
const isFinalFail = (e: Ev): boolean => e.kind === 'step-failed' && e.detail?.retry !== true;
const failCode = (e: Ev): string => {
  const f = e.detail?.failure as { code?: unknown } | undefined;
  if (typeof f?.code === 'string') return f.code;
  return typeof e.detail?.state === 'string' ? String(e.detail.state).toUpperCase().replace(/-/g, '_') : 'FAILED';
};
const doerOf = (e: Ev): string => (e.actor && e.actor !== 'engine' ? e.actor : e.model ? `ai:${e.model}` : 'engine');

/** The nearest-rank 90th percentile of a list of durations. */
export function p90(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(0.9 * sorted.length) - 1)]!;
}

class Acc {
  runs = new Set<string>(); durations: number[] = []; executions = 0; firstPass = 0; failures: Record<string, number> = {}; cost = 0; reported = 0; steps = new Set<string>();
  /**
   * The step-runs counted here: one per step per run in which the step ended. The first passes are counted in
   * the same unit, so the rate never passes 1. For a step it equals `runs`; a doer of two steps in one run has two.
   */
  stepRuns = 0;
  totals(): Totals {
    const mean = this.durations.length ? Math.round(this.durations.reduce((a, b) => a + b, 0) / this.durations.length) : null;
    return {
      runs: this.runs.size, executions: this.executions, mean_ms: mean, p90_ms: p90(this.durations),
      first_pass: this.firstPass, first_pass_rate: this.stepRuns ? Math.round((this.firstPass / this.stepRuns) * 1000) / 1000 : null,
      failures: this.failures, cost_usd: round6(this.cost), reported_cost_usd: round6(this.reported),
    };
  }
}

/** The metrics of a definition's steps and doers over the given runs' events. Pure. */
export function metricsFromEvents(def: Pick<WorkflowDef, 'steps' | 'loops'>, runs: RunEvents[]): { steps: StepMetrics[]; doers: DoerMetrics[] } {
  const blocks = loopBlocks(def);
  const inWhile = new Map(def.steps.map(s => [s.id, loopsAround(def, s.id, blocks).some(l => l.kind === 'while')]));
  const perStep = new Map(def.steps.map(s => [s.id, { acc: new Acc(), rounds: [] as number[] }]));
  const perDoer = new Map<string, Acc>();
  const doerAcc = (d: string): Acc => { let a = perDoer.get(d); if (!a) { a = new Acc(); perDoer.set(d, a); } return a; };

  for (const run of runs) {
    const reruns = run.events.filter(e => e.kind === 'rerun');
    // One pass over the run's events: each step's own events (no branch's), in order.
    const byStep = new Map<string, Ev[]>();
    for (const e of run.events) {
      if (!e.stepId || isBranch(e)) continue;
      const list = byStep.get(e.stepId);
      if (list) list.push(e); else byStep.set(e.stepId, [e]);
    }
    for (const s of def.steps) {
      const evs = byStep.get(s.id) ?? [];
      const ends = evs.filter(e => e.kind === 'step-produced' || isFinalFail(e));
      const failed = evs.filter(e => e.kind === 'step-failed');
      if (!ends.length && !failed.length) continue;
      const slot = perStep.get(s.id)!;
      const acc = slot.acc;
      acc.runs.add(run.runId); acc.stepRuns++;
      const lastEnd = ends[ends.length - 1] ?? failed[failed.length - 1]!;
      const doer = doerOf(lastEnd);
      const dAcc = doerAcc(doer);
      // The first pass below goes to this doer too, so this step-run counts toward its rate.
      dAcc.runs.add(run.runId); dAcc.steps.add(s.id); dAcc.stepRuns++;
      // One execution per round: its first start to its last end.
      // Each round's events, grouped in one pass (a run may have thousands of rounds).
      const perRound = new Map<number, Ev[]>();
      for (const e of evs) {
        const r = e.round ?? 0;
        const list = perRound.get(r);
        if (list) list.push(e); else perRound.set(r, [e]);
      }
      const rounds = [...perRound.entries()].filter(([, list]) => list.some(e => STARTS.has(e.kind) || e.kind === 'step-produced' || e.kind === 'step-failed')).map(([r]) => r);
      slot.rounds.push(Math.max(1, rounds.length));
      for (const r of rounds) {
        const inRound = perRound.get(r)!;
        const start = inRound.find(e => STARTS.has(e.kind));
        let end: Ev | undefined;
        for (let i = inRound.length - 1; i >= 0 && !end; i--) if (inRound[i]!.kind === 'step-produced' || isFinalFail(inRound[i]!)) end = inRound[i];
        if (!end) continue;
        acc.executions++; doerAcc(doerOf(end)).executions++;
        if (start) {
          const ms = new Date(end.at).getTime() - new Date(start.at).getTime();
          if (ms >= 0) { acc.durations.push(ms); doerAcc(doerOf(end)).durations.push(ms); }
        }
        // What the agents reported is per round (a round starts the step afresh); the node's own measure adds up over the run.
        let reported = 0;
        for (const e of inRound) reported = Math.max(reported, num(e.detail?.reported_cost_usd));
        acc.reported += reported; doerAcc(doerOf(end)).reported += reported;
      }
      let cost = 0;
      for (const e of evs) cost = Math.max(cost, num(e.detail?.cost_usd));
      acc.cost += cost; dAcc.cost += cost;
      for (const f of failed) {
        const code = failCode(f);
        acc.failures[code] = (acc.failures[code] ?? 0) + 1;
        const fd = doerAcc(doerOf(f));
        fd.failures[code] = (fd.failures[code] ?? 0) + 1;
      }
      const rerun = reruns.some(e => e.stepId === s.id || (Array.isArray(e.detail?.reset) && (e.detail!.reset as unknown[]).includes(s.id)));
      const firstPass = evs.some(e => e.kind === 'step-produced') && !failed.length && !rerun && !(inWhile.get(s.id) && rounds.length > 1);
      if (firstPass) { acc.firstPass++; dAcc.firstPass++; }
    }
  }
  return {
    steps: def.steps.map(s => {
      const slot = perStep.get(s.id)!;
      const rounds = slot.rounds;
      return { stepId: s.id, ...slot.acc.totals(), rounds_mean: rounds.length ? Math.round((rounds.reduce((a, b) => a + b, 0) / rounds.length) * 100) / 100 : null };
    }),
    doers: [...perDoer.entries()].map(([doer, a]) => ({ doer, steps: [...a.steps], ...a.totals() })).sort((x, y) => y.runs - x.runs || x.doer.localeCompare(y.doer)),
  };
}

/** Read the logs of the newest runs (bounded, see the file comment) and measure them. The runs are the holder's own, newest first. */
export async function readHealthMetrics(storage: Storage, holderGhii: string, def: Pick<WorkflowDef, 'steps' | 'loops'>, runs: Array<Pick<WorkflowRun, 'runId' | 'mode'>>): Promise<HealthMetrics> {
  const picked = runs.filter(r => r.mode !== 'signals-only').slice(0, METRICS_MAX_RUNS);
  const read: RunEvents[] = [];
  let events = 0;
  let cut = false;
  // A storage without the run log (a test double) measures nothing.
  if (typeof (storage as Partial<Storage>).listWorkflowRunEvents !== 'function') return { sample: { runs: 0, max_runs: METRICS_MAX_RUNS, events: 0, cut: false }, ...metricsFromEvents(def, []) };
  for (const r of picked) {
    const mine: RunEvents['events'] = [];
    for (let offset = 0; ; offset += PAGE) {
      if (events + mine.length >= METRICS_MAX_EVENTS) { cut = true; break; }
      const page = await storage.listWorkflowRunEvents(holderGhii, r.runId, { offset, limit: PAGE });
      mine.push(...page);
      if (page.length < PAGE) break;
    }
    if (cut) break;
    events += mine.length;
    read.push({ runId: r.runId, events: mine });
  }
  return { sample: { runs: read.length, max_runs: METRICS_MAX_RUNS, events, cut }, ...metricsFromEvents(def, read) };
}
