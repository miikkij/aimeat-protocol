/**
 * @file src/services/workflow/internal/integrity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow's integrity: the loose ends a definition can have and still save (workflow pipelines
 *   plan 5.6, landing L6). Each finding is { severity, code, message, step?, loop?, subflow? }:
 *
 *   - DANGLING_INPUT: a record a step reads (its input check, its `when`, an ai step's input_keys or prompt_key,
 *     a fan-out's from_key, a feedback_key, a loop's while) that no step writes, no trigger event provides and no
 *     sub-workflow writes. A warning: the record may be one the person keeps (then it is the workflow's input).
 *     An ERROR when a step that comes after other steps waits for it in its input check (the pipeline expects a
 *     step before it to make it), or when the key names `{run}` or a loop's round, which nothing outside the run
 *     can have written.
 *   - UNREACHABLE (warning): a step that can never run (integrity-reach.ts).
 *   - UNUSED_OUTPUT (info): a step's output that no step reads, from a step that other steps come after. Only told.
 *   - NO_TIMEOUT (warning): a step without timeout_min, which waits the default.
 *   - LOOP_NO_MAX, LOOP_MAX_RANGE, LOOP_NESTED_PRODUCT, FANOUT_MAX_RANGE (errors): the limits a save refuses,
 *     from the same functions the save uses (loop-validation.ts, fanout-validation.ts).
 *   - CHILD_INPUT_MISSING (error): a sub-workflow step does not hand a variable its bound child requires, or the
 *     child reads a record this workflow writes only in a step the sub-workflow step does not come after.
 *   - CHILD_OUTPUT_MISSING (error): a step reads a record nothing here writes, which another kept version of a
 *     sub-workflow's child writes: the bound version no longer (or not yet) writes it.
 *   - CHECK_TOO_LARGE (warning): the keys were too many or too long to compare within the check's budget, so the four
 *     findings above that compare keys are not given (integrity-keys.ts).
 *
 *   KEYS ARE TEMPLATES. `{var}` and `*` stand for any text, so `out.{topic}` meets `out.*` and `out.{x}`: a read
 *   is provided when some write could be the same key. That errs towards "provided", so a finding is certain.
 *
 *   Pure: the sub-workflows' facts come in `children` (integrity-graph.ts reads them).
 * @structure IntegrityFinding · GraphNode · GraphChild · IntegrityGraph · ChildFacts · ReadRef · tooLargeFinding ·
 *   withoutKeyFindings · readsOf · writesOf · danglingReads · integrityFindings · findingsOfErrors (keysMayMeet and
 *   KeyMatcher are re-exported from integrity-keys.ts)
 * @usage const findings = integrityFindings(def, resolved, children);
 * @version-history
 *   v1.2.0 -- 2026-12-23 -- CHECK_TOO_LARGE also says that the sub-workflows have too many versions to read (security review portion 40).
 *   v1.1.0 -- 2026-12-09 -- Security review of L6, finding 2: keys are compared through one KeyMatcher per check
 *     (integrity-keys.ts: each pattern once, each pair once, a budget), each distinct read key once; past the budget
 *     the findings made by comparing keys are dropped and CHECK_TOO_LARGE (a warning) says so.
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L6).
 */
import type { WorkflowDef, WorkflowStep, ResolvedStepSignals, Signal } from '../../../models/workflow-schemas.js';
import { collectSignalKeys } from '../../workflow-authority/signal-keys.js';
import { actionReads } from './contract.js';
import { loopBlocks, loopMaxFinding, nestedLoopFindings } from './loop-validation.js';
import { fanoutMaxFinding } from './fanout-validation.js';
import { unreachableSteps } from './integrity-reach.js';
import { loopRoundVar } from '../../../models/workflow-loop.js';
import type { Blueprint, BlueprintNode } from '../blueprint.js';
import { KeyMatcher } from './integrity-keys.js';

// Whether two key templates can name one record: integrity-keys.ts, re-exported for the callers of this module.
export { keysMayMeet, KeyMatcher } from './integrity-keys.js';

export type IntegritySeverity = 'error' | 'warning' | 'info';

