/**
 * @file src/services/task/task-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The task WRITES themselves, in one place, for every door: creating a task, appending
 *   an event, accepting a proposed plan, and ticking a todo.
 *
 *   WHY. The August 2026 audit's third step moved the task GATES here (agent-task-rules.ts,
 *   task-resume.ts) and the completion fan-out with them (agent-task-fanout.ts). What stayed written
 *   out twice was the write in the middle: the validation, the record build, the event append and
 *   the pushes. `POST /v1/agents/:name/tasks` and `aimeat_task_create` each built their own
 *   AgentTaskRecord; `POST /tasks/:id/event` and `aimeat_task_event` each merged their own telemetry.
 *   Four differences had already grown in that gap, and none of them was a decision anyone made:
 *
 *     - TELEMETRY. The HTTP door ACCUMULATES what an agent reports (`prev + reported`, which is what
 *       a per-event delta means); the tool REPLACED the totals with the last event's numbers. An
 *       agent working over MCP and reporting 1 AI call per event finished a forty-call task showing
 *       one call, and the cost view read from that.
 *     - VALIDATION. The HTTP door caps a title at 256 characters and a description at 10 000; the
 *       tool declared both as a bare string, so the same node accepted over MCP what it refused over
 *       HTTP, and the oversized row then had to be rendered by a UI built for the capped one.
 *     - THE RACE BACKSTOP. Both doors pre-check the one-live-commission fingerprint, but only the
 *       HTTP one caught the unique-index violation two simultaneous identical commissions produce
 *       and answered with the winner. Over MCP that pair surfaced as a 500 on a click the owner was
 *       entitled to.
 *     - THE WAKE. Creating a queued or auto-activated task emits `task_assigned` on the connector
 *       tunnel, which is how a parked daemon starts within the second instead of on its next
 *       ~5-minute re-list. The tool emitted nothing, so delegating over MCP was the slow path.
 *
 *   The webhook dispatcher is a constructor argument of the HTTP router and the MCP server has no
 *   instance of it, so `deps.webhook` is optional and a task delegated over MCP still fires no
 *   agent webhook. That is the one difference this file does not close; it is now visible in one
 *   signature instead of hidden in two handler bodies.
 *
 *   One capability, one implementation, whatever the interface — CLAUDE.md, Backend.
 * @structure
 *   - createTask() — validate, dedupe, build, insert, auto-activate, push
 *   - recordTaskEvent() — the stalled-resume, the state gate, the event and the telemetry roll-up
 *   - applyProposedPlan() — accept a TODO plan: preserve history, renumber, auto-activate
 *   - agentPlanEdit() / recordAgentPlanEdit() — an agent's PATCH of a plan, under the plan's rules
 *   - setTodoStatus() — tick one todo, with the matching event
 * @usage
 *   const r = await createTask({ storage, config, webhook }, { agent, agentGaii, agentName, creator, body, actor });
 *   if (!r.ok) return res.status(r.status).json(error(config.nodeId, r.code, r.message));
 * @version-history
 *   2026-12-30 — An `idempotency_key` counts for the caller that sent it (commission-dedupe.ts).
 *   2026-12-30 — taskWakeId comes from services/agent-record/task-wake.ts.
 *   2026-12-26 — A proposed plan has at most 200 steps, as a task's plan has on create and update.
 *   2026-12-23 — recordTaskEvent asks whether the named record is held from the agent, and then gives
 *     its key without its title (security review portion 41).
 *   2026-12-21 — createTask refuses a connector's anchor 409 AGENT_IS_ANCHOR before anything is
 *     written (services/agent-record/anchor.ts).
 *   2026-12-16 — recordTaskEvent, applyProposedPlan and setTodoStatus write the task only from the
 *     status they read (services/agent-tasks/move.ts); an event and a todo tick also at the version read, so
 *     two at once both hold. A lost race answers 409 INVALID_STATE and writes no event (security
 *     review portion 19, F-2549d462f9, C3). agentPlanEdit and recordAgentPlanEdit: an agent's PATCH of a
 *     plan keeps the steps already done, holds a task the node started on its own for the owner when
 *     the plan declares an effect, and writes the plan's event (C4). recordTaskEvent drops an agent's
 *     own `details.item` on every event; only the node sets it (F-4a0dc47169).
 *   2026-11-27 — recordTaskEvent() adds `details.item` to a memory_write or app_publish event whose
 *     details name the record (`key`) or the app (`app`): the key or filename and its title, read by
 *     the node from the task's agent and owner (task-event-item.ts). Additive; the agent's fields stay.
 *   2026-11-21 — createTask() names the body's fields the create schema does not take (ignoredFields),
 *     which the parse had stripped without a word.
 *   2026-11-13 — commissionFingerprint and isUniqueViolation come from services/agent-tasks/commission-dedupe.ts,
 *     not from a route file (structure programme 2026-11, unit 4).
 *   2026-11-12 — applyProposedPlan tells the owner once that a task waits: a plan proposed again on a
 *     task that already waited with a plan sends no second notice (task-start-notice.ts).
 *   2026-11-04 — The running workflow engine is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveWorkflowEngine (codebase analysis 2026-11-03, item D-i).
 *   2026-10-28 — createTask and applyProposedPlan decide on the agent record as it is: the node no
 *     longer narrows an agent holding `*` by itself (Jouni, 2026-10-28).
 *   2026-10-18 — createTask and applyProposedPlan read the agent through startFactsOf
 *     (services/scope-auto-narrow.ts): a `*` agent whose record is ready is narrowed first, and the
 *     task is decided on the narrowed agent instead of waiting for the owner.
 *   2026-10-11 — A task that waits because its agent is stopped sends no "waiting for your OK" notice:
 *     the owner stopped the agent, and there is nothing to approve (agent-stop-rules.ts).
 *   2026-10-02 — The start decision (services/agent-task-rules.ts): createTask stamps `startPolicy`,
 *     takes `start` from a caller allowed to ask for it, and answers with the decision; a plan's
 *     declared `effects` can hold a task back for the owner, who is notified when a plan waits
 *     (task-start-notice.ts). Every runnable push gets its own delivery id (taskWakeId).
 *   2026-08-15 — The record carries `createdBy`. Both doors already knew the actor and neither
 *     stored it.
 *   v1.0.0 — 2026-08-11 — Extracted from routes/agent-tasks/{create-read,completion,lifecycle}.ts and
 *     mcp/agent-tasks.ts (August 2026 audit, step 8: the write). Two ordering changes came with the
 *     move and neither is observable from outside: `emitChange` and the offer-ordered workflow
 *     trigger now run just before the door renders its answer rather than just after, and the record
 *     is committed either way.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type {
    Storage, AgentRecord, AgentTaskRecord, AgentTaskTodo, AgentTaskEventRecord, AgentTaskScope,
} from '../../storage/interface.js';
import type { createWebhookDispatcher } from '../webhook-dispatcher.js';
import { AgentTaskCreateSchema, AgentTaskEventSchema, AgentTaskTodoUpdateSchema, TASK_LIST_MAX } from '../../models/agent-task-schemas.js';
import {
    resolveAutoActivation, canProposeTodos, todoProposeRefusal, statusAfterProposal,
    decideTaskStart, autoStartEvent, startedOnItsOwn, TASK_EFFECTS, type TaskStartDecision, type TaskEffect,
    TASK_MOVES_FROM, mayMoveFrom,
} from '../agent/task-rules.js';
import { taskWakeId } from '../agent-record/task-wake.js';
import { notifyTaskWaiting, alreadyWaitingWithPlan } from './start-notice.js';
import { commissionFingerprint, isUniqueViolation } from '../agent-tasks/commission-dedupe.js';
import { resumeIfStalled } from './resume.js';
import { moveTask, moveTaskOnVersion } from '../agent-tasks/move.js';
import { taskEventItem } from './internal/task-event-item.js';
import { resolveTaskFileInputs } from './files.js';
import type { FileRefAccessor } from '../file-refs/file-refs.js';
import { recordTaskStarted } from '../activity/activity-recorder.js';
import { emitChange, emitDelivery } from '../event-bus.js';
import { nodeContext } from '../node/context.js';
import { logger } from '../../utils/logger.js';
import { authorizeRead } from '../access-guard.js';
import { heldRecords } from '../content/risk-titles.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { isAnchor, anchorRefusal } from '../agent-record/anchor.js';

type WebhookDispatcher = ReturnType<typeof createWebhookDispatcher>;

export interface TaskWriteDeps {
    storage: Storage;
    config: AimeatConfig;
    /**
     * The agent webhook fan-out, when the door holds one. The HTTP router is constructed with a
     * dispatcher; the MCP server is not, so webhooks stay unsent for a task written over MCP.
     */
    webhook?: WebhookDispatcher;
}

