/**
 * @file src/services/workflow/internal/integrity-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which steps of a workflow can never run, as far as that can be decided from the definition alone
 *   (workflow pipelines plan 5.6, landing L6). The only conditions read are a `when` leaf of the form
 *   json_field `pick` equals "<option>" on the answer key of a human-input step: the engine writes the answer
 *   there with `pick` the first option chosen (engine.ts), so `pick` is one of the question's options or empty.
 *
 *   A step runs only when its own `when` holds and, when it comes after other steps, at least one of them ran
 *   (a step whose every predecessor was not taken is not taken: engine-readiness.ts pruneNotTaken). So the
 *   answers under which a step runs are its own condition AND (one predecessor's OR another's). Each such set
 *   is kept as a list of terms (key -> option); a term that asks one key for two options is dropped, and a step
 *   left with no term can never run. Anything else in a condition (another key, another path, `any` over leaves
 *   that are not answers, a when/then) is no constraint, so a doubt always reads as "can run". The term lists
 *   are cut at TERMS_MAX; past it a step is taken as able to run.
 *
 *   Pure: it reads only the definition and the resolved signals it is given.
 * @structure unreachableSteps
 * @usage const out = unreachableSteps(def, resolved); // [{ step, reason, question?, option? }]
 * @version-history
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L6).
 */
import type { Signal, WorkflowStep, ResolvedStepSignals } from '../../../models/workflow-schemas.js';

/** The most terms one step's condition keeps; past it the step is taken as able to run. */
const TERMS_MAX = 64;

type Term = Map<string, string>;
/** A condition as alternatives: run when ANY term holds. [] = never; [empty term] = always. */
type Terms = Term[];

interface Question { step: string; options: Set<string> }

export interface Unreachable {
  step: string;
  /** `option-not-offered`: its own when asks an option the question does not offer. `excluded`: the conditions on the way to it exclude each other. `after-unreachable`: every step it comes after can never run. */
  reason: 'option-not-offered' | 'excluded' | 'after-unreachable';
  question?: string;
  option?: string;
}

const ALWAYS: Terms = [new Map()];

/** Two alternatives' terms together: each pair merged, a pair that asks one key for two options dropped. */
function and(a: Terms, b: Terms): Terms | null {
  const out: Terms = [];
  for (const x of a) {
    for (const y of b) {
      let clash = false;
      const m = new Map(x);
      for (const [k, v] of y) { if (m.has(k) && m.get(k) !== v) { clash = true; break; } m.set(k, v); }
      if (!clash) out.push(m);
      if (out.length > TERMS_MAX) return null;
    }
  }
  return out;
}

/**
 * A signal as terms. `bad` collects the leaves that ask an option the question does not offer. Null when the
 * signal is too large to keep as terms (then no constraint is read from it).
 */
function termsOf(s: Signal | undefined, questions: Map<string, Question>, bad: Array<{ question: string; option: string }>): Terms | null {
  if (!s) return ALWAYS;
  if ('all' in s) {
    let acc: Terms | null = ALWAYS;
    for (const c of s.all) {
      const t = termsOf(c, questions, bad);
      if (!t) continue;
      acc = and(acc, t);
      if (!acc) return null;
    }
    return acc;
  }
  if ('any' in s) {
    const out: Terms = [];
    for (const c of s.any) {
      const t = termsOf(c, questions, bad);
      if (!t) return null;
      out.push(...t);
      if (out.length > TERMS_MAX) return null;
    }
    return out;
  }
  if ('when' in s) return ALWAYS;
  if (s.kind === 'deterministic' && s.op === 'json_field' && s.path === 'pick' && typeof s.equals === 'string' && s.key) {
    const q = questions.get(s.key);
    if (!q) return ALWAYS;
    if (s.equals !== '' && !q.options.has(s.equals)) { bad.push({ question: q.step, option: s.equals }); return []; }
    return [new Map([[s.key, s.equals]])];
  }
  return ALWAYS;
}

/** The steps that can never run, in the definition's order, each with why. */
export function unreachableSteps(def: { steps: WorkflowStep[] }, resolved: Array<Pick<ResolvedStepSignals, 'stepId' | 'when'>>): Unreachable[] {
  const questions = new Map<string, Question>();
  for (const s of def.steps) {
    const a = s.action;
    if (a?.kind === 'human-input' && a.answer_to_key) questions.set(a.answer_to_key, { step: s.id, options: new Set(a.question.options.map(o => o.id)) });
  }
  if (!questions.size) return [];
  const whenOf = new Map(resolved.map(r => [r.stepId, r.when]));
  const byId = new Map(def.steps.map(s => [s.id, s]));
  const memo = new Map<string, Terms | null>();
  const own = new Map<string, { terms: Terms | null; bad: Array<{ question: string; option: string }> }>();
  const visiting = new Set<string>();

  const runsWhen = (id: string): Terms | null => {
    if (memo.has(id)) return memo.get(id)!;
    const step = byId.get(id);
    if (!step || visiting.has(id)) return null;
    visiting.add(id);
    const bad: Array<{ question: string; option: string }> = [];
    const mine = termsOf(whenOf.get(id) ?? step.when, questions, bad);
    own.set(id, { terms: mine, bad });
    let before: Terms | null = ALWAYS;
    const deps = (step.after ?? []).filter(d => byId.has(d));
    if (deps.length) {
      before = [];
      for (const d of deps) {
        const t = runsWhen(d);
        if (!t) { before = null; break; }
        before.push(...t);
        if (before.length > TERMS_MAX) { before = null; break; }
      }
    }
    visiting.delete(id);
    const out = mine && before ? and(mine, before) : (mine && mine.length === 0 ? [] : before && before.length === 0 ? [] : null);
    memo.set(id, out);
    return out;
  };

  const out: Unreachable[] = [];
  for (const s of def.steps) {
    const t = runsWhen(s.id);
    if (!t || t.length) continue;
    const mine = own.get(s.id);
    if (mine?.bad.length) { out.push({ step: s.id, reason: 'option-not-offered', question: mine.bad[0]!.question, option: mine.bad[0]!.option }); continue; }
    const deps = (s.after ?? []).filter(d => byId.has(d));
    if (deps.length && deps.every(d => { const dt = memo.get(d); return !!dt && dt.length === 0; })) out.push({ step: s.id, reason: 'after-unreachable' });
    else out.push({ step: s.id, reason: 'excluded' });
  }
  return out;
}