export interface IntegrityFinding {
  severity: IntegritySeverity;
  code: string;
  message: string;
  step?: string;
  loop?: string;
  /** A finding inside a sub-workflow: the path to it, `<step>/<workflow>@v<version>`, joined by ` > ` for deeper levels. */
  subflow?: string;
  /** The record a finding is about, as the key template the definition spells. */
  key?: string;
}

/** A step in the integrity graph (integrity-graph.ts): its blueprint node, its kind, its own timeout and the findings about it. */
export interface GraphNode extends BlueprintNode {
  kind: string;
  /** The step's own timeout_min, absent when it waits the default. */
  timeoutMin?: number;
  findings?: IntegrityFinding[];
}

/** A sub-workflow step's child as the graph shows it: the version the step is bound to, and its own graph when it was read. */
export interface GraphChild {
  step: string;
  workflow: string;
  version: number | null;
  latest_version?: number;
  organism?: string;
  ws?: string;
  graph?: IntegrityGraph;
  /** The caller does not read the child's workspace, so nothing of it is shown. */
  unreadable?: true;
  /** Why the child was not walked: the code of its finding (SUBFLOW_NOT_FOUND, SUBFLOW_VERSION_NOT_FOUND, SUBFLOW_CYCLE, SUBFLOW_DEPTH, SUBFLOW_TREE). */
  problem?: string;
}

/** The blueprint with each node's kind and findings, the sub-workflows' own graphs, and the findings of no one step. */
export interface IntegrityGraph extends Omit<Blueprint, 'nodes'> {
  nodes: GraphNode[];
  children?: GraphChild[];
  /** Findings about the workflow as a whole or a loop, not one step. */
  findings?: IntegrityFinding[];
}

/** What one sub-workflow step's bound child gives and needs, its keys already in this workflow's terms (contract.ts toParentSpace). */
export interface ChildFacts {
  step: string;
  /** `<workflow>@v<version>`, for the messages. */
  label: string;
  writes: string[];
  /** The records the child reads that nothing inside it writes, and whether a step there waits for one in its input check. */
  inputs: Array<{ key: string; gate: boolean }>;
  /** Variables the child requires (declared with no default) that the step does not hand. */
  missingVars: string[];
  /** Records other kept versions of the child write; read only when a step here reads a record nothing writes. */
  otherWrites?: string[];
}

/** One read of a record: by a step or a loop, and whether it is a step's input check. */
export interface ReadRef { key: string; gate: boolean; step?: string; loop?: string; via: 'input' | 'when' | 'action' | 'feedback' | 'while' }

type DefLite = Pick<WorkflowDef, 'steps' | 'trigger' | 'vars'> & Partial<Pick<WorkflowDef, 'loops'>>;
type ResolvedLite = Pick<ResolvedStepSignals, 'stepId' | 'success_signal' | 'required_to_function' | 'when' | 'deliverableKey'>;

const HUMAN_TIMEOUT_MIN = 1440;
const STEP_TIMEOUT_MIN = 60;

/** The codes a check decides by comparing keys: none of them is reported once the comparison budget ran out. */
const KEY_CODES = new Set(['DANGLING_INPUT', 'UNUSED_OUTPUT', 'CHILD_INPUT_MISSING', 'CHILD_OUTPUT_MISSING']);

/** The warning a check gives when it stopped comparing keys (integrity-keys.ts). */
export const tooLargeFinding = (m: KeyMatcher): IntegrityFinding => ({
  severity: 'warning', code: 'CHECK_TOO_LARGE',
  message: `${m.stopped
    ? 'The workflow\'s sub-workflows have too many versions to read them all'
    : `The workflow's record keys are too many or too long to compare them all (${m.pairs} pairs compared)`}, so this check does not say which records are read and never written, which outputs nobody reads, or what a sub-workflow lacks.`,
});

/** Without the key findings, once the matcher's budget ran out: none of them is decided on what was not compared. */
export function withoutKeyFindings(fs: IntegrityFinding[]): IntegrityFinding[] {
  // A finding about a key was decided by comparing keys; a child's missing variable was not, and stays.
  return fs.filter(f => !(KEY_CODES.has(f.code) && f.key !== undefined));
}

