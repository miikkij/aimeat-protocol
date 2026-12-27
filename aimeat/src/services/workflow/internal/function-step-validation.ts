/**
 * @file src/services/workflow/internal/function-step-validation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a workflow save asks of a `function` step (models/workflow-function-step.ts):
 *   where its output lands (result_to_key or a success_signal of its own), the variables its input
 *   and keys name, and the function itself: one the saver may run, at a version the function keeps.
 *
 *   THE VERSION IS PINNED AT SAVE, as a sub-workflow step is bound (subflow-validation.ts): a step
 *   saved without a version is bound to the function's version of that moment, written into the
 *   definition, so a new version of the function changes nothing in a workflow until it is saved
 *   again with that version. A workspace workflow's function step names its member and takes no input_key (team-rules.ts).
 * @structure functionStepErrors · pinFunctionStepsAtSave
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowStep } from '../../../models/workflow-schemas.js';
import type { WorkflowFunctionStepAction } from '../../../models/workflow-function-step.js';
import { collectVarRefs } from '../../workflow-authority/signal-keys.js';
import { reachableFunction } from '../../ai-functions/job.js';
import { pickVersion, FunctionRunError } from '../../ai-functions/run.js';

/** What validateWorkflow refuses in one function step. */
export function functionStepErrors(step: Pick<WorkflowStep, 'id' | 'success_signal'>, a: WorkflowFunctionStepAction, declaredVars: Set<string>): string[] {
  const errors: string[] = [];
  if (!step.success_signal && !a.result_to_key) {
    errors.push(`step "${step.id}": a function step needs result_to_key or an explicit success_signal — with neither, the step passes whenever the function answers, whatever it said`);
  }
  const strings: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(a.input ?? {});
  for (const v of collectVarRefs([...strings, a.input_key ?? '', a.result_to_key ?? ''])) {
    if (!declaredVars.has(v)) errors.push(`step "${step.id}": references undeclared var "{${v}}"`);
  }
  return errors;
}

/**
 * Bind every function step to a version the function keeps, the saver may run it, and the version
 * written into `steps`. A step that names a version keeps it; a step the stored definition already
 * bound to the same function keeps that; any other step takes the function's version now.
 */
export async function pinFunctionStepsAtSave(
  storage: Storage, principal: string, steps: WorkflowStep[], prior: WorkflowStep[] | undefined,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const before = new Map((prior ?? []).map(s => [s.id, s.action?.kind === 'function' ? s.action : undefined]));
  for (const s of steps) {
    if (s.action?.kind !== 'function') continue;
    const a = s.action;
    try {
      const rec = await reachableFunction(storage, principal, a.function);
      const was = before.get(s.id);
      const version = a.version ?? (was && was.function === a.function && was.version ? was.version : rec.current);
      pickVersion(rec, version); // refuses a version the function no longer keeps
      a.version = version;
    } catch (err) {
      if (err instanceof FunctionRunError) return { ok: false, message: `step "${s.id}": ${err.message}` };
      throw err;
    }
  }
  return { ok: true };
}
