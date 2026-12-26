/**
 * @file src/routes/agent-tasks/completion.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent-task completion + review routes (event, complete, fail, rate, triage, todos, events, deliverables). Extracted from agent-tasks.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-26 — A task of an account the caller has no relation to reads as missing (consumer accounts phase 3).
 *   2026-12-26 — A page number or size that is no number answers 400 with its name (security review, decision U3-9).
 *   2026-12-16 — POST …/rate asks services/agent/task-access.ts mayRateTask: an app grant or an
 *     ecosystem app of the owner is refused 403, as the agent-tasks.ts header said; the owner in person
 *     and the owner's other agents rate as before (security review portion 20, F-97c8086f67).
 *   2026-12-16 — GET …/events reads through services/agent/task-access.ts taskToRead, as the task detail
 *     does: a stopped agent's own read of its queued task answers 409 AGENT_STOPPED (security review
 *     portion 19, coherence C5).
 *   v1.9.0 — 2026-12-08 — POST …/complete takes `cost_usd`, what the agent reports the work cost (400 INVALID_INPUT when
 *     it is no number from 0 to 1 000 000); kept as reported, never counted toward a workflow's maxCostUsd (landing L4b).
 *   v1.8.0 — 2026-12-08 — POST …/complete takes `model` and `provider`, the model the agent reports it ran on
 *     (workflow pipelines plan, landing L2).
 *   v1.7.1 — 2026-11-13 — event, complete, fail, decline and the todo PATCH read their task through
 *     services/agent/task-access.ts taskToActOn, the read and the gate the task tools call
 *     (structure programme 2026-11, unit 2b).
 *   v1.7.0 — 2026-10-08 — POST …/complete takes ai_provenance and ai_provenance_id, as
 *     aimeat_task_complete does, with the session's scopes: 400 INVALID_PROVENANCE for a malformed
 *     block, 403 SCOPE_DENIED for a declaration the caller may not make (the task stays where it
 *     was), and the answer names the record (aiprov D5).
 *   v1.6.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.6.0 — 2026-10-04 — POST …/decline: the agent refuses the request with its reason, and the task
 *     ends as 'declined' rather than 'failed'.
 *   v1.5.0 — 2026-08-14 — /complete and /fail are now nothing but the door: the state gate, the
 *     records and the tail all live in services/agent-task-fanout.ts, which aimeat_task_complete and
 *     aimeat_task_fail call as well. One behaviour change reaches this side of the pair: an AGENT
 *     completing over REST now gets the provenance stamp it has always got over MCP. A human owner
 *     is untouched, because the stamp is decided by the writing principal rather than by the door.
 *   v1.4.0 — 2026-08-12 — /complete answers after the fan-out rather than before it. The response
 *     used to overtake the agent's own counters, so a caller reading them back saw the pre-completion
 *     numbers on Postgres and the post-completion ones on SQLite.
 *   v1.3.0 — 2026-08-11 — The event append and the single-todo update move to
 *     services/agent-task-write.ts. The event write is unchanged here; the todo update now bumps
 *     lastEventAt and appends the matching todo_completed / todo_failed event, which this door never
 *     did — a task worked through PATCH /todos/:todoId filled its plan in with nothing in its history
 *     to say when, and the stall detector counted a visibly working agent as gone quiet.
 *   v1.2.0 — 2026-08-11 — The completion and failure tails move to services/agent-task-fanout.ts,
 *     so the MCP door gets them too. Behaviour here is unchanged.
 *   v1.1.0 — 2026-08-09 — /complete reclaims the runner's live-progress record (reclaimTaskLiveTrace).
 *     991 such keys had accumulated on aimeat.io, one per finished task, none ever removed. /fail
 *     deliberately keeps its record: on a failure that is the diagnosis.
 *   Task metadata limit 4 096 → 200 000 bytes — 2026-07-30 — metadata is JSON and 4 KB truncated real payloads.
 *   v1.0.0 — 2026-07-13 — Extracted from agent-tasks.ts (max-file-lines)
 */