const keysOf = (s: Signal | 'none' | undefined): string[] => collectSignalKeys(s);

/** Every read of a record in the definition: the steps' checks and actions, their feedback records, and the loops' conditions. */
export function readsOf(def: DefLite, resolved: ResolvedLite[]): ReadRef[] {
  const byId = new Map(resolved.map(r => [r.stepId, r]));
  const out: ReadRef[] = [];
  for (const s of def.steps) {
    const r = byId.get(s.id);
    const input = r ? r.required_to_function : s.required_to_function;
    for (const key of keysOf(input)) out.push({ key, gate: true, step: s.id, via: 'input' });
    for (const key of keysOf(r?.when ?? s.when)) out.push({ key, gate: false, step: s.id, via: 'when' });
    for (const key of actionReads(s)) out.push({ key, gate: false, step: s.id, via: 'action' });
    if (s.feedback_key) out.push({ key: s.feedback_key, gate: false, step: s.id, via: 'feedback' });
  }
  for (const l of def.loops ?? []) {
    for (const key of keysOf(l.while)) out.push({ key, gate: false, loop: l.id, via: 'while' });
    if (l.feedback_key) out.push({ key: l.feedback_key, gate: false, loop: l.id, via: 'feedback' });
  }
  return out;
}

/** The records each step writes: its output check's keys, its deliverable, its action's result or answer key, and a sub-workflow's. */
export function writesOf(def: DefLite, resolved: ResolvedLite[], children: Map<string, ChildFacts> = new Map()): Map<string, string[]> {
  const byId = new Map(resolved.map(r => [r.stepId, r]));
  const out = new Map<string, string[]>();
  for (const s of def.steps) {
    const r = byId.get(s.id);
    const a = s.action;
    const keys = new Set<string>(keysOf(r?.success_signal ?? s.success_signal));
    if (r?.deliverableKey) keys.add(r.deliverableKey);
    if (a && (a.kind === 'ai' || a.kind === 'extension') && a.result_to_key) keys.add(a.result_to_key);
    if (a?.kind === 'human-input' && a.answer_to_key) keys.add(a.answer_to_key);
    for (const k of children.get(s.id)?.writes ?? []) keys.add(k);
    out.set(s.id, [...keys]);
  }
  return out;
}

/** The keys a step's output is (its deliverable and its action's result or answer), the ones UNUSED_OUTPUT asks about. */
function outputsOf(s: WorkflowStep, r: ResolvedLite | undefined): string[] {
  const a = s.action;
  const keys = new Set<string>();
  if (r?.deliverableKey) keys.add(r.deliverableKey);
  if (a && (a.kind === 'ai' || a.kind === 'extension') && a.result_to_key) keys.add(a.result_to_key);
  if (a?.kind === 'human-input' && a.answer_to_key) keys.add(a.answer_to_key);
  return [...keys];
}

/** Whether the trigger provides this key: a memory write it fires on, or a key built from the event's own variables. */
function triggerProvides(def: DefLite, key: string, m: KeyMatcher): boolean {
  if (/\{event_[a-zA-Z0-9_]+\}/.test(key)) return true;
  const t = def.trigger;
  return t?.kind === 'event' && t.on === 'memory.write' && typeof t.match?.key === 'string' && m.meet(t.match.key, key);
}

/**
 * The reads nothing in the workflow provides: no step or sub-workflow writes them and the trigger does not give them.
 * Each distinct read key is compared once, with each distinct write key, through `m` and its budget.
 */
export function danglingReads(def: DefLite, resolved: ResolvedLite[], children: Map<string, ChildFacts> = new Map(), m = new KeyMatcher()): ReadRef[] {
  const writes = [...new Set([...writesOf(def, resolved, children).values()].flat())];
  const provided = new Map<string, boolean>();
  const isProvided = (key: string): boolean => {
    let v = provided.get(key);
    if (v === undefined) { v = triggerProvides(def, key, m) || writes.some(w => m.meet(key, w)); provided.set(key, v); }
    return v;
  };
  return readsOf(def, resolved).filter(r => !isProvided(r.key));
}

