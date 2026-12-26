/**
 * @file src/services/workflow/internal/engine-observe.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a step's signals observed: a signal evaluated with the keys it read recorded,
 *   a dispatched step's fill progress sampled from what its success signal saw, and a signals-only
 *   run's verdicts. Moved out of engine.ts unchanged to satisfy max-file-lines.
 * @structure evalSignal(signal, ctx, reads, rs) · keyFailure(o, check) · recordProgress(rs, observed) · evalRunSignals(…)
 * @usage  imported by engine-pass.ts: `const out = await evalSignal(r?.success_signal, ctx, reads, rs);`
 * @version-history
 *   v1.4.0 — 2026-12-23 — A key that cannot be built is an answer of evalSignal, not an error (keyFailure), and a
 *     check with an llm leaf keeps its verdict on the step, so a record that did not change is not judged again
 *     (security review portion 39, F-19cbc959ce, F-d0051034e2).
 *   v1.3.0 — 2026-12-08 — In a check, a fan-out step's output is not read: its keys are per branch, and the
 *     branches exist only in a run (workflow pipelines plan, L4). Its input and `when` are read as before.
 *   v1.2.0 — 2026-12-05 — evalRunSignals reads a step's `when` first: a step whose condition does
 *     not hold is `not-taken` in a check, as it would be in a run.
 *   v1.1.0 — 2026-09-26 — evalRunSignals: the loop of engine.ts runSignalsOnly, moved here unchanged
 *     (max-file-lines). The engine saves the run after it, as before.
 *   v1.0.0 — 2026-09-25 — Moved from engine.ts (the private evalSignal and recordProgress), to make
 *     room there for the run's cost cap and the trigger's check of who saved the workflow.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { evaluateSignal, extractProgress, SignalTemplateError, type KeptVerdicts, type SignalEvalCtx } from '../signal-eval.js';
import { setFailure, type StepFailureInput } from './step-outcome.js';
import { buildEvalCtx } from './eval-context.js';
import { runOutcome } from './engine-readiness.js';
import type { ResolvedStep } from '../store.js';
import type { Signal, WorkflowRun, WorkflowRunStep } from '../../../models/workflow-schemas.js';

/**
 * What a signal's evaluation answers. `keyRefused`: one of its keys could not be built, so it never holds in this run.
 * `held`: its judge may not be asked now, so there is no verdict and the caller leaves the step as it is.
 */
export interface Observed { ok: boolean; observed: unknown; keyRefused?: string; held?: boolean }

/**
 * Evaluate a signal (or 'none'/undefined → pass), accumulating the keys it reads. A key that cannot be built
 * from the run's variables is an answer (`ok` false, `keyRefused` with the reason) and never an error: thrown,
 * it left the run in flight for good and ended the watchdog's round for every account after it (security
 * review portion 39, F-19cbc959ce). With `rs`, the step's own record of what its judge said is read and kept.
 */
export async function evalSignal(signal: Signal | 'none' | undefined, ctx: SignalEvalCtx, reads: Set<string>, rs?: WorkflowRunStep): Promise<Observed> {
  if (!signal || signal === 'none') return { ok: true, observed: { skipped: 'none' } };
  let held = false;
  const judge = ctx.llm;
  // wrap ctx.read/listGlob to record reads
  const tracking: SignalEvalCtx = {
    ...ctx,
    read: async (k) => { reads.add(k); return ctx.read(k); },
    listGlob: async (g) => { reads.add(g); return ctx.listGlob(g); },
    ...(judge ? { llm: async (a) => { const v = await judge(a); if (v.held) held = true; return v; } } : {}),
    ...(rs ? { verdicts: keptVerdicts(rs) } : {}),
  };
  try {
    const out = await evaluateSignal(signal, tracking);
    return held ? { ...out, held } : out;
  } catch (err) {
    if (!(err instanceof SignalTemplateError)) throw err;
    return { ok: false, observed: { error: err.message }, keyRefused: err.message };
  }
}

/** The failure of a step whose check names a key that cannot be built, or null when every key was. */
export function keyFailure(o: Observed, check: 'input' | 'output' | 'condition'): StepFailureInput | null {
  return o.keyRefused ? { code: 'KEY_NOT_BUILT', message: `The step's ${check} check names a key this run's variables cannot complete: ${o.keyRefused}` } : null;
}

/** The most verdicts one step keeps: a fan-out step has one per branch and question. */
const KEPT_VERDICTS_MAX = 500;

