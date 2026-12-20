/**
 * @file src/routes/agent-tasks/lifecycle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent-task lifecycle routes (update, delete, queue, start, propose-todos, request-changes, pause). Extracted from agent-tasks.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-20 — The request-changes message is pushed to the agent's connector as an `agent.message`
 *     delivery (services/agent/message-push.ts), as every inbound agent message now is.
 *   2026-12-16 — The owner's PATCH sends task.updated and its MCP resource notice to the task's own
 *     agent, not to the agent the path names: a whole GAII in the path sent a signed event with the
 *     owner's text to another account's agent (security review portion 20, F-2617bdc2c3). The notices
 *     of queue, propose-todos, request-changes and pause name the task's agent in their resource address
 *     too (taskAgentResource; remarks 7 and 8).
 *   2026-12-16 — The task's agent PATCHing `todos` writes on the task's version and merges into the plan
 *     as stored, so a todo tick that lands between the read and the write is kept (F-2549d462f9).
 *   2026-12-16 — PATCH, queue, request-changes and pause move the task only from the status they read
 *     (services/task/move.ts) and answer 409 INVALID_STATE when another writer moved it first; the
 *     from-lists are task-rules.ts TASK_MOVES_FROM. The task's agent PATCHing `todos` keeps the steps
 *     already done, holds a task the node started on its own when the plan declares an effect, and
 *     writes the plan's event (services/agent/task-write.ts agentPlanEdit; security review portion 19,
 *     C3, C4).
 *   2026-11-19 — POST .../start marks the request recorded when the service wrote its own
 *     task.started_by_app trail entry (services/task/app-start-notice.ts).
 *   2026-11-13 — propose-todos reads its task through services/agent/task-access.ts taskToActOn, the
 *     read and the gate aimeat_task_propose_todos calls (structure programme 2026-11, unit 2b).
 *   2026-11-12 — DELETE /v1/agents/:name/tasks/:id runs services/agents/remove-task.ts, which also admits
 *     another of the owner's agents holding task:write and agent:write, and which aimeat_task_delete runs.
 *   2026-11-05 — DELETE /v1/agents/:name/tasks/:id admits the callers PATCH admits: the task's owner,
 *     or the task's own agent at readiness 'standard', which may now delete its task when it is not
 *     active (codebase analysis 2026-11-03, decision 13a of 2026-11-05).
 *   2026-10-28 — /queue decides on the agent record as it is: the node no longer narrows an agent
 *     holding `*` by itself (Jouni, 2026-10-28; services/scope-use.ts).
 *   2026-10-18 — /queue reads the agent through startFactsOf (services/scope-auto-narrow.ts): an agent
 *     holding `*` whose record is ready is narrowed to what it used before the decision.
 *   2026-10-15 — The request-changes comment no longer says an agent inherits the owner role; it says
 *     why the agent is refused (feature-list audit #79).
 *   v1.5.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.5.0 — 2026-10-02 — /start: every push carries its own delivery id (taskWakeId), so Start on a
 *     proposed task wakes the agent at once; another of the owner's agents holding task:write may
 *     start a task that waits only because of the setting. /queue reads the start decision.
 *   v1.4.0 — 2026-09-29 — Attachments resolve with the caller's classification reader (TARGET-082).
 *   v1.3.0 — 2026-08-16 — POST .../queue: the exit a draft never had. Reported by crewaimeat-dev,
 *     who created a task over REST, got 'draft' from the body-schema default, and found nothing
 *     anywhere that could move it out again.
 *   v1.2.0 — 2026-08-11 — The propose-todos WRITE moves to services/agent-task-write.ts, so
 *     aimeat_task_propose_todos stops keeping its own copy of the plan build. Behaviour here is
 *     unchanged.
 *   v1.0.0 — 2026-07-13 — Extracted from agent-tasks.ts (max-file-lines)
 *   v1.1.0 — 2026-07-14 — propose-todos: allow the FIRST proposal on a plan-less active task
 *                          (auto-activated tasks are born active with zero todos — the 409 made
 *                          accept_test_task structurally impossible), and auto-activate a queued
 *                          task on proposal when the agent's mode is task-runner (zero-click
 *                          onboarding; matches the daemon's documented auto-approval promise).
 */

