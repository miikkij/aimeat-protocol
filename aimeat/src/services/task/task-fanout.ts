/**
 * @file src/services/task/task-fanout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Everything that happens BECAUSE a task finished, in one place, for every door.
 *
 *   WHY. Completing a task writes one record and sets off eight other things, and all eight lived
 *   inside the HTTP handler. `aimeat_task_complete` wrote the record and did none of them, which is
 *   the worst shape a side effect can have: the tool answered "completed: true", the task showed as
 *   done, and everything downstream of it simply never happened.
 *
 *   What that cost, in the order a person would notice it:
 *
 *     - A WORKFLOW RUN THAT DISPATCHED THE TASK NEVER ADVANCED. The engine learns a step is over
 *       from onTaskTerminal. An agent completing its own work over MCP left the run sitting on that
 *       step, and a reload does not fix a hung run.
 *     - THE OPEN ITEM THE PERSON SWITCHED ON NEVER CLOSED. The pool's one indirect write is this,
 *       made on the evidence of a completed task, so the item stayed on until somebody closed it by
 *       hand.
 *     - THE AUTOMATION REPORT WAS NEVER SENT and the advisory outbox was never drained, so a recipe
 *       with email:true produced work and no report.
 *     - THE AGENT'S OWN COUNTERS DID NOT MOVE. recordTaskCompleted is where tasksCompleted and the
 *       token totals come from, so an agent working through MCP looked idle in its own quality view.
 *     - THE RUNNER'S LIVE-TRACE KEY WAS NEVER RECLAIMED. One key per completed task, forever,
 *       against a 1000-key ceiling: 991 of them were measured on aimeat.io on 2026-08-09.
 *     - AND THE PUBLIC FEED missed a public deliverable.
 *
 *   One capability, one implementation, whatever the interface — CLAUDE.md, Backend.
 * @structure
 *   - afterTaskCompleted() — the eight things a completion sets off
 *   - afterTaskFailed() — the two a failure sets off
 *   - completeTask() — the whole completion: the state move, the stamp, the event and the fan-out
 *   - failTask() — the whole failure: the state move, the event and the fan-out
 *   - declineTask() — the agent's refusal with its reason: the state move, the event, the feed row
 *     and the workflow step, and none of the failure tail
 * @usage
 *   const done = await completeTask({ storage, config }, task,
 *     { message, deliverableKey, pipeline: 'rest.task_complete' }, resolve(req));
 *   if (!done.ok) { … done.status / done.code / done.message … }
 * @version-history
 *   2026-12-26 — A finished, failed or declined task's event row leads to the task on the home; it led to
 *     an address whose task no page read (services/home-record/task-address.ts).
 *   2026-12-16 — completeTask, failTask and declineTask move the task only from the status they read
 *     (services/agent-tasks/move.ts); a move another writer got to first answers 409 INVALID_STATE and runs no
 *     event, provenance record or fan-out. The from-lists are task-rules.ts TASK_MOVES_FROM (security
 *     review portion 19, F-71e42000c5).
 *   2026-12-08 — completeTask takes `costUsd`, what the agent reports the work cost, kept in the task's telemetry as
 *     reported (reportedCost); a workflow run shows it as reported spend, never against its cap (landing L4b).
 *   2026-12-08 — completeTask takes `model` and `provider`, the model the agent reports it ran on, kept in the task's
 *     telemetry as reported (workflow pipelines plan, landing L2).
 *   2026-11-13 — reclaimTaskLiveTrace comes from services/agent-tasks/live-trace.ts, not from a route
 *     file (structure programme 2026-11, unit 4).
 *   2026-11-04 — The running workflow engine is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveWorkflowEngine (codebase analysis 2026-11-03, item D-i).
 *   v1.10.0 — 2026-11-02 — A completed task whose schedule said deliver: "owner" has its result handed to
 *     the owner by the node (services/task-result-delivery.ts).
 *   v1.9.0 — 2026-10-31 — The onboarding smoke test does not reach the owner's home feed when it
 *     finishes; it is the agent's own check, not work the owner asked for (Jouni v27 P6).
 *   v1.8.0 — 2026-10-25 — A task that does a work of an agent goal (workTrackingCode goal:…) settles
 *     that work on done, failed and declined, and the goal moves on (services/goals/goals-hooks.ts).
 *   v1.7.0 — 2026-10-20 — The public feed entry for a completed task names the public deliverable
 *     instead of the task title, and it is written only for a deliverable the task produced
 *     (deliverableOfTask). The title is the task creator's private text, the assigned agent may
 *     change it before completing, and any public record in the agent's namespace used to unlock
 *     the entry (secaudit 2026-10, agent-task-fanout.ts:afterTaskCompleted:feed-copies-task-title).
 *   v1.6.0 — 2026-10-11 — afterTaskCompleted shares the task's result with the workspace the owner
 *     named for the agent's work (services/agent-workplace.ts shareFinishedWork).
 *   v1.5.0 — 2026-10-08 — completeTask() takes the session's scopes and answers a declaration the
 *     caller may not make as a 403 result before the state move, so the REST route can carry
 *     ai_provenance (aiprov D5). The public feed entry for a public deliverable no longer copies the
 *     private completion message, which went out with no provenance and no label (D7).
 *   v1.5.0 — 2026-10-08 — afterTaskCompleted marks a UCP order's line delivered and sends the order
 *     webhook when the task fulfils an order an AI platform placed (commerce/ucp-guest-checkout.ts).
 *   v1.4.0 — 2026-10-04 — declineTask(): a task the agent refused with its reason ends as 'declined',
 *     not 'failed' (hosted fleet report, 2026-10-03).
 *   v1.3.0 — 2026-08-24 — completeTask() refuses a plan-less Hello Integration test task. It used to
 *     succeed, which passed onboarding step 10 and jammed step 9 for good. Reason on the gate.
 *   v1.2.0 — 2026-08-14 — completeTask(). The last writing tool surface: aimeat_task_complete wrote
 *     the same two records POST /v1/agents/:name/tasks/:id/complete writes, and the two copies had
 *     drifted three ways. The reasons are on the function.
 *   v1.1.0 — 2026-08-12 — recordTaskCompleted logs and continues instead of rejecting. Both doors
 *     await this function, and the REST door now answers after it, so a storage hiccup in the
 *     counters must not turn a task that IS done into a 500.
 *   v1.0.0 — 2026-08-11 — Extracted from routes/agent-tasks/completion.ts (August 2026 audit, the
 *     side-effect sweep) so the tool surface stops being a completion that completes nothing.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentTaskRecord } from '../../storage/interface.js';
import { recordTaskCompleted, recordTaskFailed } from '../activity/activity-recorder.js';
import { nodeContext } from '../node/context.js';
import { notifyAutomationTaskComplete } from '../ecosystem/automation-notify.js';
import { deliverTaskResult } from './result-delivery.js';
import { processAutomationAdvisories } from '../ecosystem/automation-advisories.js';
import { closeItemsForTask } from '../open-items/open-items.js';
import { reclaimTaskLiveTrace } from '../agent-tasks/live-trace.js';
import { recordPublicActivity } from '../activity/public-activity.js';
import { emitChange } from '../event-bus.js';
import { provenanceForWrite, provenanceDeclarationRefusal, type DeclaredProvenance } from '../ai-provenance/provenance.js';
import { isOnboardingTestTask } from '../agent-tasks/onboarding-test-task.js';
import { logger } from '../../utils/logger.js';
import { recordAccountEvent } from '../account/events.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { onUcpTaskDone } from '../../commerce/ucp-guest-checkout.js';
import { shareFinishedWork } from '../agent/workplace.js';
import { onGoalTaskSettled } from '../goals/goals-hooks.js';
import { TASK_MOVES_FROM } from '../agent/task-rules.js';
import { moveTask } from '../agent-tasks/move.js';
import { taskHomePath } from '../home-record/task-address.js';

interface Deps { storage: Storage; config: AimeatConfig }

/**
 * Is the record at the named deliverable key work of THIS task? The key is whatever the agent typed
 * at completion, and the record is read from the agent's own namespace, so before this check any
 * public record the agent held unlocked a public feed entry about a task it had nothing to do with.
 * The node keeps no link between a record and a task, and the one fact it does have is the time: a
 * record last written before the task existed was not produced by it. An unreadable date on either
 * side answers no, because the feed entry is the thing that must be certain.
 */
