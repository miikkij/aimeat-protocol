/**
 * @file src/services/task/start-op.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Starting a task: one implementation behind POST /v1/agents/:name/tasks/:id/start and
 *   the aimeat_task_start MCP tool.
 *
 *   WHO MAY START. The owner in person and a same-owner app holding task:write: any queued, paused or
 *   stalled task of the owner's. When the app's start lifts a wait that only the owner in person
 *   lifts otherwise, the owner gets a trail entry and a notification (app-start-notice.ts), and when
 *   the owner set the agent's taskStartAppWaits, the app is decided as the delegate below is. Another of the owner's agents holding task:write (the person's own
 *   chat AI, acting on their word): only a QUEUED task, never its own (the propose-before-start rule).
 *   Until 2026-10-02 only the browser could start a task, so a person working through their AI had no
 *   way to say "go ahead". With agent:write beside task:write that agent also starts a PAUSED or
 *   STALLED task again, by the rule of the other moves (manage-rule.ts).
 *   A HELD task (its agent, or its plan, can spend, send or delete as the owner) asks more of that
 *   agent: agent:write, agent:permissions-add and the very permissions the task is held for, the
 *   words with which it can already let the agent start such work by itself (task-start-write.ts
 *   setAgentTaskStartFloor). holdRefusal() is that rule (Jouni, 2026-12-25).
 *
 *   THE WAKE. The push carries a delivery id of its own (taskWakeId). With the task id, the tunnel
 *   skipped it as already acknowledged (the create push used that id first), and a hosted agent woke
 *   on its runtime's own re-list about 90 s later instead of at once.
 * @structure TaskStartDeps · TaskStartRefusal · startWaitingTask() · restartRefusal() · holdRefusal() · delegateRefusal()
 * @usage
 *   const out = await startWaitingTask({ storage, config, webhook }, caller, req.auth!.owner, id);
 *   if (!out.ok) return res.status(out.status).json(error(nodeId, out.code, out.message));
 * @version-history
 *   2026-12-30 — taskWakeId comes from services/agent-record/task-wake.ts.
 *   2026-12-26 — A task of an account the caller has no relation to reads as missing (consumer accounts phase 3).
 *   2026-12-25 — `by`: an agent of the owner that may steer the task starts a paused or stalled one
 *     again, and the owner's feed names it (security review, item E1.4). One that holds the
 *     permissions a task is held for starts the held task too (item E1.8), and a delegate's start
 *     writes only on the version it was decided on.
 *   2026-12-16 — The start moves the task only from the status read (services/agent-tasks/move.ts): a second
 *     Start at the same moment answers 409 INVALID_STATE in place of 500 or a second start (security
 *     review portion 19, C3).
 *   v1.3.0 — 2026-11-19 — An app's start that lifts a wait for the owner in person is noted to the
 *     owner (trail and notification), and the agent's taskStartAppWaits makes the app wait like a
 *     delegate. The delegate checks move unchanged into delegateRefusal() (feature audit 2026-11-19, 2.1).
 *   v1.2.1 — 2026-10-28 — The delegate check reads the agent record as it is: the node no longer
 *     narrows an agent holding `*` by itself (Jouni, 2026-10-28).
 *   v1.2.0 — 2026-10-18 — The delegate check reads the agent through startFactsOf
 *     (services/scope-auto-narrow.ts): a `*` agent whose record is ready is narrowed first.
 *   v1.1.0 — 2026-10-11 — A start on a stopped agent's task is refused for every caller, 409 AGENT_STOPPED.
 *   v1.0.0 — 2026-10-02 — Extracted from routes/agent-tasks/lifecycle.ts, with the agent caller and
 *     the per-transition wake id added.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentTaskRecord, AgentTaskTodo } from '../../storage/interface.js';
import type { createWebhookDispatcher } from '../webhook-dispatcher.js';
import {
    decideTaskStart, mayStartWaitingTask, appStartWaits, mayMoveFrom, TASK_START_FLOOR, type StartCaller, type TaskStartDecision,
} from '../agent/task-rules.js';
import { taskWakeId } from '../agent-record/task-wake.js';
import { knownTask } from '../known/task.js';
import { moveTask } from '../agent-tasks/move.js';
import { waitReason } from './start-notice.js';
import { isStopped } from '../agent-record/stop-rules.js';
import { noteAppStart, type AppStartWhy } from './internal/app-start-notice.js';
import { taskManageRefusal, MANAGE_TASK_SCOPES } from './internal/manage-rule.js';
import { siblingActRefusal } from '../agent/sibling-act.js';
import { recordAgentAct } from '../agent-record/act-feed.js';
import type { CallerContext } from '../caller-context.js';
import { recordTaskStarted } from '../activity/activity-recorder.js';
import { emitChange, emitDelivery } from '../event-bus.js';
import { emitResourceUpdated } from '../resource-events.js';
import { logger } from '../../utils/logger.js';

export interface TaskStartDeps {
    storage: Storage;
    config: AimeatConfig;
    /** The agent webhook fan-out, when the caller holds one (the HTTP router does, MCP does not). */
    webhook?: ReturnType<typeof createWebhookDispatcher>;
}