import type { Router } from 'express';
import { applyProposedPlan, agentPlanEdit, recordAgentPlanEdit, type ProposedTodoInput, type AgentPlanEdit } from '../../services/agent/task-write.js';
import { moveTask, moveTaskOnVersion } from '../../services/task/move.js';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentTaskRecord, AgentTaskTodo, AgentMessageRecord } from '../../storage/interface.js';
import { readerFor } from '../../services/classification/reader.js';
import { success, error } from '../../middleware/envelope.js';
import { refuseNotYours, refuseNeedsPermission } from '../../middleware/refusals.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { isOwnerInPerson } from '../../utils/gaii.js';
import { emitChange, emitDelivery } from '../../services/event-bus.js';
import { emitResourceUpdated } from '../../services/resource-events.js';
import { recordTaskStarted } from '../../services/activity-recorder.js';
import { AgentTaskUpdateSchema, AgentTaskRequestChangesSchema } from '../../models/agent-task-schemas.js';
import {
  resolveAutoActivation, autoStartEvent, decideTaskStart, taskWakeId, mayMoveFrom,
} from '../../services/agent/task-rules.js';
import { startWaitingTask } from '../../services/task/start-op.js';
import { removeTask } from '../../services/agents/remove-task.js';
import { resolveTaskFileInputs } from '../../services/task/files.js';
import { requireReadiness } from '../../middleware/readiness-gate.js';
import { startCallerOf, refuseTaskAccess, taskAgentResource, type TaskRouteHelpers } from './helpers.js';
import { taskToActOn } from '../../services/agent/task-access.js';
import { logger } from '../../utils/logger.js';
import { pushAgentMessage } from '../../services/agent/message-push.js';

