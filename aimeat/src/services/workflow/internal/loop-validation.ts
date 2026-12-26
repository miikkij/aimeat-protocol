/**
 * @file src/services/workflow/internal/loop-validation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The blocks of a workflow's loops and what a save refuses about them (models/workflow-loop.ts;
 *   workflow pipelines plan 5.2, landing L3). A loop's block is every step reachable from `first` along
 *   the `after` edges from which `last` is reachable, both included. Two blocks are nested or disjoint;
 *   the limits of nested loops multiply to at most LOOP_MAX_ROUNDS; a step outside a block that depends
 *   on a step inside it comes after the block's last step, so it never runs in the middle of a round.
 *   Pure: it reads only the definition it is given, so the engine, the blueprint and preflight share it.
 * @structure loopBlock · loopBlocks · loopsAround · innermostLoop · loopRoundLimit · maxRounds · stepRound ·
 *   loopVarNames · LimitFinding · loopMaxFinding · nestedLoopFindings · loopErrors
 * @usage const errors = loopErrors(input, declaredVars, collectSignalKeys);
 * @version-history
 *   v1.3.0 -- 2026-12-09 -- loopMaxFinding and nestedLoopFindings: the round limits loopErrors refuses, with a code, so the
 *     integrity check (integrity.ts) reports them from the same code; loopErrors' sentences and their order are unchanged (L6).
 *   v1.2.0 -- 2026-12-08 -- worstCaseLogEvents counts a fan-out step's branches: its max, in every attempt and round (L4).
 *   v1.1.0 -- 2026-12-08 -- worstCaseLogEvents: the save refuses loops that may write more events than a run's
 *     log holds (security review of L3, finding 4).
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L3).
 */
import { LOOP_MAX_ROUNDS, loopRoundVar, type WorkflowLoop } from '../../../models/workflow-loop.js';
import { MAX_EVENTS_PER_RUN } from './run-log-chain.js';
import type { Signal, WorkflowStep } from '../../../models/workflow-schemas.js';

type StepLite = Pick<WorkflowStep, 'id' | 'after'> & { retry?: { max: number }; for_each?: { max: number } };
type DefLite = { steps: StepLite[]; loops?: WorkflowLoop[] };

/** The steps from which `to` is reachable going down the `after` edges, `to` included. */
function ancestorsOf(steps: StepLite[], to: string): Set<string> {
  const byId = new Map(steps.map(s => [s.id, s]));
  const seen = new Set<string>([to]);
  const queue = [to];
  while (queue.length) {
    for (const dep of byId.get(queue.shift()!)?.after ?? []) if (byId.has(dep) && !seen.has(dep)) { seen.add(dep); queue.push(dep); }
  }
  return seen;
}

/** The steps reachable from `from` along the `after` edges (its dependents, theirs, ...), `from` included. */
function descendantsOf(steps: StepLite[], from: string): Set<string> {
  const seen = new Set<string>([from]);
  const queue = [from];
  while (queue.length) {
    const id = queue.shift()!;
    for (const s of steps) if ((s.after ?? []).includes(id) && !seen.has(s.id)) { seen.add(s.id); queue.push(s.id); }
  }
  return seen;
}

/** A loop's block in definition order, or null when `last` is not reachable from `first` (or either is unknown). */
export function loopBlock(steps: StepLite[], first: string, last: string): string[] | null {
  if (!steps.some(s => s.id === first) || !steps.some(s => s.id === last)) return null;
  const down = descendantsOf(steps, first);
  if (!down.has(last)) return null;
  const up = ancestorsOf(steps, last);
  return steps.filter(s => down.has(s.id) && up.has(s.id)).map(s => s.id);
}

/** Every loop's block, by loop id; a loop whose block cannot be formed is left out. */
export function loopBlocks(def: DefLite): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const l of def.loops ?? []) {
    const b = loopBlock(def.steps, l.first, l.last);
    if (b) out.set(l.id, b);
  }
  return out;
}