function deliverableOfTask(recordUpdatedAt: string | undefined, taskCreatedAt: string): boolean {
    const wrote = Date.parse(recordUpdatedAt ?? '');
    const made = Date.parse(taskCreatedAt ?? '');
    return Number.isFinite(wrote) && Number.isFinite(made) && wrote >= made;
}

/**
 * A task reached 'done'. Everything here is best-effort and isolated: none of it may fail a
 * completion that already happened, and each failure is logged with the task it belongs to.
 *
 * `updated` is the record as stored after the completion, because it carries the deliverableKey the
 * agent just set; `task` is the pre-update copy the workflow engine and the activity recorder read.
 */
export async function afterTaskCompleted(
    deps: Deps,
    task: AgentTaskRecord,
    updated: AgentTaskRecord | null,
    message: string,
    deliverableKey: string | undefined,
    /** The principal whose live view should skip its own echo, when the door knows it. */
    actor?: string,
): Promise<void> {
    const { storage, config } = deps;
    const id = task.id;

    // The agent's counters are the ONE step a caller waits for, because a completion is read
    // straight back: the Activity tab refreshes on the change event and an agent reads its own
    // /capabilities. Everything below is fire-and-forget by design.
    //
    // It still may not fail a completion that already happened, so it logs and continues rather than
    // rejecting into the door. Both doors await this function, so the guarantee lives here, once.
    await recordTaskCompleted(storage, task.agentGaii, task.telemetry)
        .catch(e => logger.error('moving the agent counters after a completed task failed', { taskId: id, error: String(e) }));

    // If this task came from the owner's intent pool, the intent closes here. The SERVER does it:
    // the agent never writes into the owner's namespace, so the pool's one indirect write is this,
    // and it happens on the evidence of a completed task rather than on the agent's say-so.
    void closeItemsForTask(storage, config, task)
        .catch(e => logger.error('switching off the open item behind a task failed', { taskId: id, error: String(e) }));

    emitChange('agent-tasks', actor);

    // Where the owner said this agent's work goes: the result is shared with that workspace
    // (services/agent/workplace.ts). It never throws, and with no workplace set it is one read.
    void shareFinishedWork({ storage, config }, task, deliverableKey ?? updated?.deliverableKey);

    // The owner's own "what has happened". Their agent finishing work is the single most ordinary
    // thing they would want told without asking for it. The onboarding smoke test is not work the
    // owner asked for: an agent connecting finishes it by itself, and on a node bought a minute
    // earlier the Home's first news read "concierge finished: Onboarding verification" (Jouni v27
    // P6, 2026-10-31). The task stays on the agent's Activity tab.
    void (async () => {
        if (await isOnboardingTestTask(storage, task)) return;
        await recordAccountEvent(storage, {
            ownerGhii: ownerGhiiOf(task.agentGaii),
            kind: 'agent_task_done',
            actorGaii: task.agentGaii,
            subject: id,
            link: taskHomePath(task.agentGaii, id),
            data: { agent: task.agentGaii.split('#')[0], title: task.title ?? '' },
        }, config);
    })().catch(e => logger.error('recording a finished task for the home feed failed', { taskId: id, error: String(e) }));

    // Public landing feed — only when the agent published a PUBLIC deliverable (a real material).
    if (deliverableKey) {
        void (async () => {
            const rec = await storage.getMemory(task.agentGaii, deliverableKey);
            if (rec?.visibility !== 'public') return;
            // And only for a record THIS task produced (deliverableOfTask).
            if (!deliverableOfTask(rec.updatedAt, task.createdAt)) return;
            await recordPublicActivity(storage, config, {
                category: 'agents',
                actor: task.agentGaii,
                // What this entry is about is the public record, and its key is already public: the
                // link below reads it with no token. THE TASK TITLE IS NOT. The person who
                // commissioned the task wrote it for the agent, and the assigned agent may change it
                // while the task runs (routes/agent-tasks/lifecycle.ts), so copying it here put text
                // of the agent's own choosing on the anonymous feed, with no publish gate in front
                // of it (secaudit 2026-10). Same reason the completion message left this entry
                // (aiprov D7): activity/public-activity.ts admits already-public fields only.
                summary: `Agent ${task.agentGaii.split('#')[0]} published "${deliverableKey}"`,
                detail: '',
                link: `/v1/memory/${encodeURIComponent(task.agentGaii)}/${encodeURIComponent(deliverableKey)}`,
            });
        })().catch(e => logger.error('public activity (task deliverable) failed', { taskId: id, error: String(e) }));
    }

    // If this task was dispatched by a workflow, advance that run (output check → next step).
    nodeContext().workflow?.onTaskTerminal(task, 'done')
        .catch(e => logger.error('workflow advance on task done failed', { taskId: id, error: String(e) }));

    // If this task does a work of an agent goal, the goal records the result and moves on.
    void onGoalTaskSettled(deps, { ...(updated ?? task), deliverableKey: deliverableKey ?? updated?.deliverableKey ?? task.deliverableKey }, 'done', message);

    // A fulfilment task of an order an AI platform placed over UCP: its line is delivered, and the
    // platform hears it in the order webhook (commerce/ucp-guest-checkout.ts). Returns at once for
    // any other task, and never throws.
    void onUcpTaskDone(storage, config, updated ?? task);

    // The runner's live-progress record is spent now that the task is done: reclaim its key rather
    // than hold one per completed task forever. Safe to run concurrently with the workflow advance
    // above — a step's success signal globs the agent's DELIVERABLE keys, never this
    // `agents.{name}.tasks.{id}.` prefix, so the two never touch the same record.
    void reclaimTaskLiveTrace(storage, task);

    // B6 — if this task was materialised by an ecosystem-app automation recipe with email:true,
    // email the owner a short report + store an in-app report record.
    void notifyAutomationTaskComplete(storage, config, updated ?? task, message)
        .catch(e => logger.error('automation completion notify failed', { taskId: id, error: String(e) }));

    // A scheduled task whose schedule says `deliver: "owner"`: the node hands its result to the owner
    // (bell, and email when it can), so the promise does not rest on the agent calling a tool.
    void deliverTaskResult(storage, config, { ...(updated ?? task), deliverableKey: deliverableKey ?? updated?.deliverableKey ?? task.deliverableKey }, message);

    // B7/B8 — drain the owner's advisory outbox for this app: deliver immediately (no approval) over
    // the connector tunnel, or gate behind owner approval.
    void processAutomationAdvisories(storage, config, updated ?? task)
        .catch(e => logger.error('automation advisory drain failed', { taskId: id, error: String(e) }));
}

