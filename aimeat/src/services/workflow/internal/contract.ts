/**
 * @file src/services/workflow/internal/contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow's contract, as a step that runs it as a sub-workflow sees it (workflow pipelines
 *   plan 5.4, landing L5): what it needs (its declared variables, and the records its steps read that no step
 *   of it writes) and what it produces (the records its steps write). Derived from the definition through the
 *   blueprint (blueprint.ts), never written by hand, so it cannot drift from what the steps do. Two versions'
 *   contracts compare into a diff, and the diff names what a parent workflow's steps would lose: a record a
 *   parent step reads that the new version no longer writes, a variable the step hands that the new version
 *   no longer takes, and a variable the new version requires that the step does not hand.
 *
 *   KEYS ARE TEMPLATES. A child writes `out.{topic}`; the parent hands `topic: "{subject}"`, so in the
 *   parent's terms the record is `out.{subject}`. toParentSpace rewrites a child's key into the parent's terms
 *   with the step's `vars`, and a break is a parent read that equals the rewritten key. A key the parent reads
 *   by another spelling is not matched; the contract says what is certain, not what is likely.
 *
 *   Pure: it reads only what it is given.
 * @structure WorkflowContract · ContractDiff · ContractBreak · deriveContract · diffContracts · toParentSpace ·
 *   stepReads · contractBreaks
 * @usage const diff = diffContracts(oldC, newC); const breaks = contractBreaks(parentDef, parentResolved, step, oldC, newC);
 * @version-history
 *   v1.1.0 -- 2026-12-09 -- actionReads is exported for the integrity check (integrity.ts; landing L6).
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L5).
 */
import { buildBlueprint } from '../blueprint.js';
import type { WorkflowDef, WorkflowStep, ResolvedStepSignals } from '../../../models/workflow-schemas.js';
import type { WorkflowChildAction } from '../../../models/workflow-subflow.js';

/** What a workflow needs and produces. Keys are templates in the workflow's own variables. */
export interface WorkflowContract {
  vars: Array<{ name: string; required: boolean }>;
  /** Records its steps read that none of its steps writes: what must be there before it runs. */
  reads: string[];
  /** Records its steps write. */
  writes: string[];
}

/** What changed between two versions' contracts. */
export interface ContractDiff {
  vars_added: string[];
  vars_removed: string[];
  /** Variables the new version requires (declared with no default) that the old one did not. */
  vars_now_required: string[];
  reads_added: string[];
  reads_removed: string[];
  writes_added: string[];
  writes_removed: string[];
}

/** What in the parent would break: the parent step and the record or variable. */
export interface ContractBreak {
  step: string;
  reason: 'reads-key-no-longer-written' | 'var-no-longer-accepted' | 'var-now-required';
  key?: string;
  var?: string;
}

type DefLite = Pick<WorkflowDef, 'id' | 'steps' | 'vars'> & Partial<Pick<WorkflowDef, 'loops'>>;

/** The records a step's own action reads, beside what its checks read (the blueprint's reads). The integrity check reads it too. */
export function actionReads(step: WorkflowStep): string[] {
  const a = step.action;
  const out: string[] = [];
  if (step.for_each?.from_key) out.push(step.for_each.from_key);
  if (!a) return out;
  if (a.kind === 'ai') out.push(...[a.prompt_key, a.audio_key, ...(a.input_keys ?? [])].filter((k): k is string => !!k));
  if (a.kind === 'extension') out.push(...Object.values(a.input_from ?? {}));
  if (a.kind === 'datapackage') out.push(a.from_key);
  if (a.kind === 'export-out') out.push(a.from);
  if (a.kind === 'human-input') out.push(...[a.reviews_key, a.about_key].filter((k): k is string => !!k));
  return out;
}

/** The records each step reads: its checks' keys and its action's. */
export function stepReads(def: DefLite, resolved: ResolvedStepSignals[]): Map<string, string[]> {
  const bp = buildBlueprint(def as WorkflowDef, resolved);
  const byId = new Map(def.steps.map(s => [s.id, s]));
  return new Map(bp.nodes.map(n => [n.stepId, [...new Set([...n.reads, ...actionReads(byId.get(n.stepId)!)])]]));
}

/**
 * The contract of a definition. `resolved` is what validateWorkflow resolved (the steps' effective signals);
 * `nested` adds, per sub-workflow step, the records its child writes, already in this definition's terms.
 */
export function deriveContract(def: DefLite, resolved: ResolvedStepSignals[], nested: Map<string, string[]> = new Map()): WorkflowContract {
  const bp = buildBlueprint(def as WorkflowDef, resolved);
  const writes = new Set<string>();
  for (const n of bp.nodes) for (const k of n.writes) writes.add(k);
  for (const ks of nested.values()) for (const k of ks) writes.add(k);
  const reads = new Set<string>();
  for (const ks of stepReads(def, resolved).values()) for (const k of ks) if (!writes.has(k)) reads.add(k);
  return {
    vars: (def.vars ?? []).map(v => ({ name: v.name, required: v.default === undefined })),
    reads: [...reads].sort(),
    writes: [...writes].sort(),
  };
}

const minus = (a: string[], b: string[]): string[] => { const s = new Set(b); return a.filter(x => !s.has(x)); };

/** What changed from `from` to `to`. */
export function diffContracts(from: WorkflowContract, to: WorkflowContract): ContractDiff {
  const fromVars = from.vars.map(v => v.name);
  const toVars = to.vars.map(v => v.name);
  const wasRequired = new Set(from.vars.filter(v => v.required).map(v => v.name));
  return {
    vars_added: minus(toVars, fromVars),
    vars_removed: minus(fromVars, toVars),
    vars_now_required: to.vars.filter(v => v.required && !wasRequired.has(v.name)).map(v => v.name),
    reads_added: minus(to.reads, from.reads),
    reads_removed: minus(from.reads, to.reads),
    writes_added: minus(to.writes, from.writes),
    writes_removed: minus(from.writes, to.writes),
  };
}

/** A child's key in the parent's terms: each `{v}` the step hands is replaced by the template it hands for it. */
export function toParentSpace(key: string, vars: Record<string, string> | undefined): string {
  return key.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, v: string) => (vars && Object.hasOwn(vars, v) ? vars[v]! : m));
}

/**
 * What in the parent breaks if the sub-workflow step `stepId` moves from the contract `from` to `to`: a parent
 * step that reads a record the child no longer writes, and the variables the step hands or must hand.
 */
export function contractBreaks(
  parent: DefLite, parentResolved: ResolvedStepSignals[], stepId: string, action: Pick<WorkflowChildAction, 'vars'>,
  from: WorkflowContract, to: WorkflowContract,
): ContractBreak[] {
  const out: ContractBreak[] = [];
  const gone = minus(from.writes, to.writes).map(k => toParentSpace(k, action.vars));
  if (gone.length) {
    for (const [sid, reads] of stepReads(parent, parentResolved)) {
      if (sid === stepId) continue;
      for (const key of gone) if (reads.includes(key)) out.push({ step: sid, reason: 'reads-key-no-longer-written', key });
    }
  }
  const accepted = new Set(to.vars.map(v => v.name));
  const handed = Object.keys(action.vars ?? {});
  for (const v of handed) if (!accepted.has(v)) out.push({ step: stepId, reason: 'var-no-longer-accepted', var: v });
  for (const v of to.vars) if (v.required && !handed.includes(v.name)) out.push({ step: stepId, reason: 'var-now-required', var: v.name });
  return out;
}