import type { Router } from 'express';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentTaskRecord, AgentTaskRating, RaterType } from '../../storage/interface.js';
import { RATING_CONTEXTS_REQUIRING_GROUNDING } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { numberQuery, wholeQuery } from '../../middleware/single-query.js';
import { refuseNotYours } from '../../middleware/refusals.js';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { isOwnerInPerson } from '../../utils/gaii.js';
import { emitChange } from '../../services/event-bus.js';
import { logger } from '../../utils/logger.js';
import { completeTask, failTask, declineTask, reportedCost, REPORTED_COST_MAX_USD } from '../../services/agent/task-fanout.js';
import { recomputeAndCacheStatistics } from '../../services/agent/statistics.js';
import { recordTaskEvent, setTodoStatus } from '../../services/agent/task-write.js';
import { AgentTaskRateSchema, AgentTaskTriageSchema } from '../../models/agent-task-schemas.js';
import { requireReadiness } from '../../middleware/readiness-gate.js';
import { parseDeclaredProvenanceInput } from '../../services/ai/provenance-input.js';
import { loadServedProvenance, provenanceItemBlock } from '../../services/ai/provenance-marks.js';
import type { TaskRouteHelpers } from './helpers.js';
import { refuseTaskAccess } from './helpers.js';
import { knownTask } from '../../services/known/task.js';
import { taskToActOn, taskToRead, mayRateTask } from '../../services/agent/task-access.js';