/** A task reached 'failed'. The counters move and the workflow run learns the step is over. */
export async function afterTaskFailed(
    deps: Deps,
    task: AgentTaskRecord,
    actor?: string,
): Promise<void> {
    await recordTaskFailed(deps.storage, task.agentGaii);
    emitChange('agent-tasks', actor);
    void recordAccountEvent(deps.storage, {
        ownerGhii: ownerGhiiOf(task.agentGaii),
        kind: 'agent_task_failed',
        actorGaii: task.agentGaii,
        subject: task.id,
        link: taskHomePath(task.agentGaii, task.id),
        data: { agent: task.agentGaii.split('#')[0], title: task.title ?? '' },
    }, deps.config);
    nodeContext().workflow?.onTaskTerminal(task, 'failed')
        .catch(e => logger.error('workflow advance on task fail failed', { taskId: task.id, error: String(e) }));
    void onGoalTaskSettled(deps, task, 'failed', '');
}

/**
 * The states a task may be completed from. STALLED counts, for the same reason it counts on
 * FAILABLE_STATES: the stall detector flips the state on a clock, not on evidence that the work
 * stopped, so an agent that went quiet and came back holding a deliverable is handing in real work.
 * A late deliverable is more useful than a refusal.
 *
 * draft / queued / paused / revision_requested / done / failed are not completable. Those need an
 * explicit owner-driven transition first (POST …/start), and a completion arriving before it would
 * be reporting work on a task nobody has released.
 */