/** A refusal every door can render in its own shape: HTTP status + code, or a line of text. */
export interface TaskWriteRefusal {
    ok: false;
    status: number;
    code: string;
    message: string;
}

/** Zod issues as the single line both doors have always shown. */
function invalidInput(issues: { path: (string | number | symbol)[]; message: string }[]): TaskWriteRefusal {
    return {
        ok: false, status: 400, code: 'INVALID_INPUT',
        message: issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '),
    };
}

// ── Create ──────────────────────────────────────────────────────────────────────────────────────

export interface CreateTaskArgs {
    /** The target agent, already fetched and authorized by the door. */
    agent: Pick<AgentRecord, 'owner' | 'mode'> & Partial<Pick<AgentRecord, 'taskStart' | 'defaultScopes'>>;
    agentGaii: string;
    /** The name segment, for the webhook payload and the door's own resource notification. */
    agentName: string;
    /** Who is creating the task, for the attachment read check. */
    creator: FileRefAccessor;
    /** The raw create body. Validated here with AgentTaskCreateSchema, so both doors cap the same fields. */
    body: unknown;
    /** The principal whose live view this write belongs to, for SSE owner scoping. */
    actor?: string;
    /**
     * May this caller ask for `start: 'automatic'`? The route or tool decides, because only it
     * knows the session: the owner in person, a same-owner app holding task:write, or a same-owner
     * agent holding agent:write that is not the task's own agent. Absent = no; `confirm` is always
     * allowed, because asking for more care loosens nothing.
     */
    mayAskAutomatic?: boolean;
}

