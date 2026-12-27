/**
 * @file engine-inspector.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The inspection task a failed step raises: one task to the owner's
 *   `workflow-inspector` agent carrying the whole run's context, so a red step is diagnosed by
 *   somebody rather than only logged.
 * @structure dispatchInspector() — the only export; called by engine-steps.ts onStepFail()
 * @usage  imported by engine-steps.ts onStepFail(), best-effort: null when no inspector is installed
 * @version-history
 *   v1.3.0 — 2026-12-23 — The task names each check, its record and how it went, and holds no value a check read
 *     nor the judge's words: the agent reads them on the run's route with its own permissions (security review
 *     portion 39, F-ae02104a45).
 *   v1.2.0 — 2026-12-08 — The task names the run's REST route and MCP tool, not a memory key: a run is a
 *     row of the run table now (run-store.ts), and the task carries no memoryKeys resource.
 *   v1.1.0 — 2026-10-11 — A stopped agent is not chosen as the inspector (agent-stop-rules.ts).
 *   v1.0.0 — 2026-09-08 — Pure extraction from engine-steps.ts, which passed the 800-line cap.
 *     Body verbatim, same single caller. The one difference from engine-ai-step.ts, the sibling
 *     this follows: it names its own deps type instead of importing StepDeps back, because that
 *     import is a cycle and check:deps refuses a NEW one (the sibling's sits in the baseline).
 */
import { randomUUID } from 'node:crypto';
import type { Storage, AgentTaskRecord, AgentTaskScope } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { createWebhookDispatcher } from '../../webhook-dispatcher.js';
import type { WorkflowRun, WorkflowRunStep } from '../../../models/workflow-schemas.js';
import { buildGAII } from '../../../utils/gaii.js';
import { emitDelivery } from '../../event-bus.js';
import { isStopped } from '../../agent-record/stop-rules.js';
import { withoutObservedValues } from './run-redaction.js';

/**
 * What this module needs, named here rather than imported as engine-steps' StepDeps: engine-steps
 * imports this function, so taking its type back would be an import cycle through a type, which
 * check:deps warns about. StepDeps satisfies this structurally, so the caller passes its own deps unchanged.
 */
export interface InspectorDeps {
  storage: Storage;
  config: AimeatConfig;
  webhookDispatcher?: ReturnType<typeof createWebhookDispatcher>;
}

/** An observation as its checks, their records and how each went; the fields that only say a value was withheld go. */
function withoutRead(observed: unknown): unknown {
  if (Array.isArray(observed)) return observed.map(withoutRead);
  if (!observed || typeof observed !== 'object') return observed;
  return Object.fromEntries(Object.entries(observed)
    .filter(([field]) => !['value', 'reason', 'withheld', 'of'].includes(field)).map(([field, v]) => [field, withoutRead(v)]));
}

/**
 * Queue a task to the owner's `workflow-inspector` agent (crew-owned) with full run context: the
 * run record (defSnapshot + every step's state + expected-vs-observed) is served by the run route.
 * Tagged `workflow-inspect` (NOT `workflow-run`) so completing it never advances the run. Returns
 * the task id, or null when no inspector agent is installed.
 */
export async function dispatchInspector(deps: InspectorDeps, ownerGhii: string, ownerName: string, run: WorkflowRun, stepId: string, reason: WorkflowRunStep['state']): Promise<string | null> {
  const inspectorGaii = buildGAII('workflow-inspector', ownerName, deps.config.nodeId);
  const inspector = await deps.storage.getAgent(inspectorGaii);
  if (!inspector) return null;
  // A stopped inspector inspects nothing, the same answer as no inspector: the task below is born
  // active, and a stopped agent starts no work (services/agent-record/stop-rules.ts).
  if (isStopped(inspector)) return null;

  const runPath = `/v1/workflows/${encodeURIComponent(run.workflowId)}/runs/${encodeURIComponent(run.runId)}`;
  // The step as a caller that does not read the owner's records as the owner sees it: the task's text goes to
  // the agent, its webhook address and its tunnel, and none of them is asked what it may read here.
  const failing = withoutObservedValues(run).steps[stepId];
  const failingAgents = (run.defSnapshot.steps.find(s => s.id === stepId)?.agent) ?? '';
  const now = new Date().toISOString();
  const scope: AgentTaskScope[] = [
    { name: 'workflow-inspect', value: `${run.workflowId}/${run.runId}`, type: 'text', description: stepId },
  ];
  const record: AgentTaskRecord = {
    id: randomUUID(), agentGaii: inspectorGaii, ownerGaii: ownerGhii,
    title: `Inspect workflow "${run.workflowId}" — step "${stepId}" ${reason}`,
    description: [
      `A workflow step failed (${reason}).`,
      `Read the full run record with GET ${runPath} (MCP tool aimeat_workflow_run_get, id "${run.workflowId}",`,
      `run_id "${run.runId}"; it needs workflow:read). It holds defSnapshot, every step's`,
      `state (green / input-red / output-red / timed-out / skipped), and per-leaf expected-vs-observed.`,
      `Failing step: "${stepId}" (agent: ${Array.isArray(failingAgents) ? failingAgents.join(', ') : failingAgents}).`,
      `Checks, without the values they read (the run route shows what you may read): ${JSON.stringify(withoutRead(failing?.outputObserved ?? failing?.inputObserved ?? {})).slice(0, 1000)}.`,
      `Diagnose, auto-run any safe deterministic repairs, and report recommendations.`,
    ].join(' '),
    scope, rules: [], verification: { userExpects: '', technicalChecks: [] },
    todos: [], status: 'active', createdAt: now, updatedAt: now, lastEventAt: now,
  };
  await deps.storage.createAgentTask(record);
  await deps.storage.appendTaskEvent({ id: randomUUID(), taskId: record.id, type: 'started', message: `Workflow inspection requested for "${run.workflowId}" step "${stepId}" (${reason})`, timestamp: now });
  deps.webhookDispatcher?.dispatchWebhookEvent(inspectorGaii, 'task.approved', {
    task_id: record.id, title: record.title, description: record.description ?? '',
    has_todos: false, todo_count: 0, scope_summary: scope.map(s => `${s.name}:${s.value}`),
    created_at: now, auto_activated: true, workflow_id: run.workflowId,
  });
  // The tunnel, the half engine-steps.ts had been missing at both of its creation points until
  // 2026-09-08. An inspection task exists because something already failed, so this is the one an
  // agent least deserves to sleep through. → pitfalls §58
  emitDelivery({ target: inspectorGaii, kind: 'task_assigned', id: record.id, payload: record });
  return record.id;
}