/** The steps from which `to` is reached along the `after` edges (its ancestors), `to` left out. */
function ancestorsOf(steps: WorkflowStep[], to: string): Set<string> {
  const byId = new Map(steps.map(s => [s.id, s]));
  const seen = new Set<string>();
  const queue = [...(byId.get(to)?.after ?? [])];
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    queue.push(...(byId.get(id)!.after ?? []));
  }
  return seen;
}

/** Whether a key template names the run itself or a loop's round, which nothing outside the run can have written. */
function runScoped(def: DefLite, key: string): boolean {
  return key.includes('{run}') || (def.loops ?? []).some(l => key.includes(`{${loopRoundVar(l.id)}}`));
}

const where = (r: ReadRef): string => (r.step ? `step "${r.step}"` : `loop "${r.loop}"`);

/**
 * Every finding of one definition (see the file comment). `children` are the facts of its sub-workflow steps; a
 * sub-workflow's own findings are added by integrity-graph.ts.
 */
export function integrityFindings(
  def: DefLite, resolved: ResolvedLite[], children: Map<string, ChildFacts> = new Map(),
  /** `matcher`: the check's key comparisons and their budget (integrity-keys.ts); `dangling`: danglingReads already computed with it. */
  opts: { matcher?: KeyMatcher; dangling?: ReadRef[] } = {},
): IntegrityFinding[] {
  const m = opts.matcher ?? new KeyMatcher();
  const meet = (a: string, b: string): boolean => m.meet(a, b);
  const out: IntegrityFinding[] = [];
  const byStep = new Map(def.steps.map(s => [s.id, s]));
  const writes = writesOf(def, resolved, children);

  // The limits a save refuses, from the save's own functions.
  for (const l of def.loops ?? []) { const f = loopMaxFinding(l); if (f) out.push({ severity: 'error', ...f }); }
  const blocks = loopBlocks(def);
  const loops = new Map((def.loops ?? []).map(l => [l.id, l]));
  for (const f of nestedLoopFindings([...blocks.entries()], loops)) out.push({ severity: 'error', ...f });
  for (const s of def.steps) { const f = fanoutMaxFinding(s); if (f) out.push({ severity: 'error', ...f }); }

  // Records read that nothing provides; a read another kept version of a child writes is that child's missing output.
  for (const r of opts.dangling ?? danglingReads(def, resolved, children, m)) {
    const owner = [...children.values()].find(c => (c.otherWrites ?? []).some(w => meet(r.key, w)));
    if (owner) {
      out.push({ severity: 'error', code: 'CHILD_OUTPUT_MISSING', key: r.key, ...(r.step ? { step: r.step } : { loop: r.loop }),
        message: `${where(r)} reads "${r.key}", which step "${owner.step}" no longer gets: ${owner.label} does not write it, and another kept version of that workflow does. Bind the step to a version that writes it, or stop reading it.` });
      continue;
    }
    const step = r.step ? byStep.get(r.step) : undefined;
    const error = (r.gate && !!step?.after?.length) || runScoped(def, r.key);
    out.push({
      severity: error ? 'error' : 'warning', code: 'DANGLING_INPUT', key: r.key, ...(r.step ? { step: r.step } : { loop: r.loop }),
      message: error
        ? `${where(r)} needs "${r.key}", and no step of this workflow writes it${runScoped(def, r.key) ? ' (the key names this run, so it cannot exist before it)' : ', so its input check fails every run'}. Check the key's spelling against the step that should write it.`
        : `${where(r)} reads "${r.key}", which no step of this workflow writes and its trigger does not give. It must exist before the run starts, or a key is misspelled.`,
    });
  }

  // Steps that can never run.
  for (const u of unreachableSteps(def, resolved)) {
    const message = u.reason === 'option-not-offered'
      ? `step "${u.step}" can never run: its when asks for the answer "${u.option}", which the question of step "${u.question}" does not offer.`
      : u.reason === 'after-unreachable'
        ? `step "${u.step}" can never run: every step it comes after can never run.`
        : `step "${u.step}" can never run: the conditions on the way to it ask the same question for two different answers.`;
    out.push({ severity: 'warning', code: 'UNREACHABLE', step: u.step, message });
  }

  // Outputs nobody reads, from steps that other steps come after (a last step's output is the workflow's result).
  const reads = readsOf(def, resolved);
  const childInputs = [...children.values()].flatMap(c => c.inputs.map(i => ({ ...i, step: c.step })));
  const byResolved = new Map(resolved.map(r => [r.stepId, r]));
  for (const s of def.steps) {
    if (!def.steps.some(o => (o.after ?? []).includes(s.id))) continue;
    const outputs = outputsOf(s, byResolved.get(s.id));
    if (!outputs.length) continue;
    const used = reads.some(r => r.step !== s.id && outputs.some(o => meet(r.key, o)))
      || childInputs.some(i => i.step !== s.id && outputs.some(o => meet(i.key, o)));
    if (!used) {
      out.push({ severity: 'info', code: 'UNUSED_OUTPUT', step: s.id, key: outputs[0],
        message: s.action?.kind === 'human-input'
          ? `the answer to step "${s.id}" ("${outputs[0]}") is read by no step: the steps after it run whatever the answer is.`
          : `step "${s.id}" writes "${outputs[0]}", and no step reads it. Steps come after it, so its output may be meant for them.` });
    }
  }

  // Steps that wait the default time.
  for (const s of def.steps) {
    if (typeof s.timeout_min === 'number') continue;
    const minutes = s.action?.kind === 'human-input' ? HUMAN_TIMEOUT_MIN : STEP_TIMEOUT_MIN;
    out.push({ severity: 'warning', code: 'NO_TIMEOUT', step: s.id,
      message: `step "${s.id}" has no timeout_min, so it waits the default ${minutes} minutes. Set the time the step's work really needs.` });
  }

  // Sub-workflows: what each bound child needs that this workflow does not give it in time.
  for (const c of children.values()) {
    if (c.missingVars.length) {
      out.push({ severity: 'error', code: 'CHILD_INPUT_MISSING', step: c.step,
        message: `step "${c.step}" runs ${c.label}, which needs ${c.missingVars.map(v => `"${v}"`).join(', ')} in the step's vars.` });
    }
    const before = ancestorsOf(def.steps, c.step);
    for (const i of c.inputs) {
      const writers = [...writes.entries()].filter(([sid, ks]) => sid !== c.step && ks.some(k => meet(i.key, k))).map(([sid]) => sid);
      if (!writers.length || writers.some(w => before.has(w))) continue;
      out.push({ severity: 'error', code: 'CHILD_INPUT_MISSING', step: c.step, key: i.key,
        message: `step "${c.step}" runs ${c.label}, which reads "${i.key}"; step "${writers[0]}" writes it, but step "${c.step}" does not come after it, so the sub-workflow may start before the record exists. Add "${writers[0]}" to the step's after.` });
    }
  }
  // Past the comparison budget nothing found by comparing keys is certain: those findings go, and the check says why.
  return m.exhausted ? [...withoutKeyFindings(out), tooLargeFinding(m)] : out;
}

/**
 * The refusals of validateWorkflow as findings, for a definition that no longer saves as it is (an offer
 * changed): each an error, coded where its sentence says what it is.
 */
export function findingsOfErrors(errors: string[]): IntegrityFinding[] {
  return errors.map((message) => {
    const step = /^step "([^"]+)"/.exec(message)?.[1];
    const loop = /^loop "([^"]+)"/.exec(message)?.[1];
    const code = /^dependency cycle/.test(message) ? 'CYCLE'
      : /"after" references unknown step/.test(message) ? 'UNKNOWN_PREDECESSOR'
        : /undeclared var/.test(message) ? 'UNDECLARED_VAR' : 'INVALID';
    return { severity: 'error' as const, code, message, ...(step ? { step } : {}), ...(loop ? { loop } : {}) };
  });
}