export type CreateTaskResult =
    | TaskWriteRefusal
    | { ok: true; deduplicated: true; task: AgentTaskRecord; ignoredFields?: string[] }
    | { ok: true; deduplicated: false; task: AgentTaskRecord; autoActivated: boolean; decision: TaskStartDecision; ignoredFields?: string[] };

// process-local: the field names of AgentTaskCreateSchema, from the code; every process builds the same set.
const CREATE_FIELDS: ReadonlySet<string> = new Set(Object.keys(AgentTaskCreateSchema.shape));

/**
 * The top-level fields of a create body that AgentTaskCreateSchema does not take. The parse strips
 * them, so `tags` on a task was dropped and the create answered 201 as if it had been kept
 * (registry entry app/createtask-has-no-tags-field). The answer names them as `ignored_fields`.
 */
export function ignoredCreateFields(body: unknown): string[] {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
    return Object.keys(body).filter(k => !CREATE_FIELDS.has(k)).sort();
}

/**
 * Create a task for `agent`.
 *
 * The caller has already decided that it MAY create this task; everything from the body validation
 * onwards happens here. `ownerGaii` is always the target agent's owner GHII, never the calling
 * agent's GAII, so the task shows up in the owner's dashboard the same way whoever queued it.
 */
export async function createTask(deps: TaskWriteDeps, args: CreateTaskArgs): Promise<CreateTaskResult> {
    const { storage, config } = deps;

    const parsed = AgentTaskCreateSchema.safeParse(args.body);
    if (!parsed.success) return invalidInput(parsed.error.issues);
    const body = parsed.data;
    // What the schema does not take is stripped by the parse without a word; the answer names it.
    const ignored = ignoredCreateFields(args.body);
    const ignoredOf = ignored.length ? { ignoredFields: ignored } : {};

    // Refuse before anything is written: a task asking to start on its own from a caller who could
    // not have set that for the agent would be a way round the owner's setting.
    if (body.start === 'automatic' && !args.mayAskAutomatic) {
        return {
            ok: false, status: 403, code: 'FORBIDDEN',
            message: "Only the owner, an app they gave task:write, or another of their agents holding agent:write can ask a task to start on its own, and never an agent for its own task. Leave out `start`, or ask for 'confirm'.",
        };
    }

    // A connector's anchor does no work (services/agent-record/anchor.ts): refused before anything is written.
    const anchorTarget = await storage.getAgent(args.agentGaii);
    if (isAnchor(anchorTarget)) return { ok: false, ...anchorRefusal({ name: args.agentName }) };

    // Attachments are validated against the CREATOR's own read access — a task must not be a way to
    // slip a reference to data the creator cannot see into somebody's work queue.
    const fileResult = await resolveTaskFileInputs(storage, config, body.resources?.files, args.creator);
    if ('error' in fileResult) return { ok: false, ...fileResult.error };

    // ── One live commission per (agent, fingerprint) ──
    // The browser SDK collapses repeat clicks inside a page, but a reload or a second tab starts with
    // an empty in-flight map, and every duplicate here is a real agent run the owner pays for. A
    // matching OPEN task wins; a finished, failed or stalled one does not, so the same work is
    // orderable again tomorrow.
    const dedupeKey = body.allow_duplicate
        ? undefined
        : commissionFingerprint(args.agentGaii, args.creator.gaii, body.idempotency_key, body.title, body.description);
    if (dedupeKey) {
        const live = await storage.findLiveTaskByDedupeKey(args.agentGaii, dedupeKey);
        if (live) return { ok: true, deduplicated: true, task: live, ...ignoredOf };
    }

    const now = new Date().toISOString();
    const id = randomUUID();

    const todos: AgentTaskTodo[] = body.todos.map(t => ({
        id: t.id,
        order: t.order,
        title: t.title,
        description: t.description,
        environment: t.environment,
        environmentReason: t.environment_reason,
        verification: t.verification,
        estimateMinutes: t.estimate_minutes,
        status: t.status,
        ...(t.effects?.length ? { effects: t.effects } : {}),
    }));

    // Starts on its own, or waits for the owner (services/agent/task-rules.ts): the permission floor,
    // then any effect a todo given with the task declares, then this task's own word, then the
    // agent's. A task that starts carries the same 'started' event an owner-approved one would.
    // Which route or tool delegated the task is not part of that decision.
    const decision = decideTaskStart(args.agent, { policy: body.start, todos });
    const { autoActivated, effectiveStatus } = resolveAutoActivation(decision, body.status);

    const record: AgentTaskRecord = {
        id,
        agentGaii: args.agentGaii,
        ownerGaii: `${args.agent.owner}@${config.nodeId}`,
        // Who ordered it. Known here on every door and stored nowhere until now, which is what made
        // a commission invisible to the party that placed it. `actor` is the principal whose live
        // view this write belongs to — the owner on the HTTP door, the calling agent over MCP.
        createdBy: args.actor,
        title: body.title.trim(),
        description: body.description.trim(),
        scope: body.scope,
        rules: body.rules,
        verification: {
            userExpects: body.verification.user_expects,
            technicalChecks: body.verification.technical_checks,
        },
        resources: body.resources ? {
            knowledgePackages: body.resources.knowledge_packages,
            memoryKeys: body.resources.memory_keys,
            memoryPrefixes: body.resources.memory_prefixes,
            ...(fileResult.files.length ? { files: fileResult.files } : {}),
        } : undefined,
        todos,
        status: effectiveStatus,
        // The creator's own word only. Without one the agent's setting decides, read when the plan
        // arrives, so a task given before the owner changed the setting follows the new answer.
        ...(body.start ? { startPolicy: body.start } : {}),
        ...(dedupeKey ? { dedupeKey } : {}),
        parentTaskId: body.parent_task_id,
        createdAt: now,
        updatedAt: now,
        lastEventAt: autoActivated ? now : undefined,
    };

    // The pre-check above closes the ordinary window; the unique index closes the racing one. When
    // two identical commissions arrive together, one inserts and the other lands here — read back the
    // winner and answer with it rather than failing a click the owner is entitled to.
    let created: AgentTaskRecord;
    try {
        created = await storage.createAgentTask(record);
    } catch (err) {
        if (dedupeKey && isUniqueViolation(err)) {
            const live = await storage.findLiveTaskByDedupeKey(args.agentGaii, dedupeKey);
            if (live) return { ok: true, deduplicated: true, task: live, ...ignoredOf };
        }
        throw err;
    }

    // The matching 'started' event, so an auto-activated task reads like an owner-approved one in
    // every event report.
    if (autoActivated) {
        await storage.appendTaskEvent({
            id: randomUUID(),
            taskId: record.id,
            type: 'started',
            ...autoStartEvent(decision),
            timestamp: now,
        });
    }

    // Push. Both 'queued' and auto-activated 'active' creations notify the agent so the daemon does
    // not wait for its next interval. Auto-activated tasks share the webhook name owner-approved ones
    // use, because subscribers react to "this task is now runnable" whichever gate flipped it.
    if (record.status === 'queued' || autoActivated) {
        deps.webhook?.dispatchWebhookEvent(args.agentGaii, autoActivated ? 'task.approved' : 'task.queued', {
            task_id: record.id,
            title: record.title,
            description: record.description ?? '',
            has_todos: (record.todos?.length ?? 0) > 0,
            todo_count: record.todos?.length ?? 0,
            scope_summary: (record.scope ?? []).slice(0, 5).map((s: AgentTaskScope) => `${s.type || s.name}:${s.value}`),
            created_at: record.createdAt,
            auto_activated: autoActivated,
        });
        // Connector forward tunnel: if the agent holds an open tunnel the full task goes down the
        // socket now; if it is offline the task stays in the store and is replayed on connect.
        emitDelivery({ target: args.agentGaii, kind: 'task_assigned', id: taskWakeId(record.id, record.status, now), payload: created });
    }

    emitChange('agent-tasks', args.actor);

    // Event-triggered workflows: a USER ordering an offer (the Ask flow tags the task with an
    // `offer_id` scope) may start a workflow. The engine's OWN dispatched tasks go through
    // storage.createAgentTask directly and use a different scope, so they do not fire this.
    const orderedOfferId = record.scope?.find((s: AgentTaskScope) => s.name === 'offer_id')?.value;
    if (orderedOfferId) {
        nodeContext().workflow?.onOfferOrdered(record.ownerGaii, orderedOfferId)
            .catch(e => logger.error('workflow event trigger (offer.ordered) failed', { offerId: orderedOfferId, error: String(e) }));
    }

    return { ok: true, deduplicated: false, task: created, autoActivated, decision, ...ignoredOf };
}