export const COMPLETABLE_STATES: readonly string[] = TASK_MOVES_FROM.complete;

/** What a door supplies about the completion itself. Everything else is read off the task. */
export interface CompleteTaskInput {
    /** What the owner reads under the task. Blank or absent becomes 'Task completed'. */
    message?: string;
    /**
     * Memory key, under the AGENT's namespace, where the deliverable was published. It is what the
     * owner's task card links to, and a PUBLIC record named here is what reaches the node's activity
     * feed. Trimmed and capped at 256 characters here so both doors cap it the same way.
     */
    deliverableKey?: string;
    /** A provenance record the caller already holds and is attaching. Checked against its own account. */
    declaredProvenanceId?: string;
    /** What the caller said about how the completion message was made. */
    declaredProvenance?: DeclaredProvenance;
    /** The session's own scopes, when the caller has them: a declaration needs provenance:write there too. */
    scopes?: readonly string[];
    /** Which road this came down, for the provenance record: 'mcp.task_complete' | 'rest.task_complete'. */
    pipeline: string;
    /**
     * The model the agent says it did the work on, and its provider: kept on the task as reported, never
     * verified. A workflow run's log records it for the step the task belonged to (services/workflow/internal/run-log.ts).
     */
    model?: string;
    provider?: string;
    /**
     * What the agent says the work cost, in US dollars: kept on the task as reported, never verified. A workflow
     * run shows it as reported spend and does not count it toward maxCostUsd, which counts only what the node measured.
     */
    costUsd?: number;
}