/** The judge's verdicts of this step's attempt round, kept on the step (`judged`): yes or no, by what was judged. */
function keptVerdicts(rs: WorkflowRunStep): KeptVerdicts {
  return {
    get: (of) => {
      const ok = rs.judged && Object.hasOwn(rs.judged, of) ? rs.judged[of] : undefined;
      return ok === undefined ? undefined : { ok, reason: reasonOf(rs.outputObserved, of) ?? reasonOf(rs.inputObserved, of) ?? 'judged before, and the record has not changed' };
    },
    set: (of, ok) => {
      const kept = Object.entries(rs.judged ?? {}).slice(-(KEPT_VERDICTS_MAX - 1));
      rs.judged = Object.fromEntries([...kept, [of, ok]]);
    },
  };
}

/** The reason the judge gave when `of` was judged, from what the step's last check observed. */
function reasonOf(observed: unknown, of: string): string | undefined {
  if (!observed || typeof observed !== 'object') return undefined;
  const leaf = observed as Record<string, unknown>;
  if (leaf.of === of && typeof leaf.reason === 'string') return leaf.reason;
  for (const v of Object.values(leaf)) { const r = reasonOf(v, of); if (r !== undefined) return r; }
  return undefined;
}

/**
 * Sample a dispatched step's fill progress from its success-signal `observed` (count_nonempty
 * leaves). Records rs.progress and returns whether the count rose since the last sample — the
 * watchdog treats a rising count as "still filling" (slides the no-progress deadline) and a flat
 * one as "stuck". No-op (returns false) for signals with no countable leaf.
 */
export function recordProgress(rs: WorkflowRunStep, observed: unknown): boolean {
  const prog = extractProgress(observed);
  if (!prog) return false;
  // Baseline 0 (not -1): a step sitting at 0 keys must NOT read as "progressed" on its first sample,
  // else a genuinely-stuck step would slide its deadline forever instead of timing out.
  const prevCount = rs.progress?.count ?? 0;
  const increasing = prog.count > prevCount;
  const nowIso = new Date().toISOString();
  rs.progress = {
    count: prog.count,
    min: prog.min,
    increasing,
    lastProgressAt: increasing ? nowIso : (rs.progress?.lastProgressAt ?? rs.startedAt ?? nowIso),
  };
  return increasing;
}

/**
 * signals-only: evaluate every step's input + output against existing memory; no dispatch. Sets each
 * step's verdict and the run's outcome; engine.ts runSignalsOnly saves the run after it.
 */
export async function evalRunSignals(storage: Storage, config: AimeatConfig, ownerGhii: string, run: WorkflowRun, resolved: Map<string, ResolvedStep>): Promise<void> {
  const ctx = buildEvalCtx(storage, config, ownerGhii, run);
  for (const step of run.defSnapshot.steps) {
    const r = resolved.get(step.id);
    const rs = run.steps[step.id];
    const reads = new Set<string>();
    // when: a step whose condition does not hold now would not be part of a run started now
    if (r?.when) {
      const taken = await evalSignal(r.when, ctx, reads);
      const unread = keyFailure(taken, 'condition');
      if (unread) { rs.state = 'input-red'; rs.whenObserved = taken.observed; rs.reads = [...reads]; setFailure(rs, unread, new Date().toISOString()); continue; }
      if (!taken.ok) { rs.state = 'not-taken'; rs.whenObserved = taken.observed; rs.reads = [...reads]; continue; }
    }
    // input
    const input = await evalSignal(r?.required_to_function, ctx, reads);
    if (!input.ok) {
      rs.state = 'input-red'; rs.inputObserved = input.observed; rs.reads = [...reads];
      const unread = keyFailure(input, 'input'); if (unread) setFailure(rs, unread, new Date().toISOString());
      continue;
    }
    // A fan-out step's output is per branch, and its branches exist only in a run (engine-fanout.ts).
    if (step.for_each) { rs.state = 'output-red'; rs.outputObserved = { for_each: 'checked per branch when a run reads the list' }; rs.reads = [...reads]; continue; }
    // output
    const output = await evalSignal(r?.success_signal, ctx, reads);
    rs.outputObserved = output.observed;
    rs.reads = [...reads];
    rs.state = output.ok ? 'green' : 'output-red';
  }
  run.status = runOutcome(run.steps);
  run.endedAt = new Date().toISOString();
}