// ── Event ───────────────────────────────────────────────────────────────────────────────────────

export type RecordTaskEventResult =
    | TaskWriteRefusal
    | { ok: true; event: AgentTaskEventRecord; task: AgentTaskRecord | null };

/**
 * Append an event to a task and roll its telemetry forward.
 *
 * A stalled task resumes first: a new event is the agent showing up, which is why there is no
 * separate restart call for an agent that briefly crashed. Then the state gate, then the write.
 *
 * TELEMETRY IS ACCUMULATED. An event reports what THIS step cost, so the task total is the running
 * sum. The tool surface used to overwrite the totals with the last event's numbers, which turned a
 * forty-call task into a one-call task in the cost view.
 */
export async function recordTaskEvent(
    deps: TaskWriteDeps,
    task: AgentTaskRecord,
    body: unknown,
    actor?: string,
): Promise<RecordTaskEventResult> {
    const { storage, config } = deps;

    await resumeIfStalled(storage, task, 'agent posted a new event');
    if (!mayMoveFrom('work', task.status)) {
        return {
            ok: false, status: 409, code: 'INVALID_STATE',
            message: `Events can only be appended to active tasks (current: ${task.status})`,
        };
    }

    const parsed = AgentTaskEventSchema.safeParse(body);
    if (!parsed.success) return invalidInput(parsed.error.issues);
    const input = parsed.data;

    const now = new Date().toISOString();
    // A memory_write or app_publish whose details name the record (`key`) or the app (`app`) gets
    // `details.item` from the node: the key or filename and its title, read from the task's own
    // principals (services/task/internal/task-event-item.ts). Additive: every field the agent sent stays,
    // and only `item` is the node's own.
    const item = await taskEventItem(storage, task, input.type, input.details, async (rec) =>
        (await authorizeRead(storage, config, { ...rec, accessorGaii: task.agentGaii, resourceKey: rec.key, action: 'read' })).allowed,
    async (rec) => (await heldRecords({ storage, config }, { principal: task.agentGaii, ownerGhii: ownerGhiiOf(task.agentGaii), inPerson: false }, [rec])).size > 0);
    // `item` is the node's field only: an agent's own `item` is dropped whether or not the node names
    // one, or the owner's activity log would show the agent's title as the node's reading (F-4a0dc47169).
    const agentDetails: Record<string, unknown> = { ...(input.details ?? {}) };
    delete agentDetails.item;
    const details = item ? { ...agentDetails, item }
        : input.details && Object.keys(agentDetails).length > 0 ? agentDetails : undefined;

    // The task first, on the version read (services/agent-tasks/move.ts): an event on a task another writer
    // ended meanwhile answers 409 and is not appended, and two events at once both add their telemetry.
    const moved = await moveTaskOnVersion(storage, task, TASK_MOVES_FROM.work, (current) => {
        const updates: Partial<AgentTaskRecord> = { lastEventAt: now, updatedAt: now };
        if (input.details?.telemetry) {
            const tel = input.details.telemetry as Record<string, unknown>;
            const prev = current.telemetry;
            updates.telemetry = {
                aiCalls: (prev?.aiCalls ?? 0) + (typeof tel.ai_calls === 'number' ? tel.ai_calls : 0),
                tokensIn: (prev?.tokensIn ?? 0) + (typeof tel.tokens_in === 'number' ? tel.tokens_in : 0),
                tokensOut: (prev?.tokensOut ?? 0) + (typeof tel.tokens_out === 'number' ? tel.tokens_out : 0),
                durationSeconds: (prev?.durationSeconds ?? 0) + (typeof tel.duration_seconds === 'number' ? tel.duration_seconds : 0),
            };
        }
        return updates;
    });
    if (!moved.ok) return moved;

    const event = await storage.appendTaskEvent({
        id: randomUUID(),
        taskId: task.id,
        type: input.type,
        message: input.message,
        details,
        timestamp: now,
    });

    emitChange('agent-tasks', actor);
    return { ok: true, event, task: moved.task };
}

