/**
 * @file src/services/workflow/internal/start-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A run whose check keys its variables cannot complete does not start. A step's `when`, its input
 *   check, its output check and a loop's condition name records by templates (`out.{ref}`), and the variables are
 *   fixed when the run starts. A value with "::" in it would name another account's record, so no such key is ever
 *   built (signal-eval.ts signalKeyRefusal, the one rule). Until now the run started, spent, and stopped at the
 *   first such check. Now a start by hand and a preflight answer the reason, and a trigger's start leaves one
 *   `refused` run with it (refused-start.ts). A fan-out step's own variables exist only in a run, so a key that
 *   waits for one is judged there (engine-fanout.ts prepareBranches).
 * @structure startKeyErrors · refuseUnbuiltKeys
 * @usage const refused = await refuseUnbuiltKeys(deps, ownerGhii, def, version, resolved, vars, byHand, logRun);
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 39, F-19cbc959ce).
 */
import type { Storage } from '../../../storage/interface.js';
import type { Signal, WorkflowDef, WorkflowRun } from '../../../models/workflow-schemas.js';
import { collectSignalKeys } from '../../workflow-authority/signal-keys.js';
import { signalKeyRefusal } from '../signal-eval.js';
import { recordRefusedStart } from './refused-start.js';
import { loc } from '../../workflow-authority/engine-util.js';

/** The checks of the definition whose keys these variables cannot complete: the step or loop, and why. */
export function startKeyErrors(def: Pick<WorkflowDef, 'loops'>, resolved: WorkflowRun['resolved'], vars: Record<string, string>): string[] {
  const out = new Set<string>();
  const ask = (where: string, signal: Signal | 'none' | undefined): void => {
    for (const key of collectSignalKeys(signal)) {
      const why = signalKeyRefusal(key, vars, true);
      if (why) out.add(`${where}: ${why}`);
    }
  };
  for (const r of resolved ?? []) for (const s of [r.when, r.required_to_function, r.success_signal]) ask(`step "${r.stepId}"`, s);
  for (const l of def.loops ?? []) ask(`loop "${l.id}"`, l.while);
  return [...out];
}

/** Null when every check key can be built. By hand the reasons; from a trigger one refused run and one notice. */
export async function refuseUnbuiltKeys(
  deps: { storage: Storage }, ownerGhii: string, def: WorkflowDef, defVersion: number | undefined, resolved: WorkflowRun['resolved'],
  vars: Record<string, string>, byHand: boolean, logRun: (holderGhii: string, run: WorkflowRun) => Promise<void>,
): Promise<{ error: string[] } | { runId: string; skipped: true; refused: string } | null> {
  const errors = startKeyErrors(def, resolved, vars);
  if (!errors.length) return null;
  if (byHand) return { error: errors };
  const why = errors.join('; ');
  return recordRefusedStart(deps, ownerGhii, def, defVersion, {
    code: 'KEY_NOT_BUILT', reason: `KEY_NOT_BUILT: the workflow was not started: ${why}`,
    body: `A check of the workflow names a record that the values of this start cannot complete: ${why}. Correct the value the start gives.`,
    i18n: { key: 'workflow_key_not_built', vars: { name: loc(def.title) || def.id, why } },
  }, logRun);
}