/** The loops whose block holds this step, innermost (smallest block) first. */
export function loopsAround(def: DefLite, stepId: string, blocks = loopBlocks(def)): WorkflowLoop[] {
  return (def.loops ?? []).filter(l => blocks.get(l.id)?.includes(stepId))
    .sort((a, b) => (blocks.get(a.id)!.length - blocks.get(b.id)!.length));
}

/** The innermost loop whose block holds this step, or undefined outside every loop. */
export function innermostLoop(def: DefLite, stepId: string, blocks = loopBlocks(def)): WorkflowLoop | undefined {
  return loopsAround(def, stepId, blocks)[0];
}

/** The most rounds a loop may run before any extra rounds: a `for` loop's numeric count, else its max. */
export function loopRoundLimit(l: WorkflowLoop): number {
  if (l.kind === 'for' && typeof l.count === 'number') return l.count;
  return typeof l.max === 'number' ? l.max : 1;
}

/** The most times any one step may run in a run, over the loops around it (1 when there are no loops). */
export function maxRounds(def: DefLite): number {
  const blocks = loopBlocks(def);
  let most = 1;
  for (const s of def.steps) most = Math.max(most, loopsAround(def, s.id, blocks).reduce((p, l) => p * loopRoundLimit(l), 1));
  return most;
}

/** The round a step of a run is in: its innermost loop's round, 0 outside every loop. */
export function stepRound(run: { defSnapshot: DefLite; loops?: Record<string, { round: number }> }, stepId: string, blocks = loopBlocks(run.defSnapshot)): number {
  const l = innermostLoop(run.defSnapshot, stepId, blocks);
  return l ? (run.loops?.[l.id]?.round ?? 1) : 0;
}

/** The most events one run of a step writes to the log: started, answered or produced, a failure, a question's move, and two per retry. */
const EVENTS_PER_STEP_RUN = 4;
/** The most events one branch of a fan-out step writes per attempt: dispatched, then produced, failed or skipped. */
const EVENTS_PER_BRANCH_RUN = 2;

/**
 * The most events a run of this definition may write to its log (run-log.ts), counting every step as run
 * as many times as the loops around it allow, each retry it may take, every loop round's start, and the
 * run's start and end. A while loop's rounds the owner adds later are not counted: the log's cap stops
 * such a run (run-log.ts stopForFullLog).
 */
export function worstCaseLogEvents(def: DefLite): number {
  const blocks = loopBlocks(def);
  let events = 4;
  for (const s of def.steps) {
    const runs = loopsAround(def, s.id, blocks).reduce((p, l) => p * loopRoundLimit(l), 1);
    events += runs * (EVENTS_PER_STEP_RUN + 2 * (s.retry?.max ?? 0));
    // A fan-out step: each branch's dispatch and its end, in every attempt (engine-fanout.ts, run-log-branches.ts).
    if (s.for_each) events += runs * (1 + (s.retry?.max ?? 0)) * s.for_each.max * EVENTS_PER_BRANCH_RUN;
  }
  for (const l of def.loops ?? []) {
    const b = blocks.get(l.id);
    if (!b) continue;
    const rounds = (def.loops ?? []).filter(o => blocks.get(o.id)?.length && b.every(x => blocks.get(o.id)!.includes(x)))
      .reduce((p, o) => p * loopRoundLimit(o), 1);
    events += rounds + 2;
  }
  return events;
}

/** The round variables a definition's loops give its key templates. */
export function loopVarNames(loops: WorkflowLoop[] | undefined): string[] {
  return (loops ?? []).map(l => loopRoundVar(l.id));
}

/** Is this leaf tree free of `llm` leaves? */
function deterministic(s: Signal): boolean {
  if ('all' in s) return s.all.every(deterministic);
  if ('any' in s) return s.any.every(deterministic);
  if ('when' in s) return deterministic(s.when) && deterministic(s.then);
  return !('kind' in s && s.kind === 'llm');
}

