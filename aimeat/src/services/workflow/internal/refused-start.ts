/**
 * @file src/services/workflow/internal/refused-start.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A trigger's start that the definition or its values do not allow: one `refused` run with the
 *   reason, its log, and one notice to the owner, however often the trigger fires. Used for a paid loop or
 *   fan-out with no maxCostUsd (cost-guards.ts refuseUncappedStart) and for a check key that this start's
 *   variables cannot complete (start-keys.ts). The refusal of a trigger whose saver is gone or lacks a word is
 *   its own record with its own ways on (trigger-authority.ts).
 * @structure refusedRunId · RefusedStart · recordRefusedStart
 * @usage return recordRefusedStart(deps, ownerGhii, def, version, { code: 'COST_CAP_REQUIRED', reason, body, i18n }, logRun);
 * @version-history
 *   v1.0.1 -- 2026-12-23 -- The refused run is saved again after its log, so it keeps where the log ended (security
 *     review portion 39, coherence C8).
 *   v1.0.0 -- 2026-12-23 -- Moved out of cost-guards.ts refuseUncappedStart, unchanged but for the reason, which the
 *     caller gives (security review portion 39, F-19cbc959ce).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowDef, WorkflowRun, WorkflowRunStep } from '../../../models/workflow-schemas.js';
import { listStoredRuns, createRunOnce, saveRun } from '../../workflow-authority/run-store.js';
import { emitChange } from '../../event-bus.js';
import { notify } from '../../notify.js';
import { openItemLink } from '../../notifications/links.js';
import { loc } from '../../workflow-authority/engine-util.js';
import { logger } from '../../../utils/logger.js';

/**
 * The id of the refused start of one definition version of one holder's workflow after its newest run
 * (none when it has no run), shaped as a UUID.
 */
export function refusedRunId(ownerGhii: string, workflowId: string, defVersion: number | undefined, afterRunId: string | undefined): string {
  const h = createHash('sha256').update(`workflow-refused\n${ownerGhii}\n${workflowId}\n${defVersion ?? 'none'}\n${afterRunId ?? 'none'}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Why a start is refused: `reason` begins with `code` and is kept on the run; `body` and `i18n` are the owner's notice. */
export interface RefusedStart { code: string; reason: string; body: string; i18n: { key: string; vars: Record<string, string> } }

/**
 * Record a trigger's refused start and tell the owner, once: a later trigger finds the record (the same code
 * and definition version, still the workflow's newest run) and adds nothing.
 */
export async function recordRefusedStart(
  deps: { storage: Storage }, ownerGhii: string, def: WorkflowDef, defVersion: number | undefined, why: RefusedStart,
  logRun: (holderGhii: string, run: WorkflowRun) => Promise<void>,
): Promise<{ runId: string; skipped: true; refused: string }> {
  const latest = (await listStoredRuns(deps.storage, ownerGhii, def.id))
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))[0];
  if (latest?.status === 'refused' && latest.reason?.startsWith(why.code) && latest.defVersion === defVersion) {
    return { runId: latest.runId, skipped: true, refused: why.reason };
  }
  const at = new Date().toISOString();
  const steps: Record<string, WorkflowRunStep> = {};
  for (const s of def.steps) steps[s.id] = { state: 'skipped', attempt: 0, reads: [], writes: [], endedAt: at };
  const run: WorkflowRun = {
    runId: refusedRunId(ownerGhii, def.id, defVersion, latest?.runId), workflowId: def.id, defSnapshot: def, ...(typeof defVersion === 'number' ? { defVersion } : {}), resolved: [], vars: {},
    mode: 'full-live', keyPrefix: '', status: 'refused', steps, startedAt: at, endedAt: at, reason: why.reason,
  };
  // Two triggers at once both pass the read above (on PostgreSQL they run side by side): the id names the
  // definition version and the newest run both read, so only the first writes the run, its log and the
  // notice. After another run of the same version a new refusal has a new id, and the owner is told again.
  if (!await createRunOnce(deps.storage, ownerGhii, run)) return { runId: run.runId, skipped: true, refused: why.reason };
  // The refused start has a run log like any run, as a refused trigger start has (trigger-authority.ts).
  await logRun(ownerGhii, run);
  // The run is written first, because that decides which of two triggers records it; the second write keeps
  // where its log ended (WorkflowRun.logged), which the log's check compares with (run-log-chain.ts verifyLog).
  try { await saveRun(deps.storage, ownerGhii, run); }
  catch (err) { logger.warn('workflow: the refused start did not keep where its log ended', { runId: run.runId, error: String(err) }); }
  emitChange('workflows');
  logger.warn(`workflow "${def.id}": the trigger's start was refused: ${why.code}`);
  try {
    await notify(deps.storage, ownerGhii, {
      type: 'workflow_run_refused', title: `Workflow "${loc(def.title) || def.id}" did not start`, body: why.body,
      link: openItemLink('workflows', def.id), i18n: why.i18n,
    });
  } catch (err) { logger.warn('workflow: the owner was not told of the refused start', { error: String(err) }); }
  return { runId: run.runId, skipped: true, refused: why.reason };
}