// ── Proposed plan ───────────────────────────────────────────────────────────────────────────────

/** One proposed todo as a door hands it in, before it becomes an AgentTaskTodo. */
export interface ProposedTodoInput {
    id?: string;
    order?: number;
    title: string;
    description?: string;
    environment?: 'aimeat' | 'agent';
    environment_reason?: string;
    verification?: string;
    estimate_minutes?: number;
    /** What the step will do that the owner must see first. Anything outside TASK_EFFECTS is dropped. */
    effects?: string[];
}

export type ProposePlanResult =
    | TaskWriteRefusal
    | {
        ok: true;
        task: AgentTaskRecord | null;
        /** The todos this proposal added, numbered after the preserved history. */
        todos: AgentTaskTodo[];
        outdatedCount: number;
        autoActivated: boolean;
        /** The plan arrived and the task now waits for the owner's OK (they have been told). */
        waits: boolean;
        /** An automatically started task the plan sent back to wait (floor or declared effect). */
        heldBack: boolean;
        decision: TaskStartDecision | null;
    };

/**
 * Accept a proposed TODO plan.
 *
 * Todos already marked 'outdated' are kept as history, and on a revision cycle the still-pending
 * ones join them, so the owner's next view shows the previous plan as history rather than as the
 * live plan. New todos are numbered after the preserved ones, which keeps `order` stable across the
 * whole history.
 */