/**
 * A limit a save refuses, with a code a caller can test: the save (loopErrors, fanout-validation.ts) words its
 * refusal with `message`, and the integrity check (integrity.ts) reports the same finding by `code`.
 */
export interface LimitFinding { code: 'LOOP_NO_MAX' | 'LOOP_MAX_RANGE' | 'LOOP_NESTED_PRODUCT' | 'FANOUT_MAX_RANGE'; message: string; loop?: string; step?: string }

/** A loop's own round limit: missing, or outside 1..LOOP_MAX_ROUNDS. Null when it is right. */
export function loopMaxFinding(l: WorkflowLoop): LimitFinding | null {
  const at = `loop "${l.id}"`;
  if (typeof l.max !== 'number') return { code: 'LOOP_NO_MAX', loop: l.id, message: `${at}: max is required, the most rounds the loop may run (1 to ${LOOP_MAX_ROUNDS})` };
  if (!Number.isInteger(l.max) || l.max < 1 || l.max > LOOP_MAX_ROUNDS) return { code: 'LOOP_MAX_RANGE', loop: l.id, message: `${at}: max must be a whole number from 1 to ${LOOP_MAX_ROUNDS}, not ${l.max}` };
  return null;
}

/** Nested loops whose limits multiply past LOOP_MAX_ROUNDS. `list` is each loop's block, in the definition's order. */
export function nestedLoopFindings(list: Array<[string, string[]]>, byId: Map<string, WorkflowLoop>): LimitFinding[] {
  const out: LimitFinding[] = [];
  for (const [id, block] of list) {
    const around = list.filter(([, other]) => block.every(x => other.includes(x))).map(([oid]) => byId.get(oid)!);
    const product = around.reduce((p, l) => p * (typeof l.max === 'number' ? l.max : 1), 1);
    if (around.length > 1 && product > LOOP_MAX_ROUNDS) {
      out.push({ code: 'LOOP_NESTED_PRODUCT', loop: id, message: `loop "${id}": the loops around it (${around.map(l => l.id).join(', ')}) may run ${product} rounds together, more than ${LOOP_MAX_ROUNDS}; lower their max` });
    }
  }
  return out;
}

/**
 * What a save refuses about the loops, one sentence each. `declaredVars` are the variables a key template
 * may use (the round variables included); `keysOf` lists the key templates of a signal (store.ts
 * collectSignalKeys, handed over so this module does not import store.ts).
 */
