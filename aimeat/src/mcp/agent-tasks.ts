/**
 * @file agent-tasks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for agent task management (list, get, propose todos, event, todo, complete, fail)
 * @structure
 *   - registerAgentTaskTools() -- registers all agent task tools on an McpServer instance
 * @usage
 *   import { registerAgentTaskTools } from './agent-tasks.js';
 *   registerAgentTaskTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged);
 * @version-history
 *   2027-01-02 — A tool that changes a task tells an app without task:write which permission it lacks
 *     (services/agent/task-access.ts actOnTaskRefusal).
 *   2026-12-25 — aimeat_task_list and aimeat_task_get state who ordered each task (others-text-writers.ts).
 *   2026-12-25 — aimeat_task_start takes action (start, release, pause, request_changes) and message, and
 *     aimeat_agent_task_start_set takes task_start_floor (security review, items E1.4 and E1.5).
 *   2026-12-24 — aimeat_agent_start takes reach, and aimeat_agent_stop drill_minutes (security review, item
 *     50.5c; Jouni, 2026-12-24).
 *   2026-12-16 — aimeat_task_get reads through services/agent/task-access.ts taskToRead, as GET
 *     /v1/agents/:name/tasks/:id does: a stopped agent's own queued task answers AGENT_STOPPED;
 *     aimeat_task_list asks own-work-reads.ts ownReadHeld (security review portion 19, coherence C5).
 *   2026-12-15 — aimeat_task_list gives a stopped agent's own list no queued task and says agent_stopped,
 *     as GET /v1/agents/:name/tasks does (services/agent/own-work-reads.ts, portion 15 coherence C3).
 *   2026-12-13 — aimeat_task_get asks services/agent/task-access.ts mayReadTask, the rule the REST
 *     task reads ask, in place of its own copy of the orderer rule.
 *   2026-12-08 — aimeat_task_complete takes `cost_usd`, what the agent reports the work cost, as POST …/complete does (L4b).
 *   2026-12-08 — aimeat_task_complete takes `model` and `provider`, as POST …/complete does.
 *   2026-12-26 — aimeat_agent_workplace_set asks the team's approval gate (services/team/workplace-gate.ts).
 *   2026-11-26 — aimeat_agent_scope_narrow passes the config to narrowOwnAgent, which refuses a required
 *     operator service's agent (services/operator-services-record/required.ts).
 *   2026-11-19 — aimeat_agent_task_start_set takes task_start_app_waits (setAgentTaskStartSettings).
 *   2026-11-13 — aimeat_task_create, _propose_todos, _event, _todo, _complete, _fail and _decline read
 *     their agent or task through services/agent/task-access.ts (taskCreateTarget, taskToActOn), the
 *     read and the gate their REST routes call; aimeat_agent_scope_narrow runs
 *     services/agent/narrow-own-agent.ts as its route does (structure programme 2026-11, unit 2b).
 *   2026-11-13 — aimeat_task_todo hands completed_at to setTodoStatus, as the PATCH route does (unit 3b).
 *   2026-11-13 — aimeat_task_create takes rules, verification, todos, resources and parent_task_id,
 *     the fields POST /v1/agents/:name/tasks takes on the same word (structure programme 2026-11, unit 3b).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-11-12 — aimeat_agent_delete (services/agents/remove-agent.ts), aimeat_task_delete
 *     (services/agents/remove-task.ts) and aimeat_task_list's target_agent_name: the person's own AI
 *     removes an agent it registered and reads or removes another agent's task
 *     (wish-the-owner-s-ai-can-remove-an-agent-end-its-task-and-delete-a).
 *   2026-10-11 — aimeat_agent_workplace_set (services/agent-workplace.ts); aimeat_task_get's outcome
 *     says which workspaces the result is shared with.
 *   2026-10-11 — aimeat_agent_stop and aimeat_agent_start (services/agent-stop.ts).
 *   2026-10-08 — aimeat_task_complete hands the session's scopes to completeTask(), so a declaration
 *     needs provenance:write in the session as well as on the grant (aiprov D5).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.13.0 — 2026-10-04 — aimeat_task_decline: the agent refuses a task with its reason, and the task
 *     ends as 'declined'; aimeat_task_list filters by it.
 *   v1.12.0 — 2026-10-02 — aimeat_agent_scope_narrow: a `*` agent narrowed to what it used (ruling C).
 *   v1.11.0 — 2026-10-02 — Whether a task starts on its own or waits for the owner's OK.
 *     aimeat_task_create takes `start` and answers with `start` (runs now, or waits and why);
 *     aimeat_task_propose_todos takes `effects` per todo and says whether to go on or stop;
 *     aimeat_task_start lets the owner's own AI start a waiting task on their word;
 *     aimeat_agent_task_start_set sets an agent's standing answer. services/agent-task-rules.ts.
 *   v1.10.0 — 2026-09-29 — Attachments resolve with the agent's classification reader (TARGET-082).
 *   v1.9.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   2026-08-15 — aimeat_task_get answers the principal that CREATED the task, not only the one it
 *     is for. A chat commissioning a build from a fleet concierge could not read back its own
 *     commission, so a build that produced nothing and said nothing was undiagnosable from the only
 *     side that was waiting. Read only: every writing tool still asks isOwnTask.
 *   v1.9.0 — 2026-08-14 — aimeat_task_complete calls services/agent-task-fanout.ts:completeTask(),
 *     the last tool surface in this repo that still wrote its own records. Three drifts close with
 *     it. A STALLED task can now be completed here as it always could over HTTP, so an agent that
 *     crashed and came back can hand in what it finished instead of being told only active tasks
 *     count. The tool gains `deliverable_key`, which it had no way to send at all: it is the pointer
 *     the owner's card follows and the one thing that puts a public deliverable on the node's
 *     activity feed, so an MCP completion published its result into silence. And the provenance
 *     stamp moved into the shared home rather than staying on this door, because who wrote the
 *     message decides the label, not which client sent it.
 *   2026-08-14 — aimeat_task_create takes `scope`. The shared service and the HTTP route both took
 *     it; this tool could not express it, so a caller told to put a dispatch `kind` in the scope —
 *     which is what a fleet runner reads — built a task nothing would ever pick up, successfully.
 *   v1.8.0 — 2026-08-11 — The WRITES move to services/agent-task-write.ts: create, event, propose and
 *     todo now call the same functions the HTTP routes call, so these tools stop building their own
 *     records. Four differences closed with the move. Telemetry now ACCUMULATES instead of
 *     overwriting the task totals with the last event's numbers, so a forty-call task stops reading
 *     as a one-call task in the cost view. Title and description are capped as HTTP caps them (256 /
 *     10 000), so the node no longer accepts over MCP what it refuses over HTTP. Two identical
 *     commissions racing each other now answer with the winner instead of a raw unique-index error.
 *     And a created task emits the `task_assigned` tunnel wake, so a parked daemon starts within the
 *     second rather than on its next re-list. The agent webhook is the one thing still missing here:
 *     the dispatcher belongs to the HTTP router and the MCP server holds no instance of it.
 *   v1.x — 2026-08-11 — aimeat_task_complete and _fail call services/agent-task-fanout.ts.
 *     They wrote the record and did none of the eight things a completion sets off, so a
 *     workflow run that dispatched the task stayed on that step, the open item behind it never
 *     closed, the automation report was never sent, the agent's counters never moved and the
 *     runner's live-trace key was never reclaimed — one key per completed task, forever.
 *   v1.x — 2026-08-11 — Five differences from the REST task routes, none of which any suite
 *     exercised: task-runner auto-activation (a delegated task sat queued waiting for a click
 *     the owner was told they would not need), the live-plan guard on propose_todos (a mid-run
 *     re-proposal deleted every in-progress and completed todo), the stalled auto-resume on
 *     both the event and todo paths, and the readiness bar on complete.
 *   v1.7.0 — 2026-08-01 — TARGET-058 Phase 4: aimeat_task_complete accepts an `ai_provenance`
 *     declaration and stamps the completion message — the text the OWNER reads when they look at
 *     what their agent did. The link rides in the event's `details` rather than a column of its
 *     own, because `details` is already the per-event metadata home and one of thirteen event
 *     types carrying a dedicated column would be the odd row out in every query on the table.
 *   v1.0.0 -- 2026-05-21 -- Initial creation for Agent Dashboard Phase 1
 *   v1.1.0 -- 2026-05-28 -- Remove legacy agent-side task start tool; owners start queued tasks
 *   v1.2.0 -- 2026-05-28 -- Add TODO proposal tool for public MCP parity with connector MCP
 *   v1.3.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.4.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.5.0 -- 2026-07-14 -- propose_todos auto-activates a queued task when the agent's mode is
 *     task-runner (started event + task_assigned push) -- parity with the REST propose-todos route.
 *   v1.6.0 -- 2026-07-26 -- aimeat_task_create takes `files` (attachments by reference) and
 *     aimeat_task_get returns each attachment as a presigned handle authorized for the reading agent.
 *     Previously an attachments field was silently dropped: the call answered 201 while the file
 *     vanished, so delegating file-shaped work looked like it worked and did not.
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage, AgentTaskRecord } from '../storage/interface.js';
import { readerForAgent } from '../services/classification/reader.js';
import { readinessRefusal } from '../middleware/readiness-gate.js';
import { createTask, recordTaskEvent, applyProposedPlan, setTodoStatus } from '../services/task/task-write.js';
import { mayLoosenStart, type StartCaller } from '../services/agent/task-rules.js';
import { listSiblingTasks } from '../services/agents/sibling-tasks.js';
import { startAnswer } from '../services/task/start-notice.js';
import { startWaitingTask } from '../services/task/start-op.js';
import { pauseTask, releaseDraftTask, requestTaskChanges } from '../services/task/manage-op.js';
import { removeTask } from '../services/agents/remove-task.js';
import { removeAgent } from '../services/agents/remove-agent.js';
import { closeMcpSessionsForGaii } from './session-registry.js';
import { setAgentTaskStart, setAgentTaskStartFloor, setAgentTaskStartSettings, taskStartView } from '../services/agent/task-start-write.js';
import { narrowOwnAgent } from '../services/agent/narrow-own-agent.js';
import { setAgentStopped } from '../services/agent/stop.js';
import { ownTaskPageWhileStopped, ownReadHeld } from '../services/agent/own-work-reads.js';
import { startReach, stopReach } from '../services/agent/stop-all.js';
import type { StopReach } from '../services/agent/stop-report.js';
import { stoppedView } from '../services/agent-record/stop-rules.js';
import { toolError } from './tool-error.js';
import { taskWriter, withWriters } from './others-text-writers.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { parseGAII, buildGAII, localAccountName } from '../utils/gaii.js';
import { taskWithFileHandles } from '../services/task/files.js';
import { taskOutcome } from '../services/task/outcome.js';
import { workplaceView } from '../services/agent/workplace.js';
import { moveWorkplace } from '../services/team/workplace-gate.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';
import { taskToActOn, taskCreateTarget, taskToRead } from '../services/agent/task-access.js';
import { completeTask, failTask, declineTask } from '../services/task/task-fanout.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho } from '../services/ai/provenance-result.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';

export function registerAgentTaskTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    sessionScopes: string[] = [],
    /** The session's caller (services/caller-context.ts), for a tool whose service takes one. */
    caller?: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();
    /** This session as the start rules read it: always an agent over MCP, never the owner in person. */
    const startCaller: StartCaller = { ownerInPerson: false, app: false, principal: agentGaii, scopes: sessionScopes };

    /** The session as the shared services read it: the agent itself (services/caller-context.ts). */
    const sessionCaller = (): CallerContext =>
        caller ? caller() : agentSessionCaller(agentGaii, localAccountName(agentGaii), sessionScopes, config.nodeId, storage);

    /** The session's token facts. */
    const sessionAuth = (): CallerContext['auth'] => sessionCaller().auth;

    /**
     * The task this session may act on: services/agent/task-access.ts taskToActOn, the read and the
     * gate the REST task routes call. The session is the agent itself, so the gate is "the task is mine".
     */
    async function taskToWorkOn(taskId: string): Promise<{ ok: true; task: AgentTaskRecord } | { ok: false; text: string; code: 'NOT_FOUND' | 'FORBIDDEN' }> {
        const found = await taskToActOn({ storage, config }, sessionAuth(), taskId);
        if (found.ok) return found;
        if (found.code === 'NOT_FOUND') return { ok: false, code: 'NOT_FOUND', text: 'Task not found' };
        return found.code === 'APP_NEEDS_SCOPE'
            ? { ok: false, code: 'FORBIDDEN', text: 'Access denied -- this app needs the task:write permission' }
            : { ok: false, code: 'FORBIDDEN', text: 'Access denied -- task belongs to another agent' };
    }

    // ── Tool 0: aimeat_task_create ──
    // Lets the calling agent create a task for ANY same-owner agent. Used by
    // Claude Desktop and other orchestrator agents to delegate work to crew-style
    // agents (e.g. demo-crew). The target agent must belong to the same owner.
    mcp.registerTool(
        'aimeat_task_create',
        {
            description: descriptionFor('aimeat_task_create'),
            inputSchema: zodShapeFor('aimeat_task_create'),
            annotations: annotationsFor('aimeat_task_create'),
        },
        async ({ target_agent, title, description, status, files, scope, start, rules, verification, todos, resources, parent_task_id }) => {
            const callerParsed = parseGAII(agentGaii);
            if (!callerParsed) {
                return { content: [{ type: 'text' as const, text: 'Could not resolve caller identity' }], isError: true };
            }
            const targetGaii = buildGAII(target_agent, localAccountName(agentGaii), config.nodeId);
            // The agent read and who may give it work are services/agent/task-access.ts, which
            // POST /v1/agents/:name/tasks calls too. The target is named under this session's own
            // owner, so only "not found" can refuse here; the other refusals answer as the route does.
            const target = await taskCreateTarget({ storage, config }, sessionAuth(), targetGaii);
            if (!target.ok && target.code !== 'NOT_FOUND') {
                return { content: [{ type: 'text' as const, text: `Agent '${agentGaii}' cannot create tasks for '${target_agent}' -- different owner` }], isError: true };
            }
            const targetAgent = target.ok ? target.agent : null;
            if (!targetAgent) {
                return {
                    content: [{ type: 'text' as const, text: `Target agent '${target_agent}' not found under owner '${localAccountName(agentGaii)}'. Use aimeat_agents_list to see available agents.` }],
                    isError: true,
                };
            }
            // The write is services/task/task-write.ts: the same validation, the same
            // one-live-commission guard, the same record, the same task-runner auto-activation and
            // the same tunnel wake POST /v1/agents/:name/tasks performs. This tool used to build its
            // own, which is how it ended up accepting an unbounded title, failing a racing pair with
            // a raw database error, and waking no daemon.
            const result = await createTask({ storage, config }, {
                agent: targetAgent,
                agentGaii: targetGaii,
                agentName: target_agent,
                creator: { gaii: agentGaii, sub: agentGaii, owner: localAccountName(agentGaii), reader: readerForAgent({ storage, config }, agentGaii) },
                // 'queued' is THIS tool's documented default (an agent delegating work means the
                // target to see it now); the HTTP body defaults to 'draft', which is the owner
                // drafting a task in the dashboard.
                body: {
                    title,
                    description,
                    status: status ?? 'queued',
                    // `type` is optional here and required by the record, so it is defaulted at the
                    // seam rather than demanded of the caller: 'text' is what a dispatch key is, and
                    // a tool that refuses a task over a missing type field would be refusing the
                    // common case to satisfy a schema.
                    ...(scope?.length ? { scope: scope.map(s => ({ ...s, type: s.type ?? 'text' as const })) } : {}),
                    // `files` and `resources` are one record field on the route: the references
                    // travel inside resources.files, beside what `resources` names.
                    ...(files?.length || resources
                        ? { resources: { ...(resources ?? {}), ...(files?.length ? { files: files.map(ref => ({ ref })) } : {}) } }
                        : {}),
                    ...(start ? { start } : {}),
                    // The rest of the fields POST /v1/agents/:name/tasks takes, under the names
                    // AgentTaskCreateSchema reads, so createTask validates them for both callers.
                    ...(rules ? { rules } : {}),
                    ...(verification ? { verification } : {}),
                    ...(todos ? { todos } : {}),
                    ...(parent_task_id ? { parent_task_id } : {}),
                },
                actor: agentGaii,
                mayAskAutomatic: mayLoosenStart(startCaller, targetGaii),
            });
            if (!result.ok) {
                return { content: [{ type: 'text' as const, text: `${result.code}: ${result.message}` }], isError: true };
            }
            if (result.deduplicated) {
                return { content: [{ type: 'text' as const, text: JSON.stringify({
                    deduplicated: true, task_id: result.task.id, status: result.task.status,
                    note: 'An identical commission is already live for this agent; the existing one is returned instead of queueing a second.',
                }) }] };
            }

            const created = result.task;
            emitResourceUpdated(targetGaii, `aimeat://agents/${target_agent}/tasks/${created.id}`);
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        task_id: created.id,
                        target_agent,
                        status: created.status,
                        // Does it run now, or wait for the owner, and why: tell the person in your
                        // own words. A task that waits only because of the setting is one you may
                        // start with aimeat_task_start when they say so.
                        start: startAnswer(targetAgent.displayName || target_agent, result.decision, created.status),
                        files: created.resources?.files?.length ?? 0,
                        created_at: created.createdAt,
                    }),
                }],
            };
        },
    );

    // ── Tool 1: aimeat_task_list ──
    mcp.registerTool(
        'aimeat_task_list',
        {
            description: descriptionFor('aimeat_task_list'),
            inputSchema: zodShapeFor('aimeat_task_list'),
            annotations: annotationsFor('aimeat_task_list'),
        },
        async ({ status, page, per_page, target_agent_name }) => {
            const pageNum = Math.max(1, page ?? 1);
            const perPage = Math.min(100, Math.max(1, per_page ?? 20));

            // The tasks of ANOTHER agent of the same owner, for the person's own AI ("what is that
            // agent working on"): task:read and agent:write, the rule GET /v1/agents/:name/tasks
            // applies to a sibling (services/agents/sibling-tasks.ts).
            const sibling = !!target_agent_name && buildGAII(target_agent_name, localAccountName(agentGaii), config.nodeId) !== agentGaii;
            const ofSibling = sibling ? await listSiblingTasks({ storage, config }, startCaller, target_agent_name, { status, page: pageNum, perPage }) : null;
            if (ofSibling && !ofSibling.ok) return { ...toolError(ofSibling.code, ofSibling.message) };

            // The agent's own list while it is stopped carries no queued task and says why, as GET
            // /v1/agents/:name/tasks does (services/agent/own-work-reads.ts, coherence C3).
            const stopped = !ofSibling && await ownReadHeld(storage, agentGaii, agentGaii);
            const result = ofSibling ?? (stopped
                ? await ownTaskPageWhileStopped(storage, agentGaii, { status, page: pageNum, perPage })
                : await storage.listAgentTasks(agentGaii, { status, page: pageNum, perPage }));

            return withWriters({
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...(sibling ? { agent: target_agent_name } : {}),
                        tasks: result.tasks.map(t => ({
                            id: t.id,
                            title: t.title,
                            status: t.status,
                            // The field a fleet DISPATCHES on — `kind`, `memory_key`, `app_id`. It was
                            // trimmed out of this listing to keep the response small, which is the one
                            // saving that costs the most: without it a runner cannot tell what any of
                            // these tasks ARE, so it fetches every one of them individually and the
                            // single call it was given becomes a hundred. The REST listing and both
                            // connector doors have always carried it; this surface alone did not.
                            scope: t.scope,
                            todos_total: t.todos.length,
                            todos_done: t.todos.filter(td => td.status === 'done').length,
                            created_at: t.createdAt,
                            updated_at: t.updatedAt,
                            last_event_at: t.lastEventAt,
                        })),
                        total: result.total,
                        page: pageNum,
                        per_page: perPage,
                        ...(stopped ? { agent_stopped: true } : {}),
                    }),
                }],
            }, result.tasks.map(taskWriter));
        },
    );

    // ── Tool 2: aimeat_task_get ──
    mcp.registerTool(
        'aimeat_task_get',
        {
            description: descriptionFor('aimeat_task_get'),
            inputSchema: zodShapeFor('aimeat_task_get'),
            annotations: annotationsFor('aimeat_task_get'),
        },
        async ({ task_id }) => {
            // The read GET /v1/agents/:name/tasks/:id asks (services/agent/task-access.ts taskToRead):
            // reading widens past acting (the orderer reads; every tool that changes a task still asks
            // taskToActOn), and a queued task waits for its stopped agent.
            const found = await taskToRead({ storage, config }, sessionAuth(), task_id);
            if (!found.ok) {
                if (found.code === 'NOT_FOUND') return { content: [{ type: 'text' as const, text: 'Task not found' }], isError: true };
                if (found.code === 'NOT_YOURS') return { content: [{ type: 'text' as const, text: 'Access denied -- task belongs to another agent, and you did not create it' }], isError: true };
                return { ...toolError(found.code, found.message) };
            }
            const task = found.task;

            // Attachments become presigned handles here, authorized for THIS agent on THIS read — the
            // task assignment carries the reference, the read carries the permission.
            const withFiles = await taskWithFileHandles(storage, config, task, {
                gaii: agentGaii, sub: agentGaii, owner: localAccountName(agentGaii), reader: readerForAgent({ storage, config }, agentGaii),
            });

            return withWriters({
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        id: task.id,
                        title: task.title,
                        description: task.description,
                        status: task.status,
                        scope: task.scope,
                        rules: task.rules,
                        verification: task.verification,
                        resources: withFiles.resources,
                        todos: task.todos.map(t => ({
                            id: t.id,
                            order: t.order,
                            title: t.title,
                            description: t.description,
                            environment: t.environment,
                            environment_reason: t.environmentReason,
                            verification: t.verification,
                            estimate_minutes: t.estimateMinutes,
                            status: t.status,
                            completed_at: t.completedAt,
                            ...(t.effects?.length ? { effects: t.effects } : {}),
                        })),
                        start_policy: task.startPolicy ?? null,
                        parent_task_id: task.parentTaskId,
                        telemetry: task.telemetry,
                        // WHAT IT PRODUCED. Absent until now, which made a finished task
                        // indistinguishable from one that produced nothing: the caller saw
                        // status 'done' and fifteen fields, none of them the answer.
                        outcome: await taskOutcome(storage, task, { withPlace: true }),
                        last_event_at: task.lastEventAt,
                        created_at: task.createdAt,
                        updated_at: task.updatedAt,
                        completed_at: task.completedAt,
                    }),
                }],
            }, [taskWriter(task)]);
        },
    );

    // ── Tool 3: aimeat_task_propose_todos ──
    mcp.registerTool(
        'aimeat_task_propose_todos',
        {
            description: descriptionFor('aimeat_task_propose_todos'),
            inputSchema: zodShapeFor('aimeat_task_propose_todos'),
            annotations: annotationsFor('aimeat_task_propose_todos'),
        },
        async ({ task_id, todos }) => {
            const found = await taskToWorkOn(task_id);
            if (!found.ok) return { content: [{ type: 'text' as const, text: found.text }], isError: true };
            const task = found.task;

            // Accepting a plan is services/task/task-write.ts: the live-plan guard that stops a
            // mid-run re-proposal from dropping every in-progress and completed todo, the preserved
            // history, the renumbering, the task-runner auto-activation and its tail. This tool kept
            // a copy of all of it.
            const result = await applyProposedPlan({ storage, config }, task, todos.map(todo => ({
                title: todo.title,
                description: todo.description,
                verification: todo.verification,
                estimate_minutes: todo.estimate_minutes,
                effects: todo.effects,
                // Work proposed through this tool is by definition the connected agent's own, and
                // this is the reason it states for that.
                environment: 'agent' as const,
                environment_reason: 'The connected agent can perform this work through AIMEAT MCP tools.',
            })), agentGaii);
            if (!result.ok) {
                return { content: [{ type: 'text' as const, text: `${result.code}: ${result.message}` }], isError: true };
            }

            emitResourceUpdated(agentGaii, `aimeat://tasks/${task_id}`);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        updated: true,
                        task_id,
                        status: result.task?.status ?? task.status,
                        // What to do now. `go_on`: the task is active, carry out the plan.
                        // `wait_for_owner`: the owner has been told; do nothing until it is active.
                        next: (result.task?.status ?? task.status) === 'active' ? 'go_on' : 'wait_for_owner',
                        ...(result.heldBack ? { held_back: true } : {}),
                        todo_count: result.todos.length,
                        outdated_count: result.outdatedCount,
                        todos: result.todos.map(todo => ({
                            id: todo.id,
                            order: todo.order,
                            title: todo.title,
                            status: todo.status,
                        })),
                    }),
                }],
            };
        },
    );

    // ── Tool 3a: aimeat_task_start ──
    // The owner's own AI starting a task that waits for their OK, on their word. The same rule as
    // POST /v1/agents/:name/tasks/:id/start for an agent caller: never your own task, and one the
    // permission floor or a declared effect holds only with the permissions it is held for. services/task/start-op.ts is the one implementation.
    // `action` steers a sibling's task instead: release a draft, pause it, ask for changes to its plan,
    // the functions POST .../queue, /pause and /request-changes call (services/task/manage-op.ts).
    mcp.registerTool(
        'aimeat_task_start',
        {
            description: descriptionFor('aimeat_task_start'),
            inputSchema: zodShapeFor('aimeat_task_start'),
            annotations: annotationsFor('aimeat_task_start'),
        },
        async ({ task_id, action, message }) => {
            const by = sessionCaller();
            if (message !== undefined && action !== 'request_changes') return { ...toolError('INVALID_INPUT', 'message goes with action "request_changes".') };
            if (action && action !== 'start') {
                const deps = { storage, config };
                const done = action === 'release' ? await releaseDraftTask(deps, by, task_id)
                    : action === 'pause' ? await pauseTask(deps, by, task_id) : await requestTaskChanges(deps, by, task_id, { message });
                if (!done.ok) return { ...toolError(done.code, done.message) };
                return { content: [{ type: 'text' as const, text: JSON.stringify({ action, task_id: done.task.id, status: done.task.status }) }] };
            }
            const out = await startWaitingTask({ storage, config }, startCaller, localAccountName(agentGaii), task_id, by);
            if (!out.ok) return { ...toolError(out.code, out.message) };
            emitResourceUpdated(out.task.agentGaii, `aimeat://agents/${out.task.agentGaii.split('#')[0]}/tasks`);
            return { content: [{ type: 'text' as const, text: JSON.stringify({ started: true, task_id: out.task.id, status: out.task.status }) }] };
        },
    );

    // ── Tool 3a-2: aimeat_task_delete ──
    // Removing a task that is not active: the caller's own, or one of another agent of the same
    // owner on the person's word (task:write and agent:write). Same implementation as
    // DELETE /v1/agents/:name/tasks/:id (services/agents/remove-task.ts).
    mcp.registerTool(
        'aimeat_task_delete',
        {
            description: descriptionFor('aimeat_task_delete'),
            inputSchema: zodShapeFor('aimeat_task_delete'),
            annotations: annotationsFor('aimeat_task_delete'),
        },
        async ({ task_id }) => {
            // The readiness bar DELETE /v1/agents/:name/tasks/:id asks of an agent.
            const notReady = await readinessRefusal(storage, agentGaii, 'standard');
            if (notReady) return { ...toolError('READINESS_INSUFFICIENT', notReady) };
            const out = await removeTask({ storage, config }, startCaller, localAccountName(agentGaii), task_id);
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify({
                deleted: true, task_id: out.task.id, title: out.task.title, agent: out.task.agentGaii.split('#')[0], status_was: out.task.status,
            }) }] };
        },
    );

    // ── Tool 3a-3: aimeat_agent_delete ──
    // Removing an agent this session registered (one it proposed, or one a fleet concierge built),
    // on the person's word. Same implementation as DELETE /v1/agents/:name
    // (services/agents/remove-agent.ts): an agent caller removes only what it registered itself.
    mcp.registerTool(
        'aimeat_agent_delete',
        {
            description: descriptionFor('aimeat_agent_delete'),
            inputSchema: zodShapeFor('aimeat_agent_delete'),
            annotations: annotationsFor('aimeat_agent_delete'),
        },
        async ({ target_agent_name }) => {
            const out = await removeAgent({ storage, config, closeMcpSessions: closeMcpSessionsForGaii },
                { owner: localAccountName(agentGaii), principal: agentGaii, ownerInPerson: false }, target_agent_name);
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify(out.data) }] };
        },
    );

    // ── Tool 3b: aimeat_agent_task_start_set ──
    // The agent's standing answer, set from the chat ("let the concierge start its tasks by itself").
    // Same implementation as PATCH /v1/agents/:name/task-start; never the calling agent's own.
    mcp.registerTool(
        'aimeat_agent_task_start_set',
        {
            description: descriptionFor('aimeat_agent_task_start_set'),
            inputSchema: zodShapeFor('aimeat_agent_task_start_set'),
            annotations: annotationsFor('aimeat_agent_task_start_set'),
        },
        async ({ target_agent_name, task_start, task_start_app_waits, task_start_floor }) => {
            // The words that let work start without asking are one list on a route of their own.
            if (task_start_floor !== undefined) {
                if (task_start !== undefined || task_start_app_waits !== undefined) return { ...toolError('INVALID_INPUT', 'Send task_start_floor on its own.') };
                const set = await setAgentTaskStartFloor({ storage, config }, sessionCaller(), target_agent_name, task_start_floor);
                if (!set.ok) return { ...toolError(set.code, set.message) };
                return { content: [{ type: 'text' as const, text: JSON.stringify({ name: set.agent.name, ...taskStartView(set.agent) }) }] };
            }
            // Without task_start_app_waits, the call takes the path it always took.
            const out = task_start_app_waits === undefined
                ? await setAgentTaskStart({ storage, config }, localAccountName(agentGaii), agentGaii, target_agent_name, task_start)
                : await setAgentTaskStartSettings({ storage, config }, { owner: localAccountName(agentGaii), principal: agentGaii, isApp: false },
                    target_agent_name, { taskStart: task_start, appWaits: task_start_app_waits });
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ name: out.agent.name, ...taskStartView(out.agent) }) }] };
        },
    );

    // ── Tools 3b-2 and 3b-3: aimeat_agent_stop, aimeat_agent_start ──
    // The owner's AI stopping an agent on the person's word, and starting it again. Same
    // implementation as POST /v1/agents/:name/stop and /start (services/agent/stop.ts); never the
    // calling agent's own state.
    for (const [tool, stop] of [['aimeat_agent_stop', true], ['aimeat_agent_start', false]] as const) {
        mcp.registerTool(
            tool,
            {
                description: descriptionFor(tool),
                inputSchema: zodShapeFor(tool),
                annotations: annotationsFor(tool),
            },
            async (args: { target_agent_name?: string; reach?: string; organism_id?: string; dry_run?: boolean; drill_minutes?: number; include_required?: boolean }) => {
                const { target_agent_name } = args;
                // With `reach` (own, place, node): the same implementation as POST /v1/agent-stop and
                // POST /v1/agent-stop/start (services/agent/stop-all.ts).
                if (args.reach) {
                    if (target_agent_name) return { ...toolError('INVALID_INPUT', 'Give target_agent_name for one agent, or reach for more than one, not both.') };
                    const drill = args.drill_minutes !== undefined;
                    if (drill && args.dry_run === true) return { ...toolError('INVALID_INPUT', 'Give dry_run or drill_minutes, not both: dry_run is a preview that stops nothing, drill_minutes is a test stop for that many minutes.') };
                    const session = caller?.();
                    if (!session) return { ...toolError('INTERNAL', 'This session has no caller to act as.') };
                    const who = { principal: session.principal, owner: session.owner, inPerson: session.inPerson, operator: await session.operator('operator:admin') };
                    const where = { reach: args.reach as StopReach, ...(args.organism_id ? { organismId: args.organism_id } : {}) };
                    if (!stop) {
                        const on = await startReach({ storage, config }, who, where);
                        if (!on.ok) return { ...toolError(on.code, on.message) };
                        return { content: [{ type: 'text' as const, text: JSON.stringify({
                            changed: on.changed, reach: on.reach, started_agents: on.started_agents, released_tasks: on.released_tasks, incident_id: on.incident_id,
                        }) }] };
                    }
                    const all = await stopReach({ storage, config }, who,
                        { ...where, mode: args.dry_run === true ? 'dry_run' : drill ? 'drill' : 'stop',
                          ...(drill ? { minutes: args.drill_minutes } : {}), ...(args.include_required === true ? { includeRequired: true } : {}) });
                    if (!all.ok) return { ...toolError(all.code, all.message) };
                    return { content: [{ type: 'text' as const, text: JSON.stringify({ changed: all.changed, incident_id: all.incident_id, report: all.report }) }] };
                }
                if (!target_agent_name) return { ...toolError('INVALID_INPUT', 'Give target_agent_name (one agent) or reach ("own", "place" or "node").') };
                const out = await setAgentStopped({ storage, config }, localAccountName(agentGaii), agentGaii, target_agent_name, stop);
                if (!out.ok) return { ...toolError(out.code, out.message) };
                return { content: [{ type: 'text' as const, text: JSON.stringify({
                    name: out.agent.name, ...stoppedView(out.agent), changed: out.changed, released: out.released,
                }) }] };
            },
        );
    }

    // ── Tool 3b-4: aimeat_agent_workplace_set ──
    // Where the finished work of one of the owner's agents goes: a workspace, or with no ids the
    // agent's own memory. Same implementation as PUT and DELETE /v1/agents/:name/workplace
    // (services/team/workplace-gate.ts).
    mcp.registerTool(
        'aimeat_agent_workplace_set',
        {
            description: descriptionFor('aimeat_agent_workplace_set'),
            inputSchema: zodShapeFor('aimeat_agent_workplace_set'),
            annotations: annotationsFor('aimeat_agent_workplace_set'),
        },
        async ({ target_agent_name, organism_id, workspace_id }) => {
            // Who is asking is the session's caller (services/caller-context.ts), in the service's terms.
            const session = caller?.();
            if (!session) return { ...toolError('INTERNAL', 'This session has no caller to act as.') };
            const who = { principal: session.principal, ownerName: session.owner, roles: [...session.roles], scopes: [...session.scopes] };
            const out = await moveWorkplace({ storage, config }, who, target_agent_name,
                !organism_id && !workspace_id ? null : { organismId: organism_id, workspaceId: workspace_id });
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify({
                agent: target_agent_name, workplace: workplaceView(out.workplace),
            }) }] };
        },
    );

    // ── Tool 3c: aimeat_agent_scope_narrow ──
    // The owner's AI accepting, on the person's word, the narrowing of a `*` agent to the permissions
    // it used. Same implementation as POST /v1/agents/:name/scope-narrowing (services/scope/use.ts).
    mcp.registerTool(
        'aimeat_agent_scope_narrow',
        {
            description: descriptionFor('aimeat_agent_scope_narrow'),
            inputSchema: zodShapeFor('aimeat_agent_scope_narrow'),
            annotations: annotationsFor('aimeat_agent_scope_narrow'),
        },
        async ({ target_agent_name }) => {
            // The lookup among the account's own agents and the narrowing are
            // services/agent/narrow-own-agent.ts, which POST /v1/agents/:name/scope-narrowing calls too.
            const out = await narrowOwnAgent(storage, config, localAccountName(agentGaii), target_agent_name);
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ name: out.agent.name, scopes: out.agent.defaultScopes ?? [], used: out.status.used }) }] };
        },
    );

    // ── Tool 4: aimeat_task_event ──
    mcp.registerTool(
        'aimeat_task_event',
        {
            description: descriptionFor('aimeat_task_event'),
            inputSchema: zodShapeFor('aimeat_task_event'),
            annotations: annotationsFor('aimeat_task_event'),
        },
        async ({ task_id, type, message, details }) => {
            // The readiness bar POST /v1/agent-tasks/:id/events applies. It was middleware, so this
            // door had none: an agent below the standard level was refused over HTTP and wrote the
            // same events freely here.
            const notReady = await readinessRefusal(storage, agentGaii, 'standard');
            if (notReady) return { content: [{ type: 'text' as const, text: `READINESS_INSUFFICIENT: ${notReady}` }], isError: true };

            const found = await taskToWorkOn(task_id);
            if (!found.ok) return { content: [{ type: 'text' as const, text: found.text }], isError: true };
            const task = found.task;

            // The auto-resume for an agent that briefly crashed and came back, the state gate, the
            // event and the telemetry roll-up are services/task/task-write.ts. The copy here
            // OVERWROTE the task's telemetry totals with the last event's numbers, so an agent
            // reporting one AI call per event finished a forty-call task showing one.
            const result = await recordTaskEvent({ storage, config }, task, { type, message, details }, agentGaii);
            if (!result.ok) {
                return { content: [{ type: 'text' as const, text: `${result.code}: ${result.message}` }], isError: true };
            }

            emitResourceUpdated(agentGaii, `aimeat://tasks/${task_id}`);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        appended: true,
                        event_id: result.event.id,
                        task_id,
                        type: result.event.type,
                    }),
                }],
            };
        },
    );

    // ── Tool 5: aimeat_task_todo ──
    mcp.registerTool(
        'aimeat_task_todo',
        {
            description: descriptionFor('aimeat_task_todo'),
            inputSchema: zodShapeFor('aimeat_task_todo'),
            annotations: annotationsFor('aimeat_task_todo'),
        },
        async ({ task_id, todo_id, status, completed_at }) => {
            const found = await taskToWorkOn(task_id);
            if (!found.ok) return { content: [{ type: 'text' as const, text: found.text }], isError: true };
            const task = found.task;

            // Same as the event path, and the same service: ticking off a todo is the agent showing
            // up, so a stalled task resumes on it, the task's lastEventAt moves and the matching
            // todo_completed / todo_failed event is appended.
            const result = await setTodoStatus({ storage, config }, task, todo_id, { status, ...(completed_at ? { completed_at } : {}) }, agentGaii);
            if (!result.ok) {
                return { content: [{ type: 'text' as const, text: `${result.code}: ${result.message}` }], isError: true };
            }

            emitResourceUpdated(agentGaii, `aimeat://tasks/${task_id}`);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        updated: true,
                        task_id,
                        todo_id,
                        status,
                        todo_title: result.todo.title,
                    }),
                }],
            };
        },
    );

    // ── Tool 7: aimeat_task_complete ──
    mcp.registerTool(
        'aimeat_task_complete',
        {
            description: descriptionFor('aimeat_task_complete'),
            inputSchema: zodShapeFor('aimeat_task_complete'),
            annotations: annotationsFor('aimeat_task_complete'),
        },
        async ({ task_id, message, deliverable_key, ai_provenance, ai_provenance_id, model, provider, cost_usd }) => {
            // The same readiness bar the event path answers to. requireReadiness('standard') sits on
            // the REST completion route, and this tool had nothing: an agent that may not report
            // progress could still declare the whole task done.
            const notReady = await readinessRefusal(storage, agentGaii, 'standard');
            if (notReady) return { content: [{ type: 'text' as const, text: `READINESS_INSUFFICIENT: ${notReady}` }], isError: true };

            const found = await taskToWorkOn(task_id);
            if (!found.ok) return { content: [{ type: 'text' as const, text: found.text }], isError: true };
            const task = found.task;

            // The whole completion is services/task/task-fanout.ts, which POST /v1/agents/:name/
            // tasks/:id/complete calls as well: which states may complete, the record, the provenance
            // stamp on the message the owner reads, the 'completed' event, and the eight things a
            // completion sets off. The copy that used to live here had narrowed and thinned it in
            // three ways at once: only an ACTIVE task could be completed, so an agent flipped to
            // stalled by the detector's clock could not report finished work; there was no way to
            // name a deliverable, so the result reached neither the owner's card nor the feed; and
            // the stamp sat on this door alone, which made the label depend on which client wrote it.
            const done = await completeTask({ storage, config }, task, {
                message,
                deliverableKey: deliverable_key,
                declaredProvenanceId: ai_provenance_id,
                declaredProvenance: toDeclaredProvenance(ai_provenance),
                scopes: sessionScopes,
                pipeline: 'mcp.task_complete',
                ...(model ? { model } : {}), ...(provider ? { provider } : {}),
                // What the agent says the work cost, as reported (the catalog schema bounds it, 0 to 1 000 000).
                ...(typeof cost_usd === 'number' ? { costUsd: cost_usd } : {}),
            }, agentGaii);
            if (!done.ok) return { content: [{ type: 'text' as const, text: `${done.code}: ${done.message}` }], isError: true };

            emitResourceUpdated(agentGaii, `aimeat://tasks/${task_id}`);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        completed: true,
                        task_id,
                        status: done.task.status,
                        completed_at: done.task.completedAt,
                        // Echoed back because a caller that named a key deserves to see the key the
                        // node actually stored: it is trimmed and capped at 256 characters.
                        ...(done.task.deliverableKey ? { deliverable_key: done.task.deliverableKey } : {}),
                        ...(await writeProvenanceEcho(storage, config, done.aiProvenanceId)),
                    }),
                }],
            };
        },
    );

    // ── Tool 8: aimeat_task_fail ──
    mcp.registerTool(
        'aimeat_task_fail',
        {
            description: descriptionFor('aimeat_task_fail'),
            inputSchema: zodShapeFor('aimeat_task_fail'),
            annotations: annotationsFor('aimeat_task_fail'),
        },
        async ({ task_id, reason }) => {
            const found = await taskToWorkOn(task_id);
            if (!found.ok) return { content: [{ type: 'text' as const, text: found.text }], isError: true };
            const task = found.task;

            // The whole failure — the allowed states, the record, the event and the fan-out — is
            // services/task/task-fanout.ts. This copy had NARROWED it to an active task, so an
            // agent whose task had STALLED, which is the ordinary case for one that crashed, could
            // not report the failure at all: the task sat stalled, the workflow run that dispatched
            // it stayed on that step, and nothing said why.
            const failed = await failTask({ storage, config }, task, reason, agentGaii);
            if (!failed.ok) return { content: [{ type: 'text' as const, text: `${failed.code}: ${failed.message}` }], isError: true };
            const updated = failed.task;
            const now = updated.completedAt ?? new Date().toISOString();

            emitResourceUpdated(agentGaii, `aimeat://tasks/${task_id}`);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        failed: true,
                        task_id,
                        status: updated?.status ?? 'failed',
                        reason,
                        completed_at: now,
                    }),
                }],
            };
        },
    );

    // ── Tool 9: aimeat_task_decline ──
    // A refusal with a reason is a correct answer, so it ends the task as 'declined' and moves no
    // failure counter (services/task/task-fanout.ts declineTask, which POST …/decline calls too).
    mcp.registerTool(
        'aimeat_task_decline',
        {
            description: descriptionFor('aimeat_task_decline'),
            inputSchema: zodShapeFor('aimeat_task_decline'),
            annotations: annotationsFor('aimeat_task_decline'),
        },
        async ({ task_id, reason }) => {
            const found = await taskToWorkOn(task_id);
            if (!found.ok) return { ...toolError(found.code, found.text) };
            const task = found.task;

            const declined = await declineTask({ storage, config }, task, reason, agentGaii);
            if (!declined.ok) return { ...toolError(declined.code, declined.message) };
            const updated = declined.task;

            emitResourceUpdated(agentGaii, `aimeat://tasks/${task_id}`);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        declined: true,
                        task_id,
                        status: updated.status,
                        reason: reason.trim(),
                        completed_at: updated.completedAt ?? new Date().toISOString(),
                    }),
                }],
            };
        },
    );
}