export async function applyProposedPlan(
    deps: TaskWriteDeps,
    task: AgentTaskRecord,
    incoming: ProposedTodoInput[] | undefined,
    actor?: string,
): Promise<ProposePlanResult> {
    const { storage } = deps;

    // An ACTIVE task that already has a live plan is not re-plannable: the preserve step below keeps
    // only todos already marked 'outdated', so a mid-run re-proposal would drop every in-progress and
    // completed todo, their completedAt stamps included.
    if (!canProposeTodos(task)) {
        return { ok: false, status: 409, code: 'INVALID_STATE', message: todoProposeRefusal(task.status) };
    }
    const todosIn = Array.isArray(incoming) ? incoming : [];
    if (todosIn.length === 0) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'todos must be a non-empty array' };
    }
    if (todosIn.length > TASK_LIST_MAX) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `todos takes at most ${TASK_LIST_MAX} steps (you sent ${todosIn.length}). Join small steps into one, or split the work into more tasks.` };
    }

    const now = new Date().toISOString();

    const preserved: AgentTaskTodo[] = (task.todos ?? []).flatMap(t => {
        if (t.status === 'outdated') return [t];
        if (task.status === 'revision_requested') return [{ ...t, status: 'outdated' as const }];
        return [];
    });

    const baseOrder = preserved.length;
    const newTodos: AgentTaskTodo[] = todosIn.map((t, index) => ({
        id: t.id ?? `todo-${baseOrder + index + 1}`,
        order: t.order ?? baseOrder + index + 1,
        title: t.title,
        description: t.description ?? '',
        environment: t.environment ?? 'agent',
        environmentReason: t.environment_reason,
        verification: t.verification ?? '',
        estimateMinutes: t.estimate_minutes,
        status: 'pending',
        ...(effectsOf(t.effects).length ? { effects: effectsOf(t.effects) } : {}),
    }));

    // A revision_requested task returns to queued: the agent answered, so it waits for the owner
    // again. A queued task starts when the start decision says so, for the same reason as on
    // creation. A plan-less task that started on its own goes back to waiting when the plan says it
    // will spend, send or delete as the owner, or the agent can. statusAfterProposal says which.
    // Only a task the node started on its own can be sent back; its 'started' event says so.
    const autoStarted = task.status === 'active'
        && startedOnItsOwn((await storage.listTaskEvents(task.id, { perPage: 100 })).events);
    const { nextStatus, autoActivated, heldBack, waits, decision } = await statusAfterProposal(g => storage.getAgent(g), task, newTodos, autoStarted);

    // Only from the status read (services/agent-tasks/move.ts): a plan for a task the owner paused or ended
    // meanwhile answers 409 and starts nothing.
    const moved = await moveTask(storage, task, {
        todos: [...preserved, ...newTodos],
        status: nextStatus,
        lastEventAt: now,
        updatedAt: now,
    });
    if (!moved.ok) return moved;
    const updated: AgentTaskRecord | null = moved.task;

    await storage.appendTaskEvent({
        id: randomUUID(),
        taskId: task.id,
        type: 'progress',
        message: task.status === 'revision_requested' ? 'Revised TODO plan proposed' : 'TODO plan proposed',
        details: { todo_count: newTodos.length, outdated_count: preserved.length },
        timestamp: now,
    });

    if (autoActivated) {
        // Mirror the owner-approved start: matching 'started' event so the history reads the same,
        // the activity metric, the 'task.approved' webhook, and the tunnel push that wakes a parked
        // daemon immediately.
        await storage.appendTaskEvent({
            id: randomUUID(),
            taskId: task.id,
            type: 'started',
            ...autoStartEvent(decision ?? { source: 'mode' }, ' when the plan arrived'),
            timestamp: now,
        });
        await recordTaskStarted(storage, task.agentGaii);
        deps.webhook?.dispatchWebhookEvent(task.agentGaii, 'task.approved', {
            task_id: task.id,
            title: task.title,
            status: 'active',
            todo_count: (updated?.todos ?? []).length,
            pending_todo_count: (updated?.todos ?? []).filter((t: AgentTaskTodo) => t.status === 'pending').length,
            approved_at: now,
            auto_activated: true,
        });
        emitDelivery({ target: task.agentGaii, kind: 'task_assigned', id: taskWakeId(task.id, 'active', now), payload: updated });
    }

    if (heldBack) {
        // The node started this task on its own and the plan is the first moment it can see the task
        // will spend, send or delete as the owner. Nobody has said yes to that, so it waits.
        await storage.appendTaskEvent({
            id: randomUUID(),
            taskId: task.id,
            type: 'message',
            message: HELD_BACK_MESSAGE,
            details: { effects: decision?.effects ?? [], floor_scopes: decision?.floorScopes ?? [] },
            timestamp: now,
        });
    }
    // The plan is in and the task waits: the one moment the owner is owed a word, whether or not
    // they ever opened the Tasks view.
    // An owner who wrote the plan themselves is not told about it. Neither is the owner of a stopped
    // agent: the notice offers a Start button for the task, and a stopped agent's task does not
    // start until the agent does, so the button would answer AGENT_STOPPED.
    // And the owner is told ONCE that a task waits. A runtime plans every queued task it lists, so a
    // task that waits for the owner gets its plan proposed again each time the agent's worker
    // starts; the task waited before that proposal and waits after it (alreadyWaitingWithPlan).
    if (waits && updated && actor !== task.ownerGaii && decision?.waitsBecause !== 'stopped' && !alreadyWaitingWithPlan(task)) {
        void notifyTaskWaiting(storage, updated, decision);
    }

    deps.webhook?.dispatchWebhookEvent(task.agentGaii, 'task.updated', {
        task_id: task.id,
        title: task.title,
        status: updated?.status ?? task.status,
        changed_fields: ['todos', 'status'],
        todo_count: (updated?.todos ?? []).length,
        pending_todo_count: (updated?.todos ?? []).filter((t: AgentTaskTodo) => t.status === 'pending').length,
        updated_at: now,
    });

    emitChange('agent-tasks', actor);
    return { ok: true, task: updated ?? null, todos: newTodos, outdatedCount: preserved.length, autoActivated, waits, heldBack, decision };
}

