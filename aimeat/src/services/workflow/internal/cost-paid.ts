/**
 * @file src/services/workflow/internal/cost-paid.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which steps of a workflow spend the owner's AI, and how often they may run in one run
 *   (workflow pipelines plan, landing L4b; decision 2026-12-08 "Maksullisten silmukoiden ja haarojen
 *   kulusuojat"). Pure: it reads only the definition and its resolved signals.
 *
 *   A PAID STEP is an ai step (its model call), or a step whose success_signal, required_to_function or
 *   `when` has an `llm` leaf (the node's model judges it); an agent step's checks may come from its offer,
 *   so the resolved signals are read too. A loop's `while` cannot hold an llm leaf (loop-validation.ts).
 *   A PAID REPETITION is a loop whose block holds a paid step, or a fan-out (for_each) step that is paid.
 *
 *   HOW OFTEN. One execution of a step is one round of the loops around it (their limits multiplied, a
 *   while loop at its max, a for loop at its count or max) times its branches (for_each.max). An
 *   execution makes one model call for an ai step and one judge call per llm leaf, in each attempt
 *   (1 + retry.max). The worst case counts every one of them. Rounds an owner adds at a loop's limit
 *   question are not counted: that question asks a person first.
 * @structure hasLlmLeaf · llmLeafCount · PaidStep · paidSteps(def, resolved) · paidRepetitions(def, paidIds)
 *   · repeated(def, stepId) · maxPaidCalls(paid) · needsConfirmation(paid) · structureOf(def, paid) · maxAgentTasks(def)
 * @usage const paid = paidSteps(def, resolved); if (paidRepetitions(def, paid).length) { ... }
 * @version-history
 *   2026-12-23 -- Comment: which model structureOf names for a step with a role or a provider (security review portion 39).
 *   v1.2.0 -- 2026-12-12 -- A function step is a paid step, priced from past runs (AI functions phase 2).
 *   v1.1.0 -- 2026-12-08 -- structureOf: what a cost confirmation holds for, so a moving price does not ask again; it
 *     names the model as it resolves and the judge model (security review of L4b, F3).
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4b).
 */
import { createHash } from 'node:crypto';
import { stableStringify } from '../../../utils/stable-json.js';
import type { ResolvedStepSignals, Signal, WorkflowStep } from '../../../models/workflow-schemas.js';
import type { WorkflowLoop } from '../../../models/workflow-loop.js';
import { COST_CONFIRM_ABOVE } from '../../../models/workflow-cost.js';
import { loopBlocks, loopsAround, loopRoundLimit } from './loop-validation.js';

type DefLite = { steps: WorkflowStep[]; loops?: WorkflowLoop[] };
type ResolvedLite = Pick<ResolvedStepSignals, 'stepId' | 'success_signal' | 'required_to_function' | 'when'>;

/** How many `llm` leaves a signal tree has. */
export function llmLeafCount(signal: Signal | 'none' | undefined): number {
  if (!signal || signal === 'none') return 0;
  if ('all' in signal) return signal.all.reduce((n, s) => n + llmLeafCount(s), 0);
  if ('any' in signal) return signal.any.reduce((n, s) => n + llmLeafCount(s), 0);
  if ('when' in signal) return llmLeafCount(signal.when) + llmLeafCount(signal.then);
  return 'kind' in signal && signal.kind === 'llm' ? 1 : 0;
}

/** Has this signal tree an `llm` leaf? */
export const hasLlmLeaf = (signal: Signal | 'none' | undefined): boolean => llmLeafCount(signal) > 0;

/** One paid step and how often it may run in one run. */
export interface PaidStep {
  id: string;
  /** An ai step: one model call per execution and attempt. */
  ai: boolean;
  /** The llm leaves of its checks: one judge call each per execution and attempt. */
  llmLeaves: number;
  /** The limits of the loops around it, multiplied (1 outside every loop). */
  rounds: number;
  /** Its for_each.max (1 for a step that does not fan out). */
  branches: number;
  /** 1 + its retry.max. */
  attempts: number;
  /** Inside a loop's block, or a fan-out itself. */
  repeated: boolean;
  /** The ids of the loops around it, innermost first. */
  loops: string[];
}

/** Is this step inside a loop's block, or a fan-out step itself? */
export function repeated(def: DefLite, stepId: string, blocks = loopBlocks(def)): boolean {
  return !!def.steps.find(s => s.id === stepId)?.for_each || loopsAround(def, stepId, blocks).length > 0;
}

/**
 * The paid steps of a definition, in its order. `resolved` adds the checks an agent step takes from its
 * offer; a step's own signals count in any case.
 */
