/**
 * @file src/services/workflow/internal/agent-step-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent step's finished tasks tell the engine beside the step's output: the model
 *   the agent reported it ran on (aimeat_task_complete `model`, kept in the task's telemetry as
 *   reported), and why the attempt failed when it did.
 *
 *   THE WORKSPACE RULE. A workspace may require its workflows' agents to report their model
 *   (`rules.workflow_agent_model: 'required'`, services/workspace/meta.ts; its creator or an organism
 *   admin sets it with aimeat_workspace_update or PUT /v1/organisms/:id/workspace). Then a task that
 *   completes without `model` fails its step with AGENT_MODEL_REQUIRED, and the message says what to
 *   send. The default is 'optional': nothing changes, and the run log says the model was not reported.
 *   A personal workflow has no such rule. The model is recorded as the agent said it: the node cannot
 *   verify what ran on the agent's side.
 * @structure agentStepReport(deps, run, rs, tasks) · modelReportMissing(deps, run, taskIds) · agentTaskFailure(tasks, observed)
 * @usage const required = await agentStepReport(deps, run, rs, tasks); const why = required ?? agentTaskFailure(tasks, output.observed);
 * @version-history
 *   v1.3.0 — 2026-12-23 — modelReportMissing: the watchdog asks the same rule before it greens a step or a branch from its
 *     output (security review portion 39, F-db5fb05362, F-70a0d9df8a).
 *   v1.2.0 — 2026-12-08 — What the tasks reported their work cost (aimeat_task_complete `cost_usd`, telemetry.costUsd) is
 *     added to the step's and the run's reportedCostUsd, as reported; it never counts toward maxCostUsd (landing L4b).
 *   v1.1.0 — 2026-12-08 — The rule asks of an agent task whatever status it ended in, and a rule that cannot
 *     be read fails the step closed (AGENT_MODEL_RULE_UNREADABLE) (security review of L2, F3).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L2).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, AgentTaskRecord } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowRunStep } from '../../../models/workflow-schemas.js';
import { readWorkflowAgentModelRule } from '../../workspace/meta.js';
import { checkFailure, type StepFailureInput } from './step-outcome.js';
import { logger } from '../../../utils/logger.js';

/** What the agent is told to send when its workspace requires the model. */
export const AGENT_MODEL_REQUIRED_MESSAGE = 'This workspace requires the agent to report the model it ran on. Complete the task with `model` '
  + '(and `provider` when known): aimeat_task_complete { task_id, model } or POST /v1/agents/{name}/tasks/{id}/complete { model }.';

/**
 * Keep on the step the model its tasks reported, and answer the failure the workspace rule makes when
 * a completed task reported none and the workspace requires it. Null when nothing fails here.
 */
export async function agentStepReport(
  deps: { storage: Storage; config: AimeatConfig }, run: WorkflowRun, rs: WorkflowRunStep, tasks: AgentTaskRecord[],
): Promise<StepFailureInput | null> {
  // What the agents reported their work cost: kept on the step and the run as reported, never counted
  // toward maxCostUsd, because the node did not measure it (cost guards, landing L4b).
  const reported = tasks.reduce((n, t) => n + (typeof t.telemetry?.costUsd === 'number' && Number.isFinite(t.telemetry.costUsd) && t.telemetry.costUsd > 0 ? t.telemetry.costUsd : 0), 0);
  if (reported > 0) {
    rs.reportedCostUsd = Math.round(((rs.reportedCostUsd ?? 0) + reported) * 1e6) / 1e6;
    run.reportedCostUsd = Math.round(((run.reportedCostUsd ?? 0) + reported) * 1e6) / 1e6;
  }
  const told = tasks.find(t => typeof t.telemetry?.model === 'string' && t.telemetry.model);
  if (told) {
    rs.model = { model: told.telemetry!.model!, ...(told.telemetry?.provider ? { provider: told.telemetry.provider } : {}), source: 'reported' };
    return null;
  }
  // Whatever status the task ended in: a task that wrote the deliverable and then failed would turn
  // the step green as surely as a completed one, so the rule asks of every agent task (F3).
  if (tasks.length === 0) return null;
  return workspaceRule(deps, run);
}

/**
 * For the watchdog, which finds an agent step's (or a branch's) output before its tasks ended: the failure of a
 * step whose workspace requires the model and none of whose tasks has told one, else null. The watchdog then
 * leaves the step to its tasks' end or its time limit, so there is one rule for both ways to green. It records
 * nothing on the step: what a task told is recorded when the task ends (agentStepReport).
 */
export async function modelReportMissing(
  deps: { storage: Storage; config: AimeatConfig }, run: WorkflowRun, taskIds: readonly string[] | undefined,
): Promise<StepFailureInput | null> {
  if (!run.defSnapshot.scope || !taskIds?.length) return null;
  const required = await workspaceRule(deps, run);
  if (!required) return null;
  for (const id of taskIds) if ((await deps.storage.getAgentTask(id))?.telemetry?.model) return null;
  return required;
}

/** The failure the run's workspace rule makes of a step with no reported model, or null when it does not require one. */
async function workspaceRule(deps: { storage: Storage; config: AimeatConfig }, run: WorkflowRun): Promise<StepFailureInput | null> {
  const scope = run.defSnapshot.scope;
  if (!scope) return null;
  try {
    const rule = await readWorkflowAgentModelRule(deps.storage, scope.organism, scope.ws, deps.config.nodeId);
    return rule === 'required' ? { code: 'AGENT_MODEL_REQUIRED', message: AGENT_MODEL_REQUIRED_MESSAGE } : null;
  } catch (err) {
    // The rule could not be read: the step does not go green unchecked. It fails closed with the reason,
    // and the next attempt (a retry, a rerun) asks again.
    logger.warn(`workflow ${run.workflowId} run ${run.runId}: the workspace's agent model rule could not be read`, { error: String(err) });
    return { code: 'AGENT_MODEL_RULE_UNREADABLE', message: 'The workspace\'s rule on reporting the agent\'s model could not be read, so the step was not accepted. Run the step again.' };
  }
}

/** Why an agent step's attempt failed: its task's own end, and what the output check found missing. */
export function agentTaskFailure(tasks: AgentTaskRecord[], observed: unknown): StepFailureInput {
  if (tasks.some(t => t.status === 'declined')) return checkFailure('TASK_DECLINED', 'The agent declined its task, and the step\'s output check did not hold', observed);
  if (tasks.some(t => t.status === 'failed')) return checkFailure('TASK_FAILED', 'The agent ended its task as failed, and the step\'s output check did not hold', observed);
  return checkFailure('OUTPUT_MISSING', 'The agent completed its task, and the step\'s output check did not hold', observed);
}
