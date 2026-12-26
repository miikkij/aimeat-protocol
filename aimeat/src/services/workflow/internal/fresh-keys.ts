/**
 * @file src/services/workflow/internal/fresh-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which keys a workflow with `fresh` deletes at its start, and which of them ask the
 *   permission of a delete (security review portion 39, F-540bfd58ab, F-51baf01685).
 *
 *   `fresh` deletes what the workflow produced in the run before: the keys its steps' output checks name,
 *   and each step's deliverable. Three kinds of key stand behind those checks, and each has its own right:
 *
 *   1. A key one of the workflow's own steps writes (`result_to_key`, `answer_to_key`). The step writes over
 *      it anyway, so it is cleared under the permission the step costs.
 *   2. A key the offer of a step's agent declares as that agent's output. The agent's own copy is cleared,
 *      and the owner's copy of the deliverable when the agent may write as the owner (fresh-clear.ts).
 *   3. Any other key or pattern the author wrote into an output check. The workflow does not write it, so
 *      deleting it is a delete: it asks what DELETE /v1/memory/:key asks (step-authority.ts).
 *
 *   A KEY IS A PATTERN BY WHAT THE AUTHOR WROTE. The `*` of the template is the pattern; a `*` that a
 *   variable brings (a start variable, a field of an event) is a plain character.
 * @structure stepOutputKey(step) · freshDeleteKeys(steps) · KeyTarget · keyTarget(template, vars, prefix)
 * @usage for (const { step, key } of freshDeleteKeys(def.steps)) ...the words of a delete
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import type { WorkflowStep } from '../../../models/workflow-schemas.js';
import { INPUT_LIMITS } from '../../../models/input-limits.js';
import { lit, starPart, walkGlob, type GlobPart } from '../../../utils/glob-match.js';
import { collectSignalKeys } from './signal-keys.js';
import { template } from '../engine-util.js';

/** The key a step's own action writes its answer to, or undefined when the engine writes none for it. */
export function stepOutputKey(step: Pick<WorkflowStep, 'action'>): string | undefined {
  const a = step.action;
  if (a?.kind === 'human-input') return a.answer_to_key;
  if (a?.kind === 'ai' || a?.kind === 'extension' || a?.kind === 'function') return a.result_to_key;
  return undefined;
}

/** The keys the author's own output checks make `fresh` delete and no step of the workflow writes, each with its first step. */
export function freshDeleteKeys(
  steps: ReadonlyArray<Pick<WorkflowStep, 'id' | 'action' | 'success_signal' | 'required_to_function'>>,
): Array<{ step: string; key: string }> {
  const written = new Set(steps.map(stepOutputKey).filter((k): k is string => !!k));
  const out = new Map<string, string>();
  for (const step of steps) {
    const inputs = new Set(collectSignalKeys(step.required_to_function));
    for (const key of collectSignalKeys(step.success_signal)) {
      if (!inputs.has(key) && !written.has(key) && !out.has(key)) out.set(key, step.id);
    }
  }
  return [...out].map(([key, step]) => ({ step, key }));
}

/** What a key template names in one run: one record, or every record a pattern matches under `head`. */
export type KeyTarget = { exact: string } | { exact?: undefined; head: string; test: (key: string) => boolean };

/** Read a key template with the run's variables in: the author's `*` is a wildcard, every other character is itself. */
export function keyTarget(tmpl: string, vars: Record<string, string>, prefix = ''): KeyTarget {
  if (!tmpl.includes('*')) return { exact: prefix + template(tmpl, vars) };
  const pieces = tmpl.split(/\*+/).map(p => template(p, vars));
  pieces[0] = prefix + pieces[0]!;
  // A pattern longer than a key matches no key, as signal-eval.ts globToRegExp answers.
  if (pieces.reduce((sum, p) => sum + p.length + 1, 0) > INPUT_LIMITS.key + 1) return { head: pieces[0]!, test: () => false };
  const parts: GlobPart[] = pieces.flatMap((p, i) => [...(i ? [starPart] : []), ...p.split('').map(lit)]);
  return { head: pieces[0]!, test: key => walkGlob(parts, key) };
}
