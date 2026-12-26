/**
 * @file src/services/workflow/internal/engine-readiness.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which steps may start now, whether a human gate has anything to decide about, what
 *   a run's step states add up to, and what a failed step does to the steps that depend on it. Pure
 *   decision helpers, extracted from engine.ts to satisfy max-file-lines; a move, with no change to
 *   what any of them answers.
 * @structure TERMINAL_STEP_STATES · isHumanGate · gateHasSomethingToDecide · computeReadySteps ·
 *   pruneNotTaken · runOutcome · skipSubtree · failDownstream
 * @usage  imported by engine.ts, which re-exports computeReadySteps and runOutcome for its tests
 * @version-history
 *   v1.4.0 — 2026-12-08 — Joins (workflow pipelines plan, L4; join-rule.ts): a step whose join is `any` or `count`
 *     is ready when enough predecessors produced, whatever the others did, and a failed predecessor's subtree
 *     stops at it (engine-join.ts decides when it can no longer hold). A step skipped for a reason that is no
 *     failure (an empty fan-out list, a predecessor a join cancelled) counts as ended well (join-rule.ts endedWell).
 *   v1.3.0 — 2026-12-05 — A step that waits for its doer (`waiting-doer`) is a ready candidate on every
 *     pass, like a pending one, so it starts when its doer may do it.
 *   v1.2.0 — 2026-12-05 — The step state `not-taken` (the step's `when` did not hold). It is terminal
 *     and no failure: a dependency that was not taken does not block a step that also has a green
 *     one, pruneNotTaken marks a step whose every dependency was not taken, and a run of green and
 *     not-taken steps is done.
 *   v1.1.0 — 2026-09-25 — skipSubtree and failDownstream moved here from engine.ts, unchanged, to make
 *     room there for the run's cost cap and the trigger's check of who saved the workflow.
 *   v1.0.0 — 2026-09-04 — Extracted when the human-gate rule pushed engine.ts past 800 lines.
 */
