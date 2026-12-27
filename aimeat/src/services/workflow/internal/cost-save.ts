/**
 * @file src/services/workflow/internal/cost-save.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The save's cost guards for a workflow whose loop or fan-out spends the owner's AI (workflow
 *   pipelines plan, landing L4b; decision 2026-12-08 "Maksullisten silmukoiden ja haarojen kulusuojat"),
 *   asked by store.ts saveWorkflow and by the workspace draft save and publish (team-store.ts) before
 *   anything is written. A workflow without a paid loop or fan-out passes as before. The run's guards are
 *   cost-guards.ts.
 *
 *   - COST_CAP_REQUIRED: a paid repetition needs maxCostUsd. The refusal names the paid steps and the
 *     worst case, or says that there is no estimate and how many paid calls a run may make.
 *   - COST_CONFIRMATION_REQUIRED: a paid step that may run more than 20 times in a run (rounds times
 *     branches) needs `cost_confirmation`, asked once at save. The refusal states the price and the exact
 *     field to send, which names the structure (cost-paid.ts structureOf: the loops' limits, the branches,
 *     the paid steps and their models). The confirmation holds while that structure stays, whatever past runs
 *     do to the price: sent again as read, or not sent at all when the stored definition confirmed the same
 *     structure. A structural change asks again. A confirmation sent without a structure is held to the price
 *     the node computes now (within a cent; with no estimate `{ worst_case_usd: null, max_paid_calls: N }`),
 *     and the save keeps it with the structure (decision 2026-12-08 "Kulusuojat eivät pysäytä ajoa odottamaan
 *     ihmistä oletuksena").
 *   - Otherwise the answer carries `cost` (cost-estimate.ts) and `tasks` for repeated agent steps.
 * @structure CostSaveResult · costGuardAtSave(deps, holderGhii, workflowId, input, resolved)
 * @usage const guard = await costGuardAtSave({ storage, config }, ownerGhii, id, input, v.resolved);
 * @version-history
 *   v1.1.1 -- 2026-12-23 -- The price is of the model each step's call goes to (call-model.ts workflowCostView; security
 *     review portion 39).
 *   v1.1.0 -- 2026-12-08 -- The confirmation holds for a structure, not a price; the stored definition's holds when none
 *     is sent; the save keeps what was confirmed (`confirmed`).
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4b).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { ResolvedStepSignals, WorkflowDefInput, WorkflowRun } from '../../../models/workflow-schemas.js';
import { COST_CONFIRM_ABOVE, COST_CONFIRM_TOLERANCE_USD, type WorkflowCostConfirmation } from '../../../models/workflow-cost.js';
import { capUsd, usd } from '../run-cost.js';
import { paidSteps, paidRepetitions, needsConfirmation } from './cost-paid.js';
import { tasksViewOf, type CostView, type TasksView } from './cost-estimate.js';
import { workflowCostView } from './call-model.js';
import { listStoredRuns } from '../../workflow-authority/run-store.js';
import { logger } from '../../../utils/logger.js';

type Resolved = Array<Pick<ResolvedStepSignals, 'stepId' | 'success_signal' | 'required_to_function' | 'when'>>;

export type CostSaveResult =
  | { ok: true; cost: CostView | null; tasks: TasksView | null; confirmed?: WorkflowCostConfirmation }
  | { ok: false; code: 'COST_CAP_REQUIRED' | 'COST_CONFIRMATION_REQUIRED'; message: string; cost: CostView };

/** The workflow's runs, newest first, the checks left out: what a run's estimate reads (store.ts listRuns order). */
export async function pastRuns(storage: Storage, holderGhii: string, workflowId: string): Promise<WorkflowRun[]> {
  // Runs that cannot be read give no past-run estimate: the price falls back to the model's, or none, and says so.
  const runs = await listStoredRuns(storage, holderGhii, workflowId).catch((err: unknown) => {
    logger.warn('workflow cost: the past runs could not be read for the price estimate', { error: String(err) });
    return [] as WorkflowRun[];
  });
  return runs.filter(r => r.mode !== 'signals-only').sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
}

/** The worst case in words: the amount, or that there is none and how many paid calls a run may make. */
const worstInWords = (c: CostView): string => (c.worst_case_usd !== null
  ? `The worst case is ${usd(c.worst_case_usd)} per run (${c.basis === 'past-runs' ? 'from past runs' : 'from the model\'s price'}).`
  : `There is no estimate of the price; a run may make up to ${c.max_paid_calls} paid AI calls.`);

/**
 * The save's cost guards for definition `input` of workflow `workflowId`, held by `holderGhii` (whose AI it
 * spends and whose past runs give the estimate). Refuses before anything is written.
 */
export async function costGuardAtSave(
  deps: { storage: Storage; config: AimeatConfig }, holderGhii: string, workflowId: string,
  input: Pick<WorkflowDefInput, 'steps' | 'loops' | 'maxCostUsd' | 'cost_confirmation'>, resolved: Resolved | undefined,
  /** The confirmation on the definition stored now, when there is one. */
  prior?: WorkflowCostConfirmation,
): Promise<CostSaveResult> {
  const tasks = tasksViewOf(input);
  const paid = paidSteps(input, resolved ?? []);
  if (!paidRepetitions(input, paid).length) return { ok: true, cost: null, tasks };
  const cost = (await workflowCostView(deps, holderGhii, { id: workflowId, ...input }, resolved, await pastRuns(deps.storage, holderGhii, workflowId)))!;
  const names = [...new Set(cost.repetitions.flatMap(r => r.paid_steps))].map(s => `"${s}"`).join(', ');
  if (capUsd(input) === null) {
    return { ok: false, code: 'COST_CAP_REQUIRED', cost, message: `maxCostUsd is required: step ${names} spends AI inside a loop or a fan-out, `
      + `so a run could repeat it until the budget is gone. ${worstInWords(cost)} Set maxCostUsd, the most one run may spend on AI in US dollars.` };
  }
  if (!cost.confirmation_needed) return { ok: true, cost, tasks };
  const sent = input.cost_confirmation;
  const structure = cost.confirmation!.structure;
  // The structure confirmed holds whatever the price does: sent with the definition, or, when none is sent,
  // confirmed on the definition stored now. A definition with no structure yet is held to the price it states.
  const held = sent?.structure !== undefined ? sent.structure === structure : !sent && prior?.structure === structure;
  const priced = !!sent && sent.structure === undefined && (cost.worst_case_usd !== null
    ? typeof sent.worst_case_usd === 'number' && Math.abs(sent.worst_case_usd - cost.worst_case_usd) <= COST_CONFIRM_TOLERANCE_USD
    : sent.worst_case_usd === null && sent.max_paid_calls === cost.max_paid_calls);
  if (held || priced) {
    const confirmed = { worst_case_usd: sent?.worst_case_usd ?? prior?.worst_case_usd ?? cost.worst_case_usd, max_paid_calls: cost.max_paid_calls, structure };
    return { ok: true, cost, tasks, confirmed };
  }
  const many = needsConfirmation(paid).map(p => `"${p.id}" up to ${p.rounds * p.branches} times`).join(', ');
  return { ok: false, code: 'COST_CONFIRMATION_REQUIRED', cost, message: `This workflow may run a paid step more than ${COST_CONFIRM_ABOVE} times in one run (${many}). `
    + `${worstInWords(cost)} To save it, confirm the price: send "cost_confirmation": ${JSON.stringify(cost.confirmation)} with the definition. `
    + 'The confirmation holds until the loops\' limits, the branches, the paid steps or their models change.'
    + (sent || prior ? ' The structure confirmed before is not this one.' : '') };
}