export interface TaskStartRefusal { ok: false; status: number; code: string; message: string; details?: unknown }

/**
 * Start `taskId` for `caller`, who acts in the account `callerOwner` (a bare account name). `by` is
 * the same caller as the shared rules read it; without it an agent starts only a queued task.
 */
export async function startWaitingTask(
    deps: TaskStartDeps,
    caller: StartCaller,
    callerOwner: string,
    taskId: string,
    by?: CallerContext,
): Promise<{ ok: true; task: AgentTaskRecord; appStartNoted?: boolean } | TaskStartRefusal> {
    const { storage, config } = deps;
    const task = await knownTask(storage, config.nodeId, { principal: caller.principal, owner: callerOwner }, taskId);
    if (!task) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Task not found' };

    // The owner's own task, whoever asks. A visitor from another node carries its home identity as
    // `owner` (auth/jwt.ts), so it never matches a local account here.
    if (task.ownerGaii !== `${callerOwner}@${config.nodeId}`) {
        return { ok: false, status: 403, code: 'FORBIDDEN', message: 'This task belongs to another account.' };
    }

    // Allow recovery from 'stalled': the stall detector marks tasks as stalled when they go quiet for
    // too long, but a stalled task is not a failed task — the agent may have crashed, been killed, or
    // lost its tokens. The owner can re-start a stalled task to give the agent another chance.
    if (!mayMoveFrom('start', task.status)) {
        return { ok: false, status: 409, code: 'INVALID_STATE', message: `Only queued, paused, or stalled tasks can be started (current: ${task.status})` };
    }

    // A STOPPED AGENT STARTS NOTHING, whoever asks, the owner in person included. The task is not
    // refused for good: it stays where it is, and starting the agent releases it (services/agent/stop.ts).
    const runner = await storage.getAgent(task.agentGaii);
    if (runner && isStopped(runner)) {
        return { ok: false, status: 409, code: 'AGENT_STOPPED',
            message: `${runner.displayName ?? runner.name} is stopped, so this task waits. Start the agent, and the task starts with it.` };
    }

    // AN APP'S START. An app the owner granted task:write may start a task that waits for the owner
    // in person, unless the owner made this agent's tasks wait also when an app starts them
    // (appStartWaits); then the app is decided as any other caller. Either way the question asked is
    // the delegate's, with the app clause off: a refusal there is what the app clause lifts, and the
    // owner is told of each such start (app-start-notice.ts).
    const appCaller = caller.app && !caller.ownerInPerson;
    const delegate = !caller.ownerInPerson && (!caller.app || appStartWaits(runner));
    const held = delegate || appCaller ? delegateRefusal({ ...caller, app: false }, task, runner) : null;
    const sibling = delegate && !caller.app ? by : undefined;
    const restart = !!sibling && held?.why?.kind === 'restart';
    const heldStart = !!sibling && held?.why?.kind === 'held';
    if (delegate && held) {
        if (!sibling || !held.why) return held.refusal;
        const refused = held.why.kind === 'held'
            ? await holdRefusal(deps, sibling, task, held.why.decision, held.refusal)
            : await restartRefusal(deps, sibling, caller, task, runner);
        if (refused) return refused;
    }
    const lifted = appCaller && !delegate ? held : null;

    const now = new Date().toISOString();
    // Only from the status read (services/agent-tasks/move.ts): a second Start at the same moment, or a
    // change in between, answers 409 and sends no second event, webhook or wake. A delegate's start was
    // decided on the plan as well, so it also asks that the task is the version read: a plan proposed
    // meanwhile keeps the task queued and may declare an effect this caller may not start.
    const moved = await moveTask(storage, task, { status: 'active', lastEventAt: now, updatedAt: now }, delegate ? { version: task.updatedAt } : {});
    if (!moved.ok) return moved;
    const updated = moved.task;

    await storage.appendTaskEvent({
        id: randomUUID(),
        taskId: task.id,
        type: 'started',
        message: heldStart ? `Task started by ${caller.principal.split('#')[0]}, another agent of the owner that holds the permissions it waited for`
            : restart ? `Task started again by ${caller.principal.split('#')[0]}, another agent of the owner`
            : delegate && !caller.app ? `Task started by ${caller.principal.split('#')[0]} on the owner's word`
            : lifted ? 'Task started by an app the owner let start tasks, although it waited for the owner' : 'Task started',
        timestamp: now,
    });
    await recordTaskStarted(storage, task.agentGaii);
    if (sibling && (restart || heldStart)) await recordAgentAct(deps, sibling, { act: restart ? 'task_restarted' : 'task_started', name: task.agentGaii.split('#')[0], what: task.title, subject: task.id });
    if (lifted?.why) await noteAppStart(storage, { caller, task, agent: runner, why: lifted.why });

    deps.webhook?.dispatchWebhookEvent(task.agentGaii, 'task.approved', {
        task_id: task.id,
        title: task.title,
        status: 'active',
        todo_count: task.todos?.length ?? 0,
        pending_todo_count: (task.todos ?? []).filter((t: AgentTaskTodo) => t.status === 'pending').length,
        approved_at: now,
    });
    try { emitResourceUpdated(task.agentGaii, `aimeat://agents/${task.agentGaii.split('#')[0]}/tasks`); }
    catch (err) { logger.warn('task start: MCP not connected', { error: String(err) }); }
    // Connector forward tunnel: the now-active task goes down a live socket at once. If the agent is
    // offline the task stays 'active' in the store and is replayed by backlog-on-connect.
    emitDelivery({ target: task.agentGaii, kind: 'task_assigned', id: taskWakeId(task.id, 'active', now), payload: updated });
    emitChange('agent-tasks', caller.principal);
    return { ok: true, task: updated, appStartNoted: !!lifted?.why };
}