/** The most a completion may report its work cost, in US dollars. */
export const REPORTED_COST_MAX_USD = 1_000_000;
/** A reported cost as the task keeps it: a finite number from 0 to REPORTED_COST_MAX_USD, else nothing. */
export const reportedCost = (v: unknown): number | undefined =>
    (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= REPORTED_COST_MAX_USD ? v : undefined);

/** The longest model or provider name a completion keeps. */
const REPORTED_NAME_MAX = 200;
/** A reported model or provider as the task keeps it: a trimmed string within the limit, or nothing. */
const reportedName = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined;
    // Control characters (code points below 32, and 127) are dropped: a name is one plain line.
    const t = [...v].filter(ch => { const c = ch.charCodeAt(0); return c >= 32 && c !== 127; }).join('').trim();
    return t ? t.slice(0, REPORTED_NAME_MAX) : undefined;
};

export type CompleteResult =
    | { ok: true; task: AgentTaskRecord; aiProvenanceId?: string }
    | { ok: false; status: number; code: string; message: string };

/**
 * Move a task to 'done', stamp the completion message, append the event, and run the fan-out.
 *
 * Written out on both doors until now, and the two copies had drifted three ways. Each one was
 * measured, and not one of them was caught by a suite:
 *
 *   - THE TOOL ACCEPTED ONLY AN ACTIVE TASK. So an agent that crashed, was flipped to stalled by the
 *     detector's clock and came back could not report the work it had finished. Exactly the
 *     narrowing failTask() was written to close on the failure path.
 *   - THE TOOL HAD NO WAY TO NAME A DELIVERABLE. `deliverable_key` is the pointer the owner's UI
 *     follows and the one thing that puts a public deliverable on the node's activity feed, so an
 *     agent working over MCP published its result into silence.
 *   - ONLY THE TOOL STAMPED PROVENANCE. See the note on the stamp below.
 */