export function registerTaskCompletionRoutes(
  router: Router, config: AimeatConfig, storage: Storage, helpers: TaskRouteHelpers,
): void {
  const { resolve } = helpers;

  /* ── POST /v1/agents/:name/tasks/:id/event -- Append event ── */
  router.post('/v1/agents/:name/tasks/:id/event', requireAuth(), requireReadiness('standard', config, storage), async (req, res) => {
    const id = req.params.id as string;

    // The read and who may act on it are services/agent/task-access.ts, which the task tool asks too.
    const found = await taskToActOn({ storage, config }, req.auth!, id);
    if (!found.ok) {
      refuseTaskAccess(res, config, found.code);
      return;
    }
    const task = found.task;

    // The stalled auto-resume, the state gate, the event and the telemetry roll-up are
    // services/agent/task-write.ts, because they belong to APPENDING AN EVENT rather than to this
    // door. aimeat_task_event wrote its own, and its telemetry OVERWROTE the task totals with the
    // last event's numbers instead of accumulating them.
    const result = await recordTaskEvent({ storage, config }, task, req.body, resolve(req));
    if (!result.ok) {
      res.status(result.status).json(error(config.nodeId, result.code, result.message));
      return;
    }

    res.status(201).json(success(config.nodeId, { event: result.event }));
  });

  /* ── POST /v1/agents/:name/tasks/:id/complete -- Complete task (active -> done) ── */
  router.post('/v1/agents/:name/tasks/:id/complete', requireAuth(), requireReadiness('standard', config, storage), async (req, res) => {
    const id = req.params.id as string;

    // The read and who may act on it are services/agent/task-access.ts, which the task tool asks too.
    const found = await taskToActOn({ storage, config }, req.auth!, id);
    if (!found.ok) {
      refuseTaskAccess(res, config, found.code);
      return;
    }
    const task = found.task;

    // The whole completion is services/agent/task-fanout.ts, because it belongs to COMPLETING rather
    // than to this door: which states may complete (active AND stalled, so an agent that came back
    // after a stall still gets to hand its work in), the record, the provenance stamp on the message
    // the owner reads, the 'completed' event, and the eight things a completion sets off: the
    // workflow run advances, the open item behind it closes, the agent's counters move, the runner's
    // live-trace key is reclaimed, the automation report is sent and its advisory outbox drained, and
    // a public deliverable reaches the feed.
    //
    // The door answers AFTER all of it. Only the agent's counters are awaited inside the fan-out; the
    // slow steps stay fire-and-forget. Answering first made those counters a race against whatever
    // the caller does next, and the next thing is always a read: the Activity tab reloads on the
    // change event, and an agent that just finished asks for its own /capabilities. On SQLite the
    // counter write landed inside the same tick and the race was invisible; on Postgres every query
    // is a round trip, the read arrived first and activityStats came back null for a task the caller
    // had been told was done.
    // How the completion message was made, as aimeat_task_complete takes it (aiprov D5).
    const declared = parseDeclaredProvenanceInput(req.body?.ai_provenance);
    if (!declared.ok) {
      res.status(400).json(error(config.nodeId, 'INVALID_PROVENANCE',
        'The ai_provenance block does not validate.', undefined, { violations: declared.violations }));
      return;
    }
    // What the agent says the work cost: a number of US dollars, refused before anything is written when it is not one.
    const cost = req.body?.cost_usd;
    if (cost !== undefined && reportedCost(cost) === undefined) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `cost_usd is what the work cost in US dollars, a number from 0 to ${REPORTED_COST_MAX_USD}`));
      return;
    }
    const done = await completeTask({ storage, config }, task, {
      message: typeof req.body?.message === 'string' ? req.body.message : undefined,
      // The memory key, under the agent's namespace, where the deliverable was published. Lets the
      // owner UI link straight to the output, and puts a PUBLIC deliverable on the activity feed.
      deliverableKey: typeof req.body?.deliverable_key === 'string' ? req.body.deliverable_key : undefined,
      declaredProvenance: declared.declared,
      ...(typeof req.body?.ai_provenance_id === 'string' ? { declaredProvenanceId: req.body.ai_provenance_id } : {}),
      scopes: req.auth!.scopes ?? [],
      pipeline: 'rest.task_complete',
      // The model the agent ran on, as it reports it; a workflow run's log records it for the step.
      ...(typeof req.body?.model === 'string' ? { model: req.body.model } : {}),
      ...(typeof req.body?.provider === 'string' ? { provider: req.body.provider } : {}),
      ...(cost !== undefined ? { costUsd: cost as number } : {}),
    }, resolve(req));
    if (!done.ok) {
      res.status(done.status).json(error(config.nodeId, done.code, done.message));
      return;
    }

    res.json(success(config.nodeId, {
      task: done.task,
      // The record the completion message carries, named in the answer: the writer's own.
      ...(done.aiProvenanceId ? {
        ai_provenance_id: done.aiProvenanceId,
        ...provenanceItemBlock(await loadServedProvenance(storage, config, done.aiProvenanceId, { full: true })),
      } : {}),
    }));
  });

  /* ── POST /v1/agents/:name/tasks/:id/fail -- Fail task (active -> failed) ── */
  router.post('/v1/agents/:name/tasks/:id/fail', requireAuth(), async (req, res) => {
    const id = req.params.id as string;

    // The read and who may act on it are services/agent/task-access.ts, which the task tool asks too.
    const found = await taskToActOn({ storage, config }, req.auth!, id);
    if (!found.ok) {
      refuseTaskAccess(res, config, found.code);
      return;
    }
    const task = found.task;

    const message = typeof req.body?.message === 'string' ? req.body.message : 'Task failed';
    // services/agent/task-fanout.ts, which aimeat_task_fail calls for the same transition. The state
    // gate that used to stand here as well (active or stalled, because an agent that cannot recover
    // still gets to say so rather than leaving the task stalled forever) was a second copy of
    // FAILABLE_STATES, the shape this whole pass exists to remove. failTask answers with the same 409.
    const failed = await failTask({ storage, config }, task, message, resolve(req));
    if (!failed.ok) {
      res.status(failed.status).json(error(config.nodeId, failed.code, failed.message));
      return;
    }
    res.json(success(config.nodeId, { task: failed.task }));
  });

  /* ── POST /v1/agents/:name/tasks/:id/decline -- The agent refuses the request, with its reason ──
   *
   * A refusal is a correct answer, so it does not end as 'failed': the task goes to 'declined', the
   * reason is the 'declined' event's message, and no failure counter moves (services/agent/task-fanout.ts
   * declineTask, which aimeat_task_decline calls too). `reason` is required.
   */
  router.post('/v1/agents/:name/tasks/:id/decline', requireAuth(), async (req, res) => {
    const id = req.params.id as string;

    // The read and who may act on it are services/agent/task-access.ts, which the task tool asks too.
    const found = await taskToActOn({ storage, config }, req.auth!, id);
    if (!found.ok) {
      refuseTaskAccess(res, config, found.code);
      return;
    }
    const task = found.task;

    const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
    const declined = await declineTask({ storage, config }, task, reason, resolve(req));
    if (!declined.ok) {
      res.status(declined.status).json(error(config.nodeId, declined.code, declined.message));
      return;
    }
    res.json(success(config.nodeId, { task: declined.task }));
  });

  /* ── POST /v1/agents/:name/tasks/:id/rate -- Review a completed task's deliverable ──
   *
   * The Quality tab's core write. Attaches a per-context star rating (1–5) to a
   * DONE task. Authorization: the task's owner (human) OR a SAME-OWNER agent
   * (e.g. the parent orchestrator that delegated the work). An agent may not
   * rate its OWN deliverable (no self-rating).
   *
   * Source-grounding hard gate: for the factual family
   * (factual/research/code/summarization) an AGENT rater must set
   * source_grounded=true — otherwise the stars measure showiness, not
   * faithfulness (POC-proven). Human owners are exempt; `creative` accepts an
   * output-alone craft rating.
   */
  router.post('/v1/agents/:name/tasks/:id/rate', requireAuth(), requireScope('task:write'), async (req, res) => {
    const id = req.params.id as string;

    const task = await knownTask(storage, config.nodeId, { principal: resolve(req), owner: req.auth!.owner, auth: req.auth }, id);
    if (!task) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Task not found'));
      return;
    }

    // Authorize (services/agent/task-access.ts mayRateTask): the owner in person, or an agent of the
    // same owner. An app grant or an ecosystem app passed the owner-name test and replaced the owner's
    // own rating (F-97c8086f67). No self-rating: an agent cannot rate the deliverable it produced.
    const isOwnerSession = isOwnerInPerson(req.auth);
    const rateRule = mayRateTask(req.auth!, task, config.nodeId);
    if (!rateRule.ok && rateRule.code === 'NOT_YOURS') {
      res.status(403).json(refuseNotYours(config, { thing: 'task', action: 'open', listUrl: '/v1/agents' }));
      return;
    }
    if (!rateRule.ok) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN',
        'An agent cannot rate its own deliverable'));
      return;
    }

    if (task.status !== 'done') {
      res.status(409).json(error(config.nodeId, 'INVALID_STATE',
        `Only completed (done) tasks can be rated (current: ${task.status})`));
      return;
    }

    const parsed = AgentTaskRateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')));
      return;
    }
    const { stars, context, comment, source_grounded, unsupported, evaluated_model, metadata } = parsed.data;

    // Cap the free-form metadata so it can't be used to bloat the rating blob.
    if (metadata && JSON.stringify(metadata).length > 200_000) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'metadata too large (max 200000 bytes serialized)'));
      return;
    }

    // Source-grounding hard gate (factual family + agent rater must be grounded).
    if (RATING_CONTEXTS_REQUIRING_GROUNDING.has(context) && !isOwnerSession && !source_grounded) {
      res.status(422).json(error(config.nodeId, 'GROUNDING_REQUIRED',
        `Ratings in context '${context}' must be source-grounded (checked against inputs/sources). ` +
        `Set source_grounded=true, or have a human owner rate it.`));
      return;
    }

    const raterType: RaterType = isOwnerSession
      ? 'human-owner'
      : (source_grounded ? 'source-grounded-agent' : 'agent');

    const now = new Date().toISOString();
    const rating: AgentTaskRating = {
      stars,
      context,
      ...(comment ? { comment } : {}),
      ratedBy: resolve(req),
      raterType,
      sourceGrounded: source_grounded,
      ...(typeof unsupported === 'number' ? { unsupported } : {}),
      ...(evaluated_model ? { evaluatedModel: evaluated_model } : {}),
      ...(metadata ? { metadata } : {}),
      ratedAt: now,
    };

    const updated = await storage.updateAgentTask(id, { rating, updatedAt: now });

    await storage.appendTaskEvent({
      id: randomUUID(),
      taskId: id,
      type: 'rating',
      message: `Rated ${stars}★ (${context})`,
      details: { stars, context, raterType, sourceGrounded: source_grounded },
      timestamp: now,
    });

    // Refresh the public statistics cache. Best-effort: a failure here must not
    // fail the rating write — the rollup is recomputable on demand anyway.
    recomputeAndCacheStatistics(storage, task.agentGaii, config.nodeId).catch(err => { logger.warn('POST /v1/agents/:name/tasks/:id/rate: continuing after a suppressed failure', { error: String(err) }); });

    res.json(success(config.nodeId, { task: updated }));
    emitChange('agent-tasks', resolve(req));
  });

  /* ── PATCH /v1/agents/:name/tasks/:id/triage -- Move a task between Tasks-tab buckets ──
   *
   * Owner-only. body { triage: 'kept' | 'archived' | null }. 'kept' -> Keep tab
   * (never auto-archived), 'archived' -> Archive tab, null -> back to default
   * (Recent / auto-archive). Bumps updatedAt so a restored (null) task gets a
   * fresh Recent window instead of immediately re-archiving by age.
   */
  router.patch('/v1/agents/:name/tasks/:id/triage', requireAuth(), requireRole('owner'), async (req, res) => {
    const id = req.params.id as string;

    const task = await knownTask(storage, config.nodeId, { principal: resolve(req), owner: req.auth!.owner, auth: req.auth }, id);
    if (!task) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Task not found'));
      return;
    }
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
    if (task.ownerGaii !== ownerGhii) {
      res.status(403).json(refuseNotYours(config, { thing: 'task', action: 'open', listUrl: '/v1/agents' }));
      return;
    }

    const parsed = AgentTaskTriageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')));
      return;
    }
    const { triage } = parsed.data;
    const now = new Date().toISOString();

    const updated = await storage.updateAgentTask(id, { triage: triage ?? undefined, updatedAt: now });
    await storage.appendTaskEvent({
      id: randomUUID(),
      taskId: id,
      type: 'message',
      message: `Triage: ${triage ?? 'recent'}`,
      details: { triage },
      timestamp: now,
    });

    res.json(success(config.nodeId, { task: updated }));
    emitChange('agent-tasks', resolve(req));
  });

  /* ── PATCH /v1/agents/:name/tasks/:id/todos/:todoId -- Update individual todo ── */
  router.patch('/v1/agents/:name/tasks/:id/todos/:todoId', requireAuth(), async (req, res) => {
    const id = req.params.id as string;
    const todoId = req.params.todoId as string;

    // The read and who may act on it are services/agent/task-access.ts, which the task tool asks too.
    const found = await taskToActOn({ storage, config }, req.auth!, id);
    if (!found.ok) {
      refuseTaskAccess(res, config, found.code);
      return;
    }
    const task = found.task;

    // The auto-resume, the state gate, the todo write and its event are services/agent/task-write.ts.
    // aimeat_task_todo wrote its own, and that copy carried two things this one did not: the
    // lastEventAt bump that keeps the stall detector off a visibly working agent, and the
    // todo_completed / todo_failed event the task history is read from.
    const result = await setTodoStatus({ storage, config }, task, todoId, req.body, resolve(req));
    if (!result.ok) {
      res.status(result.status).json(error(config.nodeId, result.code, result.message));
      return;
    }
    if (!result.task) {
      res.status(500).json(error(config.nodeId, 'UPDATE_FAILED', 'Failed to update todo'));
      return;
    }

    res.json(success(config.nodeId, { task: result.task, todo: result.todo }));
  });

  /* ── GET /v1/agents/:name/tasks/:id/events -- List task events ── */
  router.get('/v1/agents/:name/tasks/:id/events', requireAuth(), numberQuery(config.nodeId, 'page', 'per_page'), async (req, res) => {
    const id = req.params.id as string;

    // The read the task detail asks (services/agent/task-access.ts taskToRead).
    const found = await taskToRead({ storage, config }, req.auth!, id);
    if (!found.ok) {
      if (found.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Task not found'));
      else if (found.code === 'NOT_YOURS') res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      else res.status(found.status).json(error(config.nodeId, found.code, found.message));
      return;
    }

    const page = Math.max(1, wholeQuery(req.query.page, 1));
    const perPage = Math.min(100, Math.max(1, wholeQuery(req.query.per_page, 20)));

    const result = await storage.listTaskEvents(id, { page, perPage });

    res.json(success(config.nodeId, {
      events: result.events,
      total: result.total,
      page,
      per_page: perPage,
    }));
  });

  /* ── GET /v1/deliverables — the Offers "Inbox": everything that came back, across ALL agents ──
   * Owner aggregate of non-draft tasks (queued/active/done/failed/…), newest first, with provenance
   * (agent, status, timestamps), the deliverable key, the verification expectation, and any existing
   * rating. The follow-up half of the Offers surface — check + rate without clicking through agents.
   * Failures are included AS failures (status='failed'); rate the deliverable via the locked
   * POST /v1/agents/:name/tasks/:id/rate. */
  router.get('/v1/deliverables', requireAuth(), requireRole('owner'), async (req, res) => {
    const owner = resolve(req);
    const all: AgentTaskRecord[] = [];
    for (let p = 1; p <= 10; p++) {
      const r = await storage.listAgentTasksByOwner(owner, { page: p, perPage: 200 });
      all.push(...r.tasks);
      if (r.tasks.length < 200) break;
    }
    const deliverables = all
      .filter(t => t.status !== 'draft')
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .slice(0, 100)
      .map(t => ({
        task_id: t.id,
        agent: t.agentGaii.split('#')[0],
        agent_gaii: t.agentGaii,   // full GAII so the Inbox can read the agent's memory namespace
        title: t.title,
        status: t.status,
        completed_at: t.completedAt ?? null,
        updated_at: t.updatedAt,
        deliverable_key: t.deliverableKey ?? null,
        // The offer this run came from (the Ask flow stamps scope.offer_id), so an Offers card can
        // pin its OWN run history by filtering this aggregate. null for non-offer tasks.
        offer_id: t.scope?.find(s => s.name === 'offer_id')?.value ?? null,
        verification: t.verification?.userExpects ?? null,
        rating: t.rating ?? null,
      }));
    res.json(success(config.nodeId, { deliverables, total: deliverables.length }));
  });
}