export function registerTaskLifecycleRoutes(
  router: Router, config: AimeatConfig, storage: Storage, helpers: TaskRouteHelpers,
): void {
  const { resolve, tokenHasScope, canAccessTask, webhookDispatcher } = helpers;

  /* ── PATCH /v1/agents/:name/tasks/:id -- Update task ── */
  router.patch('/v1/agents/:name/tasks/:id', requireAuth(), requireReadiness('standard', config, storage), async (req, res) => {
    const id = req.params.id as string;

    const task = await storage.getAgentTask(id);
    if (!task) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Task not found'));
      return;
    }

    if (!canAccessTask(req, task)) {
      res.status(403).json(refuseNotYours(config, { thing: 'task', action: 'open', listUrl: '/v1/agents' }));
      return;
    }

    const isOwnerSession = isOwnerInPerson(req.auth);

    // Owners can update draft/queued tasks; agents can update queued (propose todos) and active (execute todos)
    if (isOwnerSession && !mayMoveFrom('ownerEdit', task.status)) {
      res.status(409).json(error(config.nodeId, 'INVALID_STATE',
        `Owner can only update draft or queued tasks (current: ${task.status})`));
      return;
    }
    if (!isOwnerSession && !mayMoveFrom('agentEdit', task.status)) {
      res.status(409).json(error(config.nodeId, 'INVALID_STATE',
        `This task is ${task.status}, and an agent can only change one that is waiting, being revised, or under way.`));
      return;
    }

    const parsed = AgentTaskUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')));
      return;
    }

    const body = parsed.data;
    const now = new Date().toISOString();

    // Build partial update object (convert snake_case to camelCase)
    const updates: Partial<AgentTaskRecord> = { updatedAt: now };
    if (body.title !== undefined) updates.title = body.title.trim();
    if (body.description !== undefined) updates.description = body.description.trim();
    if (body.scope !== undefined) updates.scope = body.scope;
    if (body.rules !== undefined) updates.rules = body.rules;
    if (body.verification !== undefined) {
      updates.verification = {
        userExpects: body.verification.user_expects,
        technicalChecks: body.verification.technical_checks,
      };
    }
    if (body.resources !== undefined) {
      // Same create-time rule for attachments: the caller must be able to read what it attaches.
      const fileResult = await resolveTaskFileInputs(storage, config, body.resources.files, {
        gaii: resolve(req), sub: req.auth!.sub, owner: req.auth!.owner as string | undefined, reader: readerFor({ storage, config }, req.auth),
      });
      if ('error' in fileResult) {
        res.status(fileResult.error.status).json(error(config.nodeId, fileResult.error.code, fileResult.error.message));
        return;
      }
      updates.resources = {
        knowledgePackages: body.resources.knowledge_packages,
        memoryKeys: body.resources.memory_keys,
        memoryPrefixes: body.resources.memory_prefixes,
        ...(fileResult.files.length ? { files: fileResult.files } : {}),
      };
    }
    let planEdit: AgentPlanEdit | null = null;
    let sentPlan: AgentTaskTodo[] | null = null;
    if (body.todos !== undefined) {
      const sent: AgentTaskTodo[] = body.todos.map(t => ({
        id: t.id,
        order: t.order,
        title: t.title,
        description: t.description,
        environment: t.environment,
        environmentReason: t.environment_reason,
        verification: t.verification,
        estimateMinutes: t.estimate_minutes,
        status: t.status,
        completedAt: t.completed_at,
        ...(t.effects?.length ? { effects: t.effects } : {}),
      }));
      // The task's agent changes a plan under the rules a proposed plan keeps: the steps already done
      // stay, and a plan that declares an effect holds a task the node started on its own
      // (services/agent/task-write.ts agentPlanEdit). The owner's edit of a waiting task is as sent.
      if (isOwnerSession) updates.todos = sent;
      else sentPlan = sent;
    }

    // Only from the status read (services/task/move.ts): a task that moved meanwhile answers 409. An
    // agent's plan merges into the plan as stored, on its version: a todo tick that lands meanwhile is
    // read again and kept, as two ticks at once are (setTodoStatus).
    const plan = sentPlan;
    const moved = plan
      ? await moveTaskOnVersion(storage, task, [task.status], async (current) => {
        planEdit = await agentPlanEdit(storage, current, plan);
        return { ...updates, todos: planEdit.todos, ...(planEdit.status !== current.status ? { status: planEdit.status } : {}) };
      })
      : await moveTask(storage, task, updates);
    if (!moved.ok) {
      res.status(moved.status).json(error(config.nodeId, moved.code, moved.message));
      return;
    }
    const updated = moved.task;
    if (planEdit) await recordAgentPlanEdit(storage, task, updated, planEdit);

    // Dispatch webhook when owner edits a task (fire-and-forget)
    if (webhookDispatcher && isOwnerSession) {
      const changedFields: string[] = [];
      if (body.title !== undefined) changedFields.push('title');
      if (body.description !== undefined) changedFields.push('description');
      if (body.scope !== undefined) changedFields.push('scope');
      if (body.rules !== undefined) changedFields.push('rules');
      if (body.todos !== undefined) changedFields.push('todos');
      if (body.verification !== undefined) changedFields.push('verification');
      if (body.resources !== undefined) changedFields.push('resources');
      if (changedFields.length > 0) {
        // The task's own agent, never the agent the path names: the task is found by its id, and a
        // whole GAII in the path sent the signed event to another account's agent (F-2617bdc2c3).
        webhookDispatcher.dispatchWebhookEvent(updated.agentGaii, 'task.updated', {
          task_id: updated.id,
          title: updated.title,
          status: updated.status,
          changed_fields: changedFields,
          todo_count: updated.todos?.length ?? 0,
          pending_todo_count: (updated.todos ?? []).filter((t: AgentTaskTodo) => t.status === 'pending').length,
          updated_at: new Date().toISOString(),
        });
      }
    }

    res.json(success(config.nodeId, { task: updated }));
    emitChange('agent-tasks', resolve(req));
    try { emitResourceUpdated(updated.agentGaii, taskAgentResource(updated, 'tasks')); } catch (err) { logger.warn('pending_todo_count: MCP not connected', { error: String(err) }); }
  });

  /* ── DELETE /v1/agents/:name/tasks/:id -- Delete a task + clean its traces ──
   *
   * WHO. As PATCH above: the owner of the task, or the task's own agent at readiness 'standard';
   * never an app grant. It was the owner only until 2026-11-05, when Jouni ruled that
   * the looser of a path's verbs decides (codebase analysis 2026-11-03, decision 13a). And another
   * of the owner's agents holding task:write and agent:write (services/agents/remove-task.ts).
   * Deletable in any state EXCEPT 'active' -- a running task must be
   * cancelled or paused first so we don't orphan a live runner mid-execution.
   * Everything else (draft/queued/revision_requested/paused/stalled/done/failed)
   * can be removed.
   *
   * Trace cleanup (best-effort, after the task + its event log are gone):
   *   - the live-status memory keys the agent wrote under its own namespace
   *     (`agents.<name>.tasks.<id>.*`)
   *   - the owner-written cancel marker (`agents.cancel.task.<id>`) that the
   *     runner daemon scans on every poll
   * The agent's actual deliverable/output memory is intentionally preserved.
   */
  router.delete('/v1/agents/:name/tasks/:id', requireAuth(), requireReadiness('standard', config, storage), async (req, res) => {
    // Who may, the active-task refusal and the trace cleanup are services/agents/remove-task.ts, shared
    // with aimeat_task_delete. Since 2026-11-12 another of the owner's agents holding task:write and
    // agent:write removes a sibling's task too (the person's own AI, on their word).
    const out = await removeTask({ storage, config }, startCallerOf(req.auth!, resolve(req)), req.auth!.owner as string, req.params.id as string);
    if (!out.ok) {
      if (out.code === 'FORBIDDEN') {
        res.status(403).json(refuseNotYours(config, { thing: 'task', action: 'open', listUrl: '/v1/agents' }));
        return;
      }
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, { deleted: true }));
  });

  /* ── POST /v1/agents/:name/tasks/:id/queue -- Release a draft to the agent (draft -> queued) ──
   *
   * THE EXIT DRAFT NEVER HAD. A draft is the owner's "let me look at this before the agent sees
   * it", and until this route there was no way to finish that sentence: PATCH carries no status
   * field, /start refuses anything that is not queued|paused|stalled, and no other route or service
   * moved an existing task to queued. A draft was therefore permanent, and the only thing that kept
   * it from being obvious was that every in-house caller passed status:'queued' at create time.
   *
   * Owner or a same-owner app holding task:write, matching /start: releasing work to an agent is the
   * same authority as starting it, and the agent the task is FOR must not be able to let itself off
   * the leash.
   *
   * A task whose start decision says start (services/agent/task-rules.ts) goes straight to 'active'
   * here, for the same reason it does at create time — the owner has already said this agent (or
   * this task) begins without asking, and making the release path the one exception would mean a
   * released draft sat waiting for a second click that no other route asks for.
   */
  // The scope sits in MIDDLEWARE rather than in the handler, unlike its neighbours. requireScope
  // waves an owner session straight through (owners act for all their agents), so this costs the
  // owner path nothing and refuses an app-grant token that never held `task:write` at the door,
  // before any of the reads below. /start and the rest of this file do the same test by hand and
  // are on the seeded route-scope exemption list because of it; that list may only shrink, so a
  // route added today does not join it.
  router.post('/v1/agents/:name/tasks/:id/queue', requireAuth(), requireScope('task:write'), async (req, res) => {
    const queueRoles = req.auth!.roles;
    const isOwner = isOwnerInPerson(req.auth);
    const isApp = queueRoles.includes('app');
    if (!isOwner && !isApp) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the owner or a granted app can release a draft task'));
      return;
    }

    const id = req.params.id as string;
    const task = await storage.getAgentTask(id);
    if (!task) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Task not found'));
      return;
    }

    const appOwnsTask = isApp && task.ownerGaii === `${req.auth!.owner}@${config.nodeId}`;
    if (!appOwnsTask && !canAccessTask(req, task)) {
      res.status(403).json(refuseNotYours(config, { thing: 'task', action: 'open', listUrl: '/v1/agents' }));
      return;
    }

    if (!mayMoveFrom('queue', task.status)) {
      res.status(409).json(error(config.nodeId, 'INVALID_STATE',
        `Only a draft task can be released to the agent (current: ${task.status})`));
      return;
    }

    const targetAgent = await storage.getAgent(task.agentGaii);
    const decision = decideTaskStart(targetAgent, { policy: task.startPolicy, todos: task.todos });
    const { autoActivated, effectiveStatus } = resolveAutoActivation(decision, 'queued');

    const now = new Date().toISOString();
    const moved = await moveTask(storage, task, {
      status: effectiveStatus,
      lastEventAt: now,
      updatedAt: now,
    });
    if (!moved.ok) {
      res.status(moved.status).json(error(config.nodeId, moved.code, moved.message));
      return;
    }
    const updated = moved.task;

    if (autoActivated) {
      await storage.appendTaskEvent({
        id: randomUUID(), taskId: id, type: 'started',
        ...autoStartEvent(decision), timestamp: now,
      });
      await recordTaskStarted(storage, task.agentGaii);
    }

    res.json(success(config.nodeId, { task: updated, auto_activated: autoActivated }));
    emitChange('agent-tasks', resolve(req));
    try { emitResourceUpdated(task.agentGaii, taskAgentResource(task, 'tasks')); } catch (err) { logger.warn('POST /v1/agents/:name/tasks/:id/queue: MCP not connected', { error: String(err) }); }
    // Only a task that is RUNNABLE wakes the daemon. A plain queued task is waiting for the owner's
    // /start, and pushing it would have the agent pick up work nobody released to it yet.
    if (autoActivated) emitDelivery({ target: task.agentGaii, kind: 'task_assigned', id: taskWakeId(updated!.id, 'active', now), payload: updated });
  });

  /* ── POST /v1/agents/:name/tasks/:id/start -- Start task (queued|paused|stalled -> active) ──
   *
   * The owner in person, a same-owner app grant holding task:write, or (since 2026-10-02) another of
   * the owner's agents holding task:write: the person's own chat AI starting a waiting task on their
   * word. The rules and the wake are services/task/start-op.ts, shared with aimeat_task_start.
   */
  router.post('/v1/agents/:name/tasks/:id/start', requireAuth(), async (req, res) => {
    const startRoles = req.auth!.roles;
    const isOwner = isOwnerInPerson(req.auth);
    const isApp = startRoles.includes('app');
    const isAgent = startRoles.includes('agent') && !isApp;
    if (!isOwner && !isApp && !isAgent) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the owner, a granted app, or another of the owner\'s agents can start tasks'));
      return;
    }
    if ((isApp || isAgent) && !tokenHasScope(req, 'task:write')) {
      res.status(403).json(refuseNeedsPermission(config, { want: 'start work for your agents', scope: 'task:write' }));
      return;
    }

    const out = await startWaitingTask({ storage, config, webhook: webhookDispatcher },
      startCallerOf(req.auth!, resolve(req)), req.auth!.owner as string, req.params.id as string);
    if (!out.ok) {
      if (out.code === 'FORBIDDEN') {
        res.status(403).json(refuseNotYours(config, { thing: 'task', action: 'open', listUrl: '/v1/agents' }));
        return;
      }
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    // The service wrote this start's own trail entry (task.started_by_app); the middleware's line
    // for the same request would only repeat it.
    if (out.appStartNoted) res.locals.trailRecorded = true;
    res.json(success(config.nodeId, { task: out.task }));
  });

  /* ── POST /v1/agents/:name/tasks/:id/propose-todos -- Agent proposes (or re-proposes) a TODO plan ──
   *
   * The merge-aware companion to PATCH /tasks/:id. Use this endpoint instead
   * of raw PATCH when the agent wants to propose todos -- the server handles
   * the queued/revision_requested state machine and preserves the outdated
   * history correctly.
   *
   *  queued (no todos)        -> set todos = body.todos (status pending), no state change*
   *  queued (has pending)     -> replace pending todos with new ones (outdated preserved)*
   *  revision_requested        -> mark all current non-outdated todos as 'outdated',
   *                              APPEND new todos with status 'pending', flip task
   *                              status back to 'queued' so the owner can /start
   *                              (or /request-changes again).
   *  active (no live plan)     -> set todos = body.todos (status pending), stays active.
   *                              Auto-activated tasks (task-runner create, the Hello
   *                              Integration test task) are born 'active' with zero todos;
   *                              the agent's FIRST proposal must not 409 -- there is no
   *                              mid-execution plan to protect yet.
   *  active (has live plan)    -> 409 (mid-execution re-proposal goes through PATCH)
   *  anything else             -> 409
   *
   *  *task-runner auto-approval: when the target agent's mode is 'task-runner', a proposal
   *   on a plain 'queued' task also flips it to 'active' (started event + task_assigned
   *   push, same as create-time auto-activation) -- the owner pre-authorized this agent to
   *   start work without per-task gating, and a queued task that predates the mode switch
   *   (e.g. the registration-time onboarding test task) must not wait for a manual click.
   *   Revision cycles still return to 'queued': the owner explicitly asked to review.
   *
   * Owner can also call this endpoint (useful for owner-driven planning), but
   * the typical caller is the agent via aimeat_task_propose_todos MCP tool.
   */
  router.post('/v1/agents/:name/tasks/:id/propose-todos', requireAuth(), async (req, res) => {
    const id = req.params.id as string;

    // The read and who may act on it are services/agent/task-access.ts, which aimeat_task_propose_todos asks too.
    const found = await taskToActOn({ storage, config }, req.auth!, id);
    if (!found.ok) {
      refuseTaskAccess(res, config, found.code);
      return;
    }
    const task = found.task;
    // The whole acceptance — the live-plan guard, the preserved history, the renumbering, the status
    // move and the auto-activation tail — is services/agent/task-write.ts, because it belongs to
    // ACCEPTING A PLAN rather than to this door. aimeat_task_propose_todos wrote its own copy.
    const proposeBody = req.body as { todos?: ProposedTodoInput[] };
    const result = await applyProposedPlan(
      { storage, config, webhook: webhookDispatcher }, task, proposeBody?.todos, resolve(req),
    );
    if (!result.ok) {
      res.status(result.status).json(error(config.nodeId, result.code, result.message));
      return;
    }
    try { emitResourceUpdated(task.agentGaii, taskAgentResource(task, 'tasks')); } catch (err) { logger.warn('POST /v1/agents/:name/tasks/:id/propose-todos: MCP not connected', { error: String(err) }); }

    res.json(success(config.nodeId, { task: result.task }));
  });

  /* ── POST /v1/agents/:name/tasks/:id/request-changes -- Owner asks agent to revise the proposed TODOs ──
   *
   * Owner-only. Allowed only when the task is 'queued' AND has at least one
   * pending todo (i.e. the agent has already proposed something to revise).
   * The endpoint marks all non-outdated todos as 'outdated', flips the task
   * status to 'revision_requested', appends a 'revision_requested' task event
   * carrying the owner's free-text message, and pushes a linked inbound agent
   * message so the agent's inbox surfaces the request. The agent then calls
   * aimeat_task_propose_todos (or POST /propose-todos) with the revised plan;
   * that endpoint flips the task back to 'queued' for owner review.
   */
  router.post('/v1/agents/:name/tasks/:id/request-changes', requireAuth(), async (req, res) => {
    // The owner in person only: isOwnerInPerson (utils/gaii.ts), the same test /start uses. An agent
    // does not ask for changes to its own proposed plan; the owner reviews it. An agent's token carries
    // the agent role and never the owner's (a role is granted, never inherited at mint time), so this
    // refuses every agent, and the connector, which always calls with the agent's identity, offers no
    // tool for it (feature-list audit #79, Jouni 2026-10-14).
    if (!isOwnerInPerson(req.auth)) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the owner can request changes on a task'));
      return;
    }

    const id = req.params.id as string;

    const task = await storage.getAgentTask(id);
    if (!task) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Task not found'));
      return;
    }
    if (!canAccessTask(req, task)) {
      res.status(403).json(refuseNotYours(config, { thing: 'task', action: 'open', listUrl: '/v1/agents' }));
      return;
    }

    if (!mayMoveFrom('requestChanges', task.status)) {
      res.status(409).json(error(config.nodeId, 'INVALID_STATE',
        `Changes can only be requested on queued tasks (current: ${task.status})`));
      return;
    }
    const activeTodos = (task.todos ?? []).filter(t => t.status !== 'outdated');
    if (activeTodos.length === 0) {
      res.status(409).json(error(config.nodeId, 'INVALID_STATE',
        'Cannot request changes on a task with no proposed todos yet -- wait for the agent to propose a plan first'));
      return;
    }

    const parsed = AgentTaskRequestChangesSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')));
      return;
    }
    const { message } = parsed.data;

    const now = new Date().toISOString();
    const retiredCount = activeTodos.length;
    const newTodos = (task.todos ?? []).map(t => t.status === 'outdated' ? t : { ...t, status: 'outdated' as const });

    const moved = await moveTask(storage, task, {
      status: 'revision_requested',
      todos: newTodos,
      lastEventAt: now,
      updatedAt: now,
    });
    if (!moved.ok) {
      res.status(moved.status).json(error(config.nodeId, moved.code, moved.message));
      return;
    }
    const updated = moved.task;

    await storage.appendTaskEvent({
      id: randomUUID(),
      taskId: id,
      type: 'revision_requested',
      message,
      details: { outdated_count: retiredCount },
      timestamp: now,
    });

    // Push the change request to the agent's inbox as a linked message so the
    // agent can pick it up without separately polling task events. Owner is
    // the sender; direction='inbound' (user -> agent); status='pending' so
    // the agent sees it in /messages/inbox until processed.
    const messageRecord: AgentMessageRecord = {
      id: randomUUID(),
      agentGaii: task.agentGaii,
      threadId: randomUUID(),
      direction: 'inbound',
      senderGaii: `${req.auth!.owner}@${config.nodeId}`,
      content: message,
      status: 'pending',
      linkedTaskId: id,
      createdAt: now,
    };
    await storage.createMessage(messageRecord);
    // The agent's connector wakes on it now, as on any inbound message (services/agent/message-push.ts).
    pushAgentMessage(messageRecord);

    if (webhookDispatcher) {
      webhookDispatcher.dispatchWebhookEvent(task.agentGaii, 'task.updated', {
        task_id: task.id,
        title: task.title,
        status: 'revision_requested',
        changed_fields: ['status', 'todos'],
        todo_count: newTodos.length,
        pending_todo_count: 0,
        updated_at: now,
      });
      webhookDispatcher.dispatchWebhookEvent(task.agentGaii, 'message.inbound', {
        message_id: messageRecord.id,
        thread_id: messageRecord.threadId,
        linked_task_id: id,
        preview: message.substring(0, 200),
        has_proposed_task: false,
        created_at: now,
      });
    }
    try { emitResourceUpdated(task.agentGaii, taskAgentResource(task, 'tasks')); } catch (err) { logger.warn('newTodos: MCP not connected', { error: String(err) }); }
    try { emitResourceUpdated(task.agentGaii, taskAgentResource(task, 'messages')); } catch (err) { logger.warn('newTodos: MCP not connected', { error: String(err) }); }

    res.json(success(config.nodeId, { task: updated, message: messageRecord }));
    emitChange('agent-tasks', resolve(req));
    emitChange('agent-messages', resolve(req));
  });

  /* ── POST /v1/agents/:name/tasks/:id/pause -- Pause task (active -> paused) ── */
  router.post('/v1/agents/:name/tasks/:id/pause', requireAuth(), async (req, res) => {
    // Owner-only: agents cannot pause tasks
    if (!isOwnerInPerson(req.auth)) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the owner can pause tasks'));
      return;
    }

    const id = req.params.id as string;

    const task = await storage.getAgentTask(id);
    if (!task) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Task not found'));
      return;
    }

    if (!canAccessTask(req, task)) {
      res.status(403).json(refuseNotYours(config, { thing: 'task', action: 'open', listUrl: '/v1/agents' }));
      return;
    }

    if (!mayMoveFrom('pause', task.status)) {
      res.status(409).json(error(config.nodeId, 'INVALID_STATE',
        `Only active tasks can be paused (current: ${task.status})`));
      return;
    }

    const now = new Date().toISOString();
    const moved = await moveTask(storage, task, {
      status: 'paused',
      lastEventAt: now,
      updatedAt: now,
    });
    if (!moved.ok) {
      res.status(moved.status).json(error(config.nodeId, moved.code, moved.message));
      return;
    }
    const updated = moved.task;

    await storage.appendTaskEvent({
      id: randomUUID(),
      taskId: id,
      type: 'message',
      message: 'Task paused by owner',
      timestamp: now,
    });

    // Push: webhook + MCP notification (parallel, fire-and-forget)
    if (webhookDispatcher) {
      webhookDispatcher.dispatchWebhookEvent(task.agentGaii, 'task.paused', {
        task_id: task.id,
        title: task.title,
        status: 'paused',
        paused_at: now,
      });
    }
    try { emitResourceUpdated(task.agentGaii, taskAgentResource(task, 'tasks')); } catch (err) { logger.warn('POST /v1/agents/:name/tasks/:id/pause: MCP not connected', { error: String(err) }); }

    res.json(success(config.nodeId, { task: updated }));
    emitChange('agent-tasks', resolve(req));
  });
}