export async function completeTask(
    deps: Deps,
    task: AgentTaskRecord,
    input: CompleteTaskInput,
    /**
     * The RESOLVED identity of whoever is completing: resolveIdentity(req.auth!) over REST, the
     * agent's own GAII over MCP. It does double duty deliberately. It is the principal the
     * provenance record names AND the live view that skips its own echo, and those are the same
     * party by definition.
     */
    actor: string,
): Promise<CompleteResult> {
    if (!COMPLETABLE_STATES.includes(task.status)) {
        return {
            ok: false, status: 409, code: 'INVALID_STATE',
            message: `Only active or stalled tasks can be completed (current: ${task.status})`,
        };
    }

    // THE ONBOARDING SMOKE TEST IS NOT DONE UNTIL IT HAS BEEN PLANNED, and this is the only place
    // that can say so before the fact.
    //
    // Hello Integration is two steps over one task: `accept_test_task` passes when the task carries
    // todos, `complete_test_task` when it reaches done. Nothing connected them, so completing the
    // task unplanned passed step 10 and left step 9 pending — and PERMANENTLY, because a done task
    // refuses a plan (canProposeTodos, services/agent/task-rules.ts). The agent sat at 6/7 with no
    // call it could make to get out, and re-running /start only bought it a fresh task to strand
    // itself on. Every task-runner agent hit it: their tasks are auto-activated, and the test task is
    // born active for every mode, so a runner that proposes plans on QUEUED tasks alone never
    // proposes one here. That is the aimeat-crewai daemon, among others.
    //
    // Refuse before you write. The task stays active, so the plan it names is still proposable, and
    // the runtime hears WHICH call is missing instead of being told it succeeded.
    const hasLivePlan = (task.todos ?? []).some(t => t.status !== 'outdated');
    if (!hasLivePlan && await isOnboardingTestTask(deps.storage, task)) {
        return {
            ok: false, status: 409, code: 'PLAN_REQUIRED',
            message: 'This is your Hello Integration test task and it has no plan yet. Propose one '
                + 'first (aimeat_task_propose_todos, or POST /v1/agents/{name}/tasks/'
                + `${task.id}/propose-todos) with 2-6 todos, then complete the task. Completing it `
                + 'unplanned would leave onboarding step accept_test_task stuck for good.',
        };
    }

    // An empty completion message tells the owner nothing and hashes to nothing useful in the
    // provenance record, so blank and absent get the same default.
    const message = input.message?.trim() ? input.message : 'Task completed';
    const deliverableKey = input.deliverableKey?.trim()
        ? input.deliverableKey.trim().slice(0, 256)
        : undefined;

    // WHERE THE PROVENANCE STAMP BELONGS: here, so BOTH doors carry it.
    //
    // "The tool stamps and REST does not" looks like it could be correct, because a message an agent
    // composes is model-written and a person's is not. It is half right, and the half it gets wrong
    // is WHICH DOOR DECIDES. provenanceForWrite() already answers that question from the PRINCIPAL: a
    // GHII writing through their own token is left alone, because stamping a person's own words would
    // be a false statement about authorship, while a GAII or GEAI that declared nothing is recorded
    // as model-written. So the owner clicking Complete in the dashboard gets no stamp and an agent
    // completing over REST gets the same stamp it gets over MCP. Minting on one door only made the
    // label depend on which client wrote it, which is a split a reader can neither see nor account
    // for, and it is the same thing routes/boards.ts closed in TARGET-058 Phase 9.
    //
    // The DECLARATION reaches this function from both doors since 2026-10-08 (aiprov D5): the REST
    // route takes `ai_provenance` too, so a connector or fleet agent can say how its completion was
    // made. It is scope-gated on `provenance:write` on both, asked here of the grant and the session.
    //
    // REFUSED BEFORE THE STATE MOVE, as a result rather than a throw, so the REST route answers 403
    // and not 500, and the task stays where it was.
    const provenanceRefused = await provenanceDeclarationRefusal(deps.storage, {
        principal: actor, declaredId: input.declaredProvenanceId, declared: input.declaredProvenance,
        enabled: deps.config.aiProvenance, scopes: input.scopes,
    });
    if (provenanceRefused) {
        return { ok: false, status: 403, code: provenanceRefused.code, message: provenanceRefused.message };
    }

    const now = new Date().toISOString();
    // The model the agent reported, in the task's telemetry beside its counters, as it said it.
    const model = reportedName(input.model);
    const provider = reportedName(input.provider);
    const costUsd = reportedCost(input.costUsd);
    // THE MOVE, ONLY FROM THE STATUS READ (services/agent-tasks/move.ts). A completion that another writer
    // got to first (a second completion, the owner's Pause) answers 409 and runs nothing below: no
    // provenance record, no event, no fan-out.
    const moved = await moveTask(deps.storage, task, {
        status: 'done',
        completedAt: now,
        lastEventAt: now,
        updatedAt: now,
        ...(deliverableKey ? { deliverableKey } : {}),
        ...(model || provider || costUsd !== undefined ? { telemetry: { ...(task.telemetry ?? {}), ...(model ? { model } : {}), ...(provider ? { provider } : {}), ...(costUsd !== undefined ? { costUsd } : {}) } } : {}),
    });
    if (!moved.ok) return moved;
    const updated = moved.task;

    const aiProvenanceId = await provenanceForWrite(deps.storage, {
        principal: actor,
        scopes: input.scopes,
        content: message,
        declaredId: input.declaredProvenanceId,
        declared: input.declaredProvenance,
        pipeline: input.pipeline,
        // Never public, but a PERSON reads it, and that is what decides whether a label is owed.
        surface: { visibility: 'private', humanAudience: true },
        labelPolicy: deps.config.aiLabelPublic,
        nodeId: deps.config.nodeId,
        baseUrl: deps.config.baseUrl,
        enabled: deps.config.aiProvenance,
    });

    // The provenance link rides in the event's `details` rather than in a column of its own, unlike
    // memory / apps / direct messages. `details` is already the designed home for per-event metadata,
    // and a column carried by exactly one of thirteen event types would be the odd row out in every
    // query that touches the table. The RECORD is the same record everywhere; only the pointer's
    // address differs.
    await deps.storage.appendTaskEvent({
        id: randomUUID(),
        taskId: task.id,
        type: 'completed',
        message,
        ...(aiProvenanceId ? { details: { aiProvenanceId } } : {}),
        timestamp: now,
    });

    // The key this completion names, or one an earlier step already put on the task. REST passed only
    // the first and the tool only the second, so between them a completion could carry a deliverable
    // and still miss the feed. Reading it is safe either way: the fan-out publishes nothing unless the
    // record at that key is actually public.
    await afterTaskCompleted({ storage: deps.storage, config: deps.config }, task, updated ?? null,
        message, deliverableKey ?? updated?.deliverableKey ?? task.deliverableKey, actor);

    return { ok: true, task: updated ?? task, ...(aiProvenanceId ? { aiProvenanceId } : {}) };
}