import type { WorkflowDef, WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../../models/workflow-schemas.js';
import { endedWell, predecessorJoin, joinTally, joinMet } from './join-rule.js';

export const TERMINAL_STEP_STATES = new Set<WorkflowRunStep['state']>(
  ['green', 'input-red', 'output-red', 'timed-out', 'skipped', 'agent-offline', 'not-taken'],
);

/**
 * A HUMAN GATE IS ASKED WHENEVER THERE IS SOMETHING TO DECIDE ABOUT.
 *
 * Its `after` list says "ask once these have finished", not "ask only if they all succeeded". A
 * person is the one member of a run who can act on partial material, and a run where one producer
 * failed is exactly when their decision matters most. Reported from a real run on 2026-09-04: the
 * image step went red on a script that legitimately asked for no images, the whole subtree was
 * skipped, and the owner's final approval gate went with it. Every piece had been written and
 * nobody could approve any of it.
 *
 * "At least one green" is the whole rule, and it is what separates this from `resume`. When every
 * producer failed there is nothing to show, and a gate asked about nothing is worse than a gate
 * skipped: it asks a person to choose an angle from an empty list.
 */
export function isHumanGate(s: WorkflowStep): boolean { return s.action?.kind === 'human-input'; }

export function gateHasSomethingToDecide(s: WorkflowStep, steps: Record<string, WorkflowRunStep>): boolean {
  const deps = s.after ?? [];
  // A gate that waits for nothing is asked at once, exactly as before — it opens the run rather
  // than judging it, so there is no producer whose outcome could qualify it.
  if (!deps.length) return true;
  return deps.every(d => { const st = steps[d]?.state; return !!st && TERMINAL_STEP_STATES.has(st); })
    && deps.some(d => steps[d]?.state === 'green');
}

/**
 * The steps that may start now: pending, past any retry backoff, and their `after` deps satisfied.
 * "Satisfied" depends on the workflow's resume policy:
 *   - default: every `after` dep must be GREEN (a failed dep blocks the subtree — restart-and-skip),
 *     or NOT TAKEN beside at least one green dep: the step after two branches runs when the branch
 *     that was taken produced. A step whose every dep was not taken is never ready; pruneNotTaken
 *     marks it not taken.
 *   - resume:  every `after` dep must be TERMINAL (green OR failed) — `after` is ordering only; the
 *     step's OWN required_to_function (evaluated in tick) becomes the real gate, so a dependent whose
 *     input is present runs even when a parent timed out / went red.
 *   - a human gate: terminal deps AND at least one of them green, whatever the resume policy — see
 *     the note above. It consumes nothing, so there is no required_to_function to fall back on.
 * Pure — operates on the def + the current run-step map.
 */
export function computeReadySteps(def: WorkflowDef, steps: Record<string, WorkflowRunStep>, now: string): WorkflowStep[] {
  const resume = def.resume === true;
  return def.steps.filter(s => {
    const rs = steps[s.id];
    // A step that waits for its doer is asked again on every pass, like a pending one (team-doer.ts).
    if (!rs || (rs.state !== 'pending' && rs.state !== 'waiting-doer')) return false;
    if (rs.notBefore && rs.notBefore > now) return false;
    // A join over its predecessors (`any`, `count`): ready when enough of them produced (join-rule.ts).
    if (predecessorJoin(s)) return joinMet(joinTally(s, steps));
    const deps = s.after ?? [];
    // Every dep not taken: this step is part of a branch the run did not take (pruneNotTaken).
    if (deps.length && deps.every(dep => steps[dep]?.state === 'not-taken')) return false;
    if (isHumanGate(s) && !resume) return gateHasSomethingToDecide(s, steps);
    return deps.every(dep => {
      const st = steps[dep]?.state;
      return resume ? !!st && TERMINAL_STEP_STATES.has(st) : endedWell(steps[dep]);
    });
  });
}

/**
 * Mark every pending step whose `after` deps were ALL not taken as not taken too, down the branch.
 * A step with no deps is never touched: only its own `when` (evaluated in tick) can keep it out.
 * A step with one dep that was taken (green, running or failed) is left to the other rules.
 * Returns true when it changed a step.
 */
export function pruneNotTaken(run: WorkflowRun, now: string): boolean {
  let changed = false;
  for (let again = true; again;) {
    again = false;
    for (const s of run.defSnapshot.steps) {
      const rs = run.steps[s.id];
      const deps = s.after ?? [];
      if (!rs || rs.state !== 'pending' || !deps.length) continue;
      if (!deps.every(dep => run.steps[dep]?.state === 'not-taken')) continue;
      rs.state = 'not-taken'; rs.endedAt = now;
      again = true; changed = true;
    }
  }
  return changed;
}

/**
 * The terminal run status given the step states: done if every step is green or was not taken,
 * else partial; running otherwise.
 */
export function runOutcome(steps: Record<string, WorkflowRunStep>): 'done' | 'partial' | 'running' {
  const all = Object.values(steps);
  if (all.some(s => !TERMINAL_STEP_STATES.has(s.state))) return 'running';
  return all.every(s => endedWell(s)) ? 'done' : 'partial';
}

/**
 * Mark every step that (transitively) depends on a failed step as skipped (partial-fail policy).
 *
 * A HUMAN GATE IS NOT SWEPT AWAY WITH THE SUBTREE. It is left pending, and computeReadySteps asks
 * it once its deps are terminal and one of them is green — the person then decides on what did get
 * made. The cascade also stops there rather than skipping what comes AFTER the gate: those steps
 * are the answer's business, and skipping them now would decide on the person's behalf. If the
 * gate never becomes askable, or times out, this runs again from the gate and they are skipped
 * then.
 */
export function skipSubtree(run: WorkflowRun, failedId: string): void {
  const byId = new Map(run.defSnapshot.steps.map(s => [s.id, s]));
  const dependents = (id: string): string[] => run.defSnapshot.steps.filter(s => (s.after ?? []).includes(id)).map(s => s.id);
  const queue = [...dependents(failedId)];
  while (queue.length) {
    const id = queue.shift()!;
    const rs = run.steps[id];
    if (!rs || rs.state !== 'pending') continue;
    const def = byId.get(id);
    if (def && isHumanGate(def) && (def.after ?? []).some(d => run.steps[d]?.state === 'green')) continue;
    // A join over its predecessors stays pending while it can still hold; engine-join.ts settleJoins fails it when it cannot.
    if (def && predecessorJoin(def)) continue;
    rs.state = 'skipped';
    queue.push(...dependents(id));
  }
}

/**
 * On a step failure, decide the fate of its dependents. Default policy skips the whole subtree.
 * Under `resume`, skip NOTHING here: computeReadySteps lets each dependent become ready once its
 * deps are terminal, and tick re-evaluates the dependent's OWN required_to_function against current
 * memory — so a dependent whose input the crew actually produced runs, and one whose input is
 * genuinely missing goes input-red (which cascades the same way). This is the "re-evaluate against
 * reality" contract; it is safe only when crew stages are idempotent, hence opt-in.
 */
export function failDownstream(run: WorkflowRun, failedId: string): void {
  if (run.defSnapshot.resume) return;
  skipSubtree(run, failedId);
}
