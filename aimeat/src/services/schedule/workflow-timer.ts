/**
 * @file src/services/schedule/workflow-timer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The timer of a workflow, seen as a schedule. The workflow's definition holds the time, and
 *   every save of the workflow writes the timer from it (workflow/lifecycle.ts syncWorkflowTriggers). A new
 *   time or a removal made on the schedule itself was undone by the workflow's next save, so both are made
 *   by saving the workflow, which an agent with workflow:write does without asking anybody. Pause, resume
 *   and Run now stay on the schedule: a save keeps a paused timer paused. A timer whose workflow is gone,
 *   or no longer starts on a clock, belongs to nothing and is changed and removed as any schedule.
 *   An agent of the owner that holds workflow:write pauses and resumes it too (agentRunsWorkflowTimers).
 * @structure isWorkflowTimer() · workflowTimerRefusal() · agentRunsWorkflowTimers() · isPauseOrResume()
 * @usage const refusal = await workflowTimerRefusal(storage, job);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { Storage, ScheduledJobRecord } from '../../storage/interface.js';
import type { ScheduleWriteCaller } from './internal/write-types.js';
import type { WorkflowDef } from '../../models/workflow-schemas.js';
import { getWorkflow } from '../workflow/store.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';

const workflowIdOf = (job: ScheduledJobRecord): string | null => {
    const id = (job.input as { workflowId?: unknown } | undefined)?.workflowId;
    return job.type === 'workflow' && typeof id === 'string' && id ? id : null;
};

/** Whether this schedule is the timer of a workflow that exists and starts on a clock. */
export async function isWorkflowTimer(storage: Storage, job: ScheduledJobRecord): Promise<boolean> {
    return (await workflowOfTimer(storage, job)) !== null;
}

/** The workflow whose timer this schedule is; null when it is the timer of none. */
async function workflowOfTimer(storage: Storage, job: ScheduledJobRecord): Promise<WorkflowDef | null> {
    const id = workflowIdOf(job);
    if (!id || !job.ownerScope) return null;
    const def = await getWorkflow(storage, job.ownerScope, id);
    return def?.trigger?.kind === 'schedule' ? def : null;
}

/** What a new time for a workflow's timer, or its removal, answers; null when the schedule is no workflow's timer. */
export async function workflowTimerRefusal(
    storage: Storage, job: ScheduledJobRecord,
): Promise<{ status: 409; code: 'WORKFLOW_TIMER'; message: string } | null> {
    const def = await workflowOfTimer(storage, job);
    if (!def) return null;
    // A published workspace workflow is changed by a draft and a new version; its installed copy takes no save.
    const at = def.scope;
    const place = at ? `organism_id "${at.organism}", ws "${at.ws}"` : '';
    const how = at
        ? `in its workspace: save a draft with a new trigger and publish it, on the workspace's page or with aimeat_workflow_save (id "${at.id}", ${place}) and then aimeat_workflow_publish (the same id, organism_id and ws)`
        : 'in the workflow: on its page (/v1/profile?tab=workflows), or with aimeat_workflow_save and a new trigger';
    const run = at ? `aimeat_workflow_run (id "${at.id}", ${place})` : 'aimeat_workflow_run';
    return {
        status: 409, code: 'WORKFLOW_TIMER',
        message: `This is the timer of the workflow "${at?.id ?? workflowIdOf(job)}", and the workflow has the time. Change the time, or take the timer off, ${how}. `
            + `The schedule was not changed. On the schedule you can pause it and turn it on again. To run it now, run the workflow (${run}).`,
    };
}

/**
 * Whether this caller is one of the owner's agents with workflow:write, asking about a workflow's timer. It
 * already changes, runs and deletes the owner's workflows, so it pauses and resumes their timers. An app and
 * an ecosystem app are not the owner's agents, and "run now" stays with who manages the schedule: it runs with
 * the rights of the timer's maker, where aimeat_workflow_run runs with the agent's own.
 */
export function agentRunsWorkflowTimers(caller: ScheduleWriteCaller, ownerScope: string, job: ScheduledJobRecord): boolean {
    return job.ownerScope === ownerScope && workflowIdOf(job) !== null
        && !caller.isOwnerSession && !caller.isApp && !caller.appGrant && !caller.isEcosystem
        && scopeIsCovered(caller.scopes, 'workflow:write');
}

/** Whether an edit only pauses or resumes; an edit form that sends the stored time along counts as that. */
export function isPauseOrResume(patch: Record<string, unknown>, job: ScheduledJobRecord): boolean {
    return typeof patch.enabled === 'boolean' && Object.entries(patch).every(([k, v]) => v === undefined || k === 'enabled'
        || (k === 'cron' && v === job.cron) || (k === 'timezone' && v === (job.timezone ?? '')));
}
