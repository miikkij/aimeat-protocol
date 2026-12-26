/**
 * @file src/services/workflow/internal/fanout-validation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a save refuses about a workflow's joins and fan-outs (models/workflow-fanout.ts; workflow
 *   pipelines plan 5.3, landing L4), one sentence each:
 *
 *   - a `join` on a step with fewer than two predecessors, a `count` outside 1 to the number of them, a
 *     `count` without mode count, a `rest` on mode all;
 *   - a `for_each` on a step that is no agent, ai or sub-workflow step; an `as` that is no variable name or that a run
 *     variable already has; not exactly one of `from_key` and `from_var`; a `from_var` that is not declared;
 *     an undeclared variable in `from_key`; a `max` outside 1..FANOUT_MAX_BRANCHES; the same join rules
 *     over the branches, with `max` as the number of them; a success signal that names neither `{<as>}` nor
 *     `{<as>_index}`, so the branches would share one output; a `when` or an input check that names the
 *     branch's variables, which are read once for the step, before the branches exist;
 *   - more than FANOUT_MAX_TASKS branch dispatches in one run (each fan-out's max, times its agents, times
 *     the rounds of the loops around it), and, without loops (loopErrors checks it with them), more events
 *     than a run's log holds.
 *
 *   Pure: it reads only what it is given, so store.ts does not have to be imported here.
 * @structure branchVarNames · withBranchVars · fanoutMaxFinding · fanoutErrors
 * @usage errors.push(...fanoutErrors(input, declaredRunVars, resolved, collectSignalKeys));
 * @version-history
 *   v1.3.0 -- 2026-12-09 -- fanoutMaxFinding: the branch limit fanoutErrors refuses, with a code, so the integrity check
 *     (integrity.ts) reports it from the same code; the sentence is unchanged (landing L6).
 *   v1.2.0 -- 2026-12-09 -- A sub-workflow step may fan out: one child run per item, and a value of its vars names the
 *     branch's variable (landing L5).
 *   v1.1.0 -- 2026-12-08 -- The dispatch cap counts each step's retries (1 + retry.max) (security review of L4, F3).
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4).
 */
import { FANOUT_MAX_BRANCHES, FANOUT_MAX_TASKS, FANOUT_VAR_RE, type WorkflowJoin } from '../../../models/workflow-fanout.js';
import type { Signal, WorkflowStep } from '../../../models/workflow-schemas.js';
import type { WorkflowLoop } from '../../../models/workflow-loop.js';
import { loopBlocks, loopsAround, loopRoundLimit, worstCaseLogEvents, type LimitFinding } from './loop-validation.js';
import { MAX_EVENTS_PER_RUN } from './run-log-chain.js';

type ResolvedLite = { stepId: string; success_signal?: Signal; required_to_function?: Signal | 'none'; when?: Signal };
type DefLite = { steps: WorkflowStep[]; loops?: WorkflowLoop[] };

/** The variables a fan-out step's branches add: `{<as>}` and `{<as>_index}`. */
export function branchVarNames(step: Pick<WorkflowStep, 'for_each'>): string[] {
  const as = step.for_each?.as;
  return as && FANOUT_VAR_RE.test(as) ? [as, `${as}_index`] : [];
}

/** The variables one step's key templates may use: the run's, and its branches' when it fans out. */
export function withBranchVars(declared: Set<string>, step: Pick<WorkflowStep, 'for_each'>): Set<string> {
  const extra = branchVarNames(step);
  return extra.length ? new Set([...declared, ...extra]) : declared;
}

const refsOf = (keys: string[]): string[] => keys.flatMap(k => [...k.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]!));

/** What is wrong with a join over `n` things (predecessors, or branches), as sentences that start with `at`. */
function joinErrors(join: WorkflowJoin, n: number, at: string, what: string): string[] {
  const errors: string[] = [];
  if (join.mode === 'count') {
    if (typeof join.count !== 'number') errors.push(`${at}: mode count needs count, how many of the ${what} must produce`);
    else if (!Number.isInteger(join.count) || join.count < 1 || join.count > n) errors.push(`${at}: count must be a whole number from 1 to ${n}, the number of ${what}, not ${join.count}`);
  } else if (join.count !== undefined) errors.push(`${at}: count goes with mode count`);
  if (join.mode === 'all' && join.rest !== undefined) errors.push(`${at}: rest says what happens to the ${what} still open once enough produced, so it goes with mode any or count`);
  return errors;
}

/** A fan-out's branch limit when it is missing or outside 1..FANOUT_MAX_BRANCHES; null when it is right or the step does not fan out. */
export function fanoutMaxFinding(step: Pick<WorkflowStep, 'id' | 'for_each'>): LimitFinding | null {
  const fe = step.for_each;
  if (!fe || (Number.isInteger(fe.max) && fe.max >= 1 && fe.max <= FANOUT_MAX_BRANCHES)) return null;
  return { code: 'FANOUT_MAX_RANGE', step: step.id, message: `step "${step.id}": for_each.max is required, a whole number from 1 to ${FANOUT_MAX_BRANCHES}, not ${fe.max}` };
}