export function paidSteps(def: DefLite, resolved: ResolvedLite[] = []): PaidStep[] {
  const blocks = loopBlocks(def);
  const byId = new Map(resolved.map(r => [r.stepId, r]));
  const out: PaidStep[] = [];
  for (const s of def.steps) {
    const r = byId.get(s.id);
    // The resolved checks are the step's own when it has them, else its offer's; the larger count is the one that runs.
    const own = llmLeafCount(s.success_signal) + llmLeafCount(s.required_to_function) + llmLeafCount(s.when);
    const res = r ? llmLeafCount(r.success_signal) + llmLeafCount(r.required_to_function) + llmLeafCount(r.when) : 0;
    const llmLeaves = Math.max(own, res);
    // A function step calls a model as the ai step does (engine-function-step.ts); its price comes from past runs.
    const ai = s.action?.kind === 'ai' || s.action?.kind === 'function';
    if (!ai && llmLeaves === 0) continue;
    const around = loopsAround(def, s.id, blocks);
    out.push({
      id: s.id, ai, llmLeaves,
      rounds: around.reduce((p, l) => p * loopRoundLimit(l), 1),
      branches: s.for_each?.max ?? 1,
      attempts: 1 + (s.retry?.max ?? 0),
      repeated: !!s.for_each || around.length > 0,
      loops: around.map(l => l.id),
    });
  }
  return out;
}

/** A loop whose block holds a paid step, or a paid fan-out step, with the paid steps it repeats. */
export interface PaidRepetition { kind: 'loop' | 'for_each'; id: string; paid_steps: string[] }

/** The paid repetitions of a definition: its loops first, in their order, then its paid fan-out steps. */
export function paidRepetitions(def: DefLite, paid: PaidStep[]): PaidRepetition[] {
  const blocks = loopBlocks(def);
  const out: PaidRepetition[] = [];
  for (const l of def.loops ?? []) {
    const inBlock = paid.filter(p => blocks.get(l.id)?.includes(p.id)).map(p => p.id);
    if (inBlock.length) out.push({ kind: 'loop', id: l.id, paid_steps: inBlock });
  }
  for (const p of paid) if (def.steps.find(s => s.id === p.id)?.for_each) out.push({ kind: 'for_each', id: p.id, paid_steps: [p.id] });
  return out;
}

/** The paid calls one execution of a paid step makes: its model call and its judge calls. */
export const callsPerExecution = (p: PaidStep): number => (p.ai ? 1 : 0) + p.llmLeaves;

/** The most paid calls a run may make: every paid step, every round, branch and attempt. */
export function maxPaidCalls(paid: PaidStep[]): number {
  return paid.reduce((n, p) => n + callsPerExecution(p) * p.rounds * p.branches * p.attempts, 0);
}

/** The paid steps of a repetition that may run more than COST_CONFIRM_ABOVE times in a run (rounds times branches). */
export function needsConfirmation(paid: PaidStep[]): PaidStep[] {
  return paid.filter(p => p.repeated && p.rounds * p.branches > COST_CONFIRM_ABOVE);
}

/**
 * The structure a cost confirmation holds for: each loop's kind, block ends and limits, and each paid step with
 * what makes it cost (its model call and judge calls, its rounds, branches and attempts, its model and provider).
 * sha256 of its canonical JSON. A new price from past runs does not change it; more rounds, more branches, another
 * paid step or another model does.
 */
export function structureOf(def: DefLite, paid: PaidStep[], chatModel?: string): string {
  const loops = (def.loops ?? []).map(l => ({ id: l.id, kind: l.kind, first: l.first, last: l.last, max: l.max ?? null, count: l.count ?? null }));
  const steps = paid.map(p => {
    const a = def.steps.find(s => s.id === p.id)?.action;
    const ai = a?.kind === 'ai' ? a : undefined;
    // The model as a run would ask for it (the owner's chat model when the step names none), and the judge's
    // model when the step's checks have an llm leaf (security review of L4b, F3). A step that names a role or a
    // provider and no model keeps the chat model here, though its price is of its own model (cost-estimate.ts): the
    // hash of a workflow confirmed before stays the same, so its owner is not asked again.
    return { id: p.id, ai: p.ai, llm: p.llmLeaves, rounds: p.rounds, branches: p.branches, attempts: p.attempts,
      model: p.ai ? ai?.model ?? chatModel ?? null : null, provider: ai?.provider ?? null, judge: p.llmLeaves > 0 ? chatModel ?? null : null };
  });
  return createHash('sha256').update(stableStringify({ loops, steps })).digest('hex');
}

/**
 * The most agent tasks a run may dispatch for the agent steps inside a loop or fanning out: rounds times
 * branches times agents times attempts, added up. 0 when no agent step repeats.
 */
export function maxAgentTasks(def: DefLite): number {
  const blocks = loopBlocks(def);
  let tasks = 0;
  for (const s of def.steps) {
    if (s.action && s.action.kind !== 'agent') continue;
    if (!repeated(def, s.id, blocks)) continue;
    const rounds = loopsAround(def, s.id, blocks).reduce((p, l) => p * loopRoundLimit(l), 1);
    const agents = Array.isArray(s.agent) ? s.agent.length : 1;
    tasks += rounds * (s.for_each?.max ?? 1) * agents * (1 + (s.retry?.max ?? 0));
  }
  return tasks;
}