/** The declared effects a door handed in, kept only where they name one of TASK_EFFECTS. */
function effectsOf(raw: unknown): TaskEffect[] {
    if (!Array.isArray(raw)) return [];
    return [...new Set(raw.filter((e): e is TaskEffect => (TASK_EFFECTS as readonly unknown[]).includes(e)))];
}

/** The event of a task the node started on its own that a plan sent back to wait. */
const HELD_BACK_MESSAGE = "Task waits for the owner's OK: the plan says it will spend, send or delete as the owner";

// ── An agent's PATCH of a plan ──────────────────────────────────────────────────────────────────

/** The todos that are history: a step finished, failed or skipped, or a plan that was replaced. */
const HISTORY_TODO_STATUSES: ReadonlySet<string> = new Set(['done', 'failed', 'skipped', 'outdated']);

/** What an agent's PATCH of `todos` makes of the plan and the status (agentPlanEdit). */
export interface AgentPlanEdit {
    todos: AgentTaskTodo[];
    /** The stored history todos kept as they were. */
    kept: number;
    status: AgentTaskRecord['status'];
    /** A task the node started on its own that the plan's declared effects send back to wait. */
    heldBack: boolean;
    decision: TaskStartDecision | null;
}

/**
 * The plan an agent's PATCH of `todos` leaves (PATCH /v1/agents/:name/tasks/:id), under the rules a
 * proposed plan keeps (applyProposedPlan). The PATCH stays the way an agent updates a running plan
 * (the route's comment, and the live-plan guard of task-rules.ts point there), but it used to write
 * the sent list whole: the steps already done and their times were gone from the person's task view,
 * and a plan that declared it would spend, send or delete as the owner did not send a task the node
 * had started on its own back to wait (security review portion 19, C4). Now:
 *   - a stored step that is done, failed, skipped or outdated is kept as stored, whether or not the
 *     PATCH sends it; every other todo is the sent one;
 *   - on a running task the node started on its own, the declared effects hold it for the owner
 *     (statusAfterProposal), as a proposal does.
 */