/** The states a task may be failed from. STALLED counts: an agent that crashed still gets to say so. */
export const FAILABLE_STATES: readonly string[] = TASK_MOVES_FROM.fail;

export type FailResult =
    | { ok: true; task: AgentTaskRecord }
    | { ok: false; status: number; code: string; message: string };

/**
 * Move a task to 'failed', append the event, and run the fan-out.
 *
 * Written out on both doors, and the copy had narrowed it: the tool surface accepted only an ACTIVE
 * task, so an agent whose task had STALLED — which is the ordinary case for an agent that crashed —
 * could not report the failure at all. The task sat stalled, the workflow run that dispatched it
 * stayed on that step, and nothing said why.
 */
export async function failTask(
    deps: Deps,
    task: AgentTaskRecord,
    reason: string,
    actor?: string,
): Promise<FailResult> {
    if (!FAILABLE_STATES.includes(task.status)) {
        return {
            ok: false, status: 409, code: 'INVALID_STATE',
            message: `Only active or stalled tasks can be failed (current: ${task.status})`,
        };
    }
    const now = new Date().toISOString();
    // Only from the status read (services/agent-tasks/move.ts): a failure another writer got to first runs nothing.
    const moved = await moveTask(deps.storage, task, {
        status: 'failed',
        completedAt: now,
        lastEventAt: now,
        updatedAt: now,
    });
    if (!moved.ok) return moved;
    const updated = moved.task;
    await deps.storage.appendTaskEvent({
        id: randomUUID(),
        taskId: task.id,
        type: 'failed',
        message: reason,
        timestamp: now,
    });
    await afterTaskFailed(deps, task, actor);
    return { ok: true, task: updated ?? task };
}