/**
 * What the save refuses about the joins and fan-outs. `declaredRunVars` are the run's variables (declared,
 * built in, an event's, the loops' rounds); `resolved` the steps' effective signals; `keysOf` lists the
 * key templates of a signal (store.ts collectSignalKeys, handed over so this module does not import store.ts).
 */
export function fanoutErrors(
  def: DefLite, declaredRunVars: Set<string>, resolved: ResolvedLite[], keysOf: (s: Signal | 'none' | undefined) => string[],
): string[] {
  const errors: string[] = [];
  const byId = new Map(resolved.map(r => [r.stepId, r]));
  for (const step of def.steps) {
    const at = `step "${step.id}"`;
    if (step.join) {
      const n = (step.after ?? []).length;
      if (n < 2) errors.push(`${at}: join decides between two or more steps it comes after, and this step comes after ${n}`);
      else errors.push(...joinErrors(step.join, n, `${at}: join`, 'steps it comes after'));
    }
    const fe = step.for_each;
    if (!fe) continue;
    const kind = step.action?.kind ?? 'agent';
    if (kind !== 'agent' && kind !== 'ai' && kind !== 'workflow') errors.push(`${at}: for_each runs an agent step or an ai step once per item (or a sub-workflow step, one child run per item), not a ${kind} step`);
    if (!FANOUT_VAR_RE.test(fe.as)) errors.push(`${at}: for_each.as is a variable name (a letter, then letters, digits and _), not "${fe.as}"`);
    else for (const v of [fe.as, `${fe.as}_index`]) if (declaredRunVars.has(v)) errors.push(`${at}: for_each.as gives the variable {${v}}, which the run already has; choose another name`);
    if (!!fe.from_key === !!fe.from_var) errors.push(`${at}: for_each reads its list from exactly one of from_key (a record) and from_var (a run variable holding a JSON list)`);
    if (fe.from_var && !declaredRunVars.has(fe.from_var)) errors.push(`${at}: for_each.from_var names undeclared var "${fe.from_var}"`);
    for (const v of new Set(refsOf(fe.from_key ? [fe.from_key] : []))) if (!declaredRunVars.has(v)) errors.push(`${at}: for_each.from_key references undeclared var "{${v}}"`);
    const limit = fanoutMaxFinding(step);
    if (limit) errors.push(limit.message);
    else if (fe.join) errors.push(...joinErrors(fe.join, fe.max, `${at}: for_each.join`, 'branches (for_each.max)'));
    const r = byId.get(step.id);
    if (!r || !FANOUT_VAR_RE.test(fe.as)) continue;
    const mine = [fe.as, `${fe.as}_index`];
    // A sub-workflow step's branch is a child run of its own: its item reaches the child through the step's vars.
    const childVars = step.action?.kind === 'workflow' ? Object.values(step.action.vars ?? {}) : null;
    if (childVars && !refsOf(childVars).some(v => mine.includes(v))) {
      errors.push(`${at}: each branch starts the sub-workflow with its own item, so a value of the step's vars names {${fe.as}} or {${fe.as}_index}`);
    } else if (!childVars && !refsOf(keysOf(r.success_signal)).some(v => mine.includes(v))) {
      errors.push(`${at}: each branch needs its own output, so the step's success_signal (or an ai step's result_to_key) names {${fe.as}} or {${fe.as}_index}`);
    }
    if (refsOf([...keysOf(r.when), ...keysOf(r.required_to_function)]).some(v => mine.includes(v))) {
      errors.push(`${at}: when and required_to_function are read once for the step, before its branches exist, so they cannot name {${fe.as}} or {${fe.as}_index}`);
    }
  }
  // Every branch dispatch a run may make, over the loops around each fan-out step.
  const blocks = loopBlocks(def);
  let tasks = 0;
  for (const s of def.steps) {
    if (!s.for_each || !Number.isInteger(s.for_each.max)) continue;
    const agents = Array.isArray(s.agent) ? s.agent.length : 1;
    // A retry dispatches the failed branches again, so each attempt counts (security review of L4, F3).
    const attempts = 1 + (s.retry?.max ?? 0);
    tasks += loopsAround(def, s.id, blocks).reduce((p, l) => p * loopRoundLimit(l), 1) * s.for_each.max * agents * attempts;
  }
  if (tasks > FANOUT_MAX_TASKS) {
    errors.push(`the fan-outs may dispatch ${tasks} branches in one run (each for_each.max, times its agents, times the rounds of the loops around it, times 1 + its retry.max), more than ${FANOUT_MAX_TASKS}; lower a max, a retry's max or a loop's rounds`);
  }
  if (!def.loops?.length && def.steps.some(s => s.for_each && Number.isInteger(s.for_each.max) && s.for_each.max >= 1 && s.for_each.max <= FANOUT_MAX_BRANCHES)) {
    const worst = worstCaseLogEvents(def);
    if (worst > MAX_EVENTS_PER_RUN - 1) errors.push(`the fan-outs may write ${worst} events to the run's log, more than the ${MAX_EVENTS_PER_RUN - 1} it holds; lower a for_each.max or a retry's max`);
  }
  return errors;
}