/**
 * Why an agent of the owner may not start a paused or stalled task again, or null: the rule of every
 * other move it makes on a sibling's task (manage-rule.ts), and then the wait a queued task has,
 * with holdRefusal() for a task the floor or a declared effect holds.
 */
async function restartRefusal(
    deps: TaskStartDeps, by: CallerContext, caller: StartCaller, task: AgentTaskRecord,
    runner: Awaited<ReturnType<Storage['getAgent']>>,
): Promise<TaskStartRefusal | null> {
    const refused = await taskManageRefusal(deps, by, task, `Starting a ${task.status} task again`);
    if (refused) return refused.code === 'SCOPE_DENIED' ? refused : { ...refused, code: 'OWNER_MUST_START' };
    const waits = delegateRefusal(caller, { ...task, status: 'queued' }, runner);
    if (waits?.why?.kind === 'held') return holdRefusal(deps, by, task, waits.why.decision, waits.refusal);
    return waits?.refusal ?? null;
}

/**
 * Why an agent of the owner may not start a task the floor or a declared effect holds, or null when
 * it may: it holds task:write, agent:write and agent:permissions-add, every floor permission that
 * holds the task, and for each declared effect a permission of that kind. The same words let it
 * accept those permissions for the agent for good, so one start asks no more. `refusal` is the
 * answer to every other caller. The agent the task is for never gets here (delegateRefusal).
 */
async function holdRefusal(
    deps: TaskStartDeps, by: CallerContext, task: AgentTaskRecord,
    decision: Pick<TaskStartDecision, 'floorScopes' | 'effects'>, refusal: TaskStartRefusal,
): Promise<TaskStartRefusal | null> {
    const undeclared = decision.effects.some(e => !TASK_START_FLOOR.some(f => f.kind === e && by.has(f.scope)));
    if (undeclared) return refusal;
    const refused = await siblingActRefusal(deps, by, task.agentGaii,
        [...MANAGE_TASK_SCOPES, 'agent:permissions-add', ...decision.floorScopes],
        { what: 'Starting a task that waits for the owner', own: 'An agent cannot start its own task.' });
    return refused ? refusal : null;
}

/** The permissions holdRefusal() asks, as the refusal names them. */
function heldWords(decision: Pick<TaskStartDecision, 'floorScopes' | 'effects'>): string {
    const effects = decision.effects.map(e => TASK_START_FLOOR.filter(f => f.kind === e).map(f => f.scope))
        .filter(any => !any.some(w => decision.floorScopes.includes(w)))
        .map(any => `one of ${any.join(', ')}`);
    return [...MANAGE_TASK_SCOPES, 'agent:permissions-add', ...decision.floorScopes, ...effects].join(' and ');
}

/**
 * Why a delegate (another of the owner's agents holding task:write) may not start this task, or
 * null when it may: never its own task, never a task that is not queued, and never one the floor or
 * a declared effect holds. `why` says what the owner in person is waited for: for the app notice,
 * and for the two rules that admit an agent with more permissions (restartRefusal, holdRefusal).
 */
function delegateRefusal(
    caller: StartCaller,
    task: AgentTaskRecord,
    runner: Awaited<ReturnType<Storage['getAgent']>>,
): { refusal: TaskStartRefusal; why: AppStartWhy | null } | null {
    if (caller.principal === task.agentGaii) {
        return { why: null, refusal: { ok: false, status: 403, code: 'OWNER_MUST_START',
            message: 'An agent cannot start its own task. It waits for the owner, or for another of their agents to start it on their word.' } };
    }
    if (task.status !== 'queued') {
        return { why: { kind: 'restart', status: task.status },
            refusal: { ok: false, status: 403, code: 'OWNER_MUST_START', message: `Only the owner can restart a ${task.status} task.` } };
    }
    const decision = decideTaskStart(runner, { policy: task.startPolicy, todos: task.todos });
    if (mayStartWaitingTask(caller, task.agentGaii, decision)) return null;
    return { why: { kind: 'held', decision }, refusal: { ok: false, status: 403, code: 'OWNER_MUST_START',
        message: `${waitReason(task.agentGaii.split('#')[0], decision)} The owner starts it, from the notification they got or from Tasks. Another of their agents can start it when it holds ${heldWords(decision)}.` } };
}