export async function agentPlanEdit(
    storage: Storage,
    task: AgentTaskRecord,
    incoming: AgentTaskTodo[],
): Promise<AgentPlanEdit> {
    const history = new Map((task.todos ?? []).filter(t => HISTORY_TODO_STATUSES.has(t.status)).map(t => [t.id, t]));
    const sent = new Set(incoming.map(t => t.id));
    const todos = [
        ...[...history.values()].filter(t => !sent.has(t.id)),
        ...incoming.map(t => history.get(t.id) ?? t),
    ].sort((a, b) => a.order - b.order);
    if (task.status !== 'active') return { todos, kept: history.size, status: task.status, heldBack: false, decision: null };
    const autoStarted = startedOnItsOwn((await storage.listTaskEvents(task.id, { perPage: 100 })).events);
    const after = await statusAfterProposal(g => storage.getAgent(g), task, todos, autoStarted);
    return { todos, kept: history.size, status: after.nextStatus, heldBack: after.heldBack, decision: after.decision };
}

/**
 * The events of an agent's PATCH of a plan, written after the task: the plan's own line, and for a
 * task sent back to wait the line that says why and the owner's notice, as applyProposedPlan writes.
 */
export async function recordAgentPlanEdit(
    storage: Storage,
    task: AgentTaskRecord,
    updated: AgentTaskRecord,
    edit: AgentPlanEdit,
): Promise<void> {
    const now = new Date().toISOString();
    await storage.appendTaskEvent({
        id: randomUUID(), taskId: task.id, type: 'progress', message: 'TODO plan updated',
        details: { todo_count: edit.todos.length, kept_count: edit.kept }, timestamp: now,
    });
    if (!edit.heldBack) return;
    await storage.appendTaskEvent({
        id: randomUUID(), taskId: task.id, type: 'message', message: HELD_BACK_MESSAGE,
        details: { effects: edit.decision?.effects ?? [], floor_scopes: edit.decision?.floorScopes ?? [] }, timestamp: now,
    });
    if (!alreadyWaitingWithPlan(task)) void notifyTaskWaiting(storage, updated, edit.decision);
}

// ── One todo ────────────────────────────────────────────────────────────────────────────────────

export type SetTodoStatusResult =
    | TaskWriteRefusal
    | { ok: true; task: AgentTaskRecord | null; todo: AgentTaskTodo };

/**
 * Move one todo to a new status.
 *
 * Ticking a todo is the agent showing up, so a stalled task resumes on it exactly as it does on an
 * event, and the task's `lastEventAt` moves with it — without that the stall detector counts an
 * agent that is visibly working as gone quiet.
 *
 * The matching event is appended here too. The HTTP door wrote none, so a task worked through
 * PATCH /todos/:todoId showed a plan filling in with nothing in its history to say when or by what.
 * `completedAt` is stamped on every terminal status, not on 'done' alone, because a failed or
 * skipped todo with no timestamp is a hole in that same history.
 */
export async function setTodoStatus(
    deps: TaskWriteDeps,
    task: AgentTaskRecord,
    todoId: string,
    body: unknown,
    actor?: string,
): Promise<SetTodoStatusResult> {
    const { storage } = deps;

    await resumeIfStalled(storage, task, 'agent updated a todo');
    if (!mayMoveFrom('work', task.status)) {
        return {
            ok: false, status: 409, code: 'INVALID_STATE',
            message: `Todo updates are only allowed on active tasks (current: ${task.status})`,
        };
    }

    const parsed = AgentTaskTodoUpdateSchema.safeParse(body);
    if (!parsed.success) return invalidInput(parsed.error.issues);
    const input = parsed.data;

    const todos = task.todos ?? [];
    const index = todos.findIndex(t => t.id === todoId);
    if (index === -1) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Todo '${todoId}' not found in task` };
    }

    const now = new Date().toISOString();
    const terminal = ['done', 'failed', 'skipped'].includes(input.status);
    // The todo is set in the plan as stored, on its version (services/agent-tasks/move.ts): two ticks at
    // once both hold, and a tick on a task another writer ended meanwhile answers 409.
    let ticked: AgentTaskTodo = todos[index];
    const moved = await moveTaskOnVersion(storage, task, TASK_MOVES_FROM.work, (current) => ({
        todos: (current.todos ?? []).map(t => {
            if (t.id !== todoId) return t;
            ticked = { ...t, status: input.status, completedAt: input.completed_at ?? (terminal ? now : t.completedAt) };
            return ticked;
        }),
        lastEventAt: now,
        updatedAt: now,
    }));
    if (!moved.ok) return moved;
    const updated = moved.task;

    const eventType = input.status === 'done' ? 'todo_completed' as const
        : input.status === 'failed' ? 'todo_failed' as const
            : 'progress' as const;
    await storage.appendTaskEvent({
        id: randomUUID(),
        taskId: task.id,
        type: eventType,
        message: `TODO "${todos[index].title}" ${input.status}`,
        details: { todo_id: todoId, status: input.status },
        timestamp: now,
    });

    emitChange('agent-tasks', actor);
    return { ok: true, task: updated, todo: ticked };
}