export function loopErrors(
  def: DefLite & { vars?: Array<{ name: string }> }, declaredVars: Set<string>, keysOf: (s: Signal) => string[],
): string[] {
  const loops = def.loops ?? [];
  if (!loops.length) return [];
  const errors: string[] = [];
  const ids = new Set(def.steps.map(s => s.id));
  const varRefs = (t: string): string[] => [...t.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]!);
  const seen = new Set<string>();
  const blocks = new Map<string, string[]>();
  for (const l of loops) {
    const at = `loop "${l.id}"`;
    if (seen.has(l.id)) errors.push(`${at}: another loop has the same id`);
    seen.add(l.id);
    if ((def.vars ?? []).some(v => v.name === loopRoundVar(l.id))) errors.push(`${at}: a declared variable is named ${loopRoundVar(l.id)}, which is this loop's round; rename one of them`);
    if (!ids.has(l.first)) errors.push(`${at}: first names no step of this workflow ("${l.first}")`);
    if (!ids.has(l.last)) errors.push(`${at}: last names no step of this workflow ("${l.last}")`);
    if (ids.has(l.first) && ids.has(l.last)) {
      const block = loopBlock(def.steps, l.first, l.last);
      if (!block) errors.push(`${at}: step "${l.last}" does not come after step "${l.first}" along the after dependencies, so there is no block of steps to repeat`);
      else blocks.set(l.id, block);
    }
    const limit = loopMaxFinding(l);
    if (limit) errors.push(limit.message);
    if (l.kind === 'for') {
      if (l.while) errors.push(`${at}: a for loop runs count rounds and has no while condition; use kind "while" for a condition`);
      if (l.count === undefined) errors.push(`${at}: a for loop needs count, the number of rounds: a number, or a declared variable such as "{rounds}"`);
      else if (typeof l.count === 'number') {
        if (!Number.isInteger(l.count) || l.count < 1) errors.push(`${at}: count must be a whole number of at least 1, not ${l.count}`);
        else if (typeof l.max === 'number' && l.count > l.max) errors.push(`${at}: count ${l.count} is more than max ${l.max}`);
      } else {
        const m = /^\{([a-zA-Z0-9_]+)\}$/.exec(l.count);
        if (!m) errors.push(`${at}: count is a number or one variable written "{name}", not "${l.count}"`);
        else if (!(def.vars ?? []).some(v => v.name === m[1])) errors.push(`${at}: count references undeclared var "{${m[1]}}"`);
      }
    } else {
      if (l.count !== undefined) errors.push(`${at}: a while loop has no count; it runs while its condition holds, up to max rounds`);
      if (!l.while) errors.push(`${at}: a while loop needs while, the condition that runs another round (the same grammar as a step's when)`);
      else {
        if (!deterministic(l.while)) errors.push(`${at}: the while condition is deterministic; an llm leaf would ask a model every round`);
        for (const v of new Set(keysOf(l.while).flatMap(varRefs))) if (!declaredVars.has(v)) errors.push(`${at}: while references undeclared var "{${v}}"`);
      }
    }
    for (const v of new Set(varRefs(l.feedback_key ?? ''))) if (!declaredVars.has(v)) errors.push(`${at}: feedback_key references undeclared var "{${v}}"`);
  }

  // Blocks are nested or disjoint, and no two loops repeat the same block.
  const list = [...blocks.entries()];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const [a, A] = list[i]!; const [b, B] = list[j]!;
      const shared = A.filter(x => B.includes(x));
      if (!shared.length) continue;
      if (shared.length === A.length && shared.length === B.length) errors.push(`loops "${a}" and "${b}" repeat the same block of steps; nest one inside the other with a smaller block, or keep one`);
      else if (shared.length !== A.length && shared.length !== B.length) errors.push(`loops "${a}" and "${b}" share steps (${shared.slice(0, 5).join(', ')}) but neither holds the other; loops are nested or apart`);
    }
  }

  // The limits of nested loops multiply: a step inside three loops runs up to the product of their limits.
  const byId = new Map(loops.map(l => [l.id, l]));
  for (const f of nestedLoopFindings(list, byId)) errors.push(f.message);

  // What the loops may write to the run's log at most must fit in it, or the run would stop with a full log.
  if (!errors.length) {
    const worst = worstCaseLogEvents(def);
    if (worst > MAX_EVENTS_PER_RUN - 1) {
      errors.push(`the loops may write ${worst} events to the run's log, more than the ${MAX_EVENTS_PER_RUN - 1} it holds; lower the loops' max or count, or put fewer steps in their blocks`);
    }
  }

  // A step outside a block that depends on a step inside it waits for the block's last step.
  for (const [id, block] of list) {
    const l = byId.get(id)!;
    const afterLast = descendantsOf(def.steps, l.last);
    for (const s of def.steps) {
      if (block.includes(s.id)) continue;
      const inside = (s.after ?? []).filter(d => block.includes(d));
      if (inside.length && !afterLast.has(s.id)) {
        errors.push(`step "${s.id}" depends on step "${inside[0]}" inside loop "${id}" but not on its last step "${l.last}", so it would run in the middle of a round; make it come after "${l.last}"`);
      }
    }
  }
  return errors;
}