/**
 * The states a task may be declined from: before the work starts (queued) and while it runs (active,
 * stalled). An agent reads the request and may find it is not one it should take, at either point.
 */
export const DECLINABLE_STATES: readonly string[] = TASK_MOVES_FROM.decline;

/** The longest reason kept. A refusal is a sentence or two; this only stops a runaway string. */
export const DECLINE_REASON_MAX = 2000;

/**
 * Move a task to 'declined': the agent refused the request and said why. A correct refusal, not an
 * error, so none of the failure tail runs: no failure counter moves, the agent's success rate is
 * untouched, and the owner's feed files it with the agents' news rather than under trouble.
 * Measured on a hosted place, 2026-10-03: a CRM agent given an off-topic task refused it properly,
 * could only end the task with /fail, and the customer's task list showed "failed".
 *
 * The reason is the 'declined' event's message, where taskOutcome reads it (services/task/outcome.ts).
 */
export async function declineTask(
    deps: Deps,
    task: AgentTaskRecord,
    reason: string,
    actor?: string,
): Promise<FailResult> {
    const why = reason.trim();
    if (!why) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'reason is required: say why the request is declined.' };
    }
    if (why.length > DECLINE_REASON_MAX) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `reason is at most ${DECLINE_REASON_MAX} characters.` };
    }
    if (!DECLINABLE_STATES.includes(task.status)) {
        return {
            ok: false, status: 409, code: 'INVALID_STATE',
            message: `Only queued, active or stalled tasks can be declined (current: ${task.status})`,
        };
    }
    const now = new Date().toISOString();
    // Only from the status read (services/agent-tasks/move.ts): a decline another writer got to first runs nothing.
    const moved = await moveTask(deps.storage, task, {
        status: 'declined',
        completedAt: now,
        lastEventAt: now,
        updatedAt: now,
    });
    if (!moved.ok) return moved;
    const updated = moved.task;
    await deps.storage.appendTaskEvent({
        id: randomUUID(),
        taskId: task.id,
        type: 'declined',
        message: why,
        timestamp: now,
    });
    emitChange('agent-tasks', actor);
    void recordAccountEvent(deps.storage, {
        ownerGhii: ownerGhiiOf(task.agentGaii),
        kind: 'agent_task_declined',
        actorGaii: task.agentGaii,
        subject: task.id,
        link: taskHomePath(task.agentGaii, task.id),
        data: { agent: task.agentGaii.split('#')[0], title: task.title ?? '', reason: why.slice(0, 280) },
    }, deps.config);
    // The step a workflow dispatched this task for has ended; the engine judges it by its output.
    nodeContext().workflow?.onTaskTerminal(task, 'declined')
        .catch(e => logger.error('workflow advance on task decline failed', { taskId: task.id, error: String(e) }));
    void onGoalTaskSettled(deps, task, 'declined', why);
    return { ok: true, task: updated ?? task };
}
