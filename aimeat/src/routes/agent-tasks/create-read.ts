/**
 * @file src/routes/agent-tasks/create-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent-task create + read routes (POST create, GET list, GET detail). Extracted from agent-tasks.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-26 — A query parameter given twice, or a number that is none, answers 400 with its name
 *     (security review, decision U3-9).
 *   2026-12-16 — GET /v1/agents/:name/tasks with a bucket, search or time filter reads at most
 *     TASK_LIST_SCAN_CAP tasks, the newest first, and says `scan_capped` when it stopped there
 *     (F-ca09224cdb). A deduplicated create answers the whole existing task only to a caller that may
 *     read it (mayReadTask, F-139801b64a). Security review portion 20.
 *   2026-12-16 — GET /v1/agents/:name/tasks/:id reads through task-access.ts taskToRead: a stopped
 *     agent's own read of its queued task answers 409 AGENT_STOPPED; the list asks own-work-reads.ts
 *     ownReadHeld (security review portion 19, coherence C5).
 *   2026-12-15 — A stopped agent's own status poll reads services/agent/own-work-reads.ts, the rule
 *     aimeat_task_list reads too (portion 15 coherence C3). No change in behaviour.
 *   2026-12-14 — GET /v1/agents/:name/tasks answers 404 NOT_FOUND to a sibling agent that does not exist,
 *     as aimeat_task_list does; it answered an empty list.
 *   v1.10.0 — 2026-11-21 — POST /v1/agents/:name/tasks answers `ignored_fields`: the body's fields a
 *     task does not take, which the parse dropped without a word.
 *   v1.9.2 — 2026-11-14 — A sibling agent's read of the list is fenced by ownerCoordinate(), the
 *     owner GHII behind the resolved identity, instead of the raw token subject (Semgrep
 *     owner-data-must-resolve-identity, code scanning 1792-1793). Same value for an agent token.
 *   v1.9.1 — 2026-11-13 — POST /v1/agents/:name/tasks reads the agent and decides who may give it work
 *     in services/agent/task-access.ts taskCreateTarget, which aimeat_task_create calls too; every
 *     refusal keeps its status and body (structure programme 2026-11, unit 2b).
 *   v1.9.0 — 2026-11-12 — GET /v1/agents/:name/tasks admits another of the owner's agents holding
 *     task:read and agent:write (mayManageSiblingTasks), which is what aimeat_task_list's
 *     target_agent_name reads (wish-the-owner-s-ai-can-remove-an-agent-end-its-task-and-delete-a).
 *   v1.8.1 — 2026-10-16 — POST and GET /v1/agents/:name/tasks refuse an owner in person whose path names
 *     another account's agent by its whole GAII (mayActOnAgent); owner B could queue a task on A's
 *     agent and read its task list (QA audit S2-03, the class of S2-01).
 *   v1.8.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): task:write on POST /v1/agents/:name/tasks, except for an agent queueing work for itself (the self rule, auth/self-or-scope.ts; the permission text says it creates its own tasks without the word). Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.7.1 — 2026-10-11 — The list reads storage with the resolved agent identity on both branches; an
 *     agent must be that identity (Semgrep owner-data-must-resolve-identity, code scanning 1728-1729).
 *   v1.7.0 — 2026-10-11 — A stopped agent's own task list carries no queued task and says `agent_stopped`,
 *     so a runtime that plans what it lists is handed nothing to plan (services/agent-stop-rules.ts).
 *   v1.6.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.6.0 — 2026-10-04 — The task list gives a declined task its `outcome`, so the agent's reason shows
 *     without opening the task.
 *   v1.5.0 — 2026-10-02 — `start` on create, allowed as 'automatic' only to a caller who may loosen
 *     the agent's start (mayLoosenStart); the answer carries `start`: does it run now or wait, and
 *     why, in a sentence the person's AI can read out.
 *   v1.4.0 — 2026-09-29 — Attachments resolve with the caller's classification reader (TARGET-082).
 *   v1.3.0 — 2026-08-11 — The create WRITE moves to services/agent-task-write.ts, so aimeat_task_create
 *     stops building its own record. Behaviour here is unchanged; the tool gains this route's input
 *     caps, its unique-index race backstop and its `task_assigned` wake.
 *   v1.0.0 — 2026-07-13 — Extracted from agent-tasks.ts (max-file-lines)
 *   v1.2.0 — 2026-07-31 — One live commission per (agent, fingerprint): an identical open task wins
 *     instead of a second agent run being queued (200 + `deduplicated`), with the unique index as the
 *     race backstop. `idempotency_key` / Idempotency-Key names the job; `allow_duplicate` opts out.
 *   v1.1.0 — 2026-07-26 — resources.files: a task can be created WITH file attachments (checked against
 *     the creator's own read access, mime/size taken from the stored file), and the detail read returns
 *     each one as a presigned handle authorized for the reader. Before this, handing an agent a PDF
 *     meant sending a DM — the task, which is what file-shaped work actually is, could not carry it.
 */

import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentTaskRecord } from '../../storage/interface.js';
import { readerFor } from '../../services/classification/reader.js';
import { success, error } from '../../middleware/envelope.js';
import { numberQuery, singleQuery, wholeQuery } from '../../middleware/single-query.js';
import { refuseNotYours, refuseNeedsPermission } from '../../middleware/refusals.js';
import { requireAuth, agentNotFoundResponse } from '../../auth/middleware.js';
import { isOwnerInPerson, mayActOnAgent, ownerCoordinate, resolveIdentity } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { emitResourceUpdated } from '../../services/resource-events.js';
import { createTask } from '../../services/agent/task-write.js';
import { mayLoosenStart, mayManageSiblingTasks } from '../../services/agent/task-rules.js';
import { startAnswer } from '../../services/task/start-notice.js';
import { taskWithFileHandles } from '../../services/task/files.js';
import { taskOutcome } from '../../services/task/outcome.js';
import { startCallerOf, type TaskRouteHelpers } from './helpers.js';
import { respondDeduplicated } from './dedupe.js';
import { ownTaskPageWhileStopped, ownReadHeld } from '../../services/agent/own-work-reads.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { taskCreateTarget, taskToRead, mayReadTask } from '../../services/agent/task-access.js';

/**
 * The most tasks the filtered list reads (bucket, search or time filter): the newest by last change,
 * ten pages of 200, as GET /v1/deliverables reads. Past it the answer says `scan_capped`, and the
 * counts are of the tasks read (security review portion 20, F-ca09224cdb: every call read the agent's
 * whole history).
 */
export const TASK_LIST_SCAN_CAP = 2000;

export function registerTaskCreateReadRoutes(
  router: Router, config: AimeatConfig, storage: Storage, helpers: TaskRouteHelpers,
): void {
  const { resolve, resolveAgentGaii, tokenHasScope, deriveTaskBucket, webhookDispatcher } = helpers;

  /* ── POST /v1/agents/:name/tasks -- Create a task for an agent ──
   *
   * Authorization (since 1.14.0):
   *   - Owner JWT  -> always allowed (any of the owner's agents can be targeted)
   *   - Agent JWT  -> allowed if the calling agent and the target agent share
   *                   the same owner. Lets one agent (e.g. Claude Desktop, an
   *                   orchestrator agent) queue work for a same-owner crew
   *                   agent (e.g. demo-crew) without going through the browser
   *                   or generating an owner token. The owner remains in
   *                   charge: any caller still must be one of the owner's
   *                   registered agents.
   *   - Anything else -> 403.
   *
   * The created task's ownerGaii is always the OWNER's GHII, never the
   * calling agent's GAII. So the task appears in the owner's profile
   * dashboard exactly as if the owner had queued it themselves.
   */
  router.post('/v1/agents/:name/tasks', requireAuth(), requireRestScope('task:write', { unlessSelf: config.nodeId }), async (req, res) => {
    const agentName = req.params.name as string;
    const agentGaii = resolveAgentGaii(req, agentName);

    // Verify agent exists. Use agentNotFoundResponse so that an agent whose
    // local token outlived its server record gets a clear AGENT_NOT_REGISTERED
    // hint instead of generic NOT_FOUND -- without that hint the connector
    // looks healthy (token validates) while every action 404s.
    // The agent read and who may give it work (owner JWT on their own agent, same-owner agent JWT, OR a
    // same-owner app grant holding task:write) are services/agent/task-access.ts taskCreateTarget,
    // which aimeat_task_create calls too. An owner in person may queue work only on their own agent:
    // the path takes a whole GAII as well as a bare name, and a whole GAII names whichever account it
    // names (QA audit 2026-10-16, S2-03; the class closed elsewhere on 2026-10-14 as K1, S2-01).
    const target = await taskCreateTarget({ storage, config }, req.auth!, agentGaii);
    if (!target.ok) {
      switch (target.code) {
        case 'NOT_FOUND': {
          const notFound = agentNotFoundResponse(req, agentName, agentGaii, { nodeId: config.nodeId, baseUrl: config.baseUrl });
          res.status(notFound.status).json(error(config.nodeId, notFound.code, notFound.message));
          return;
        }
        case 'NOT_A_GIVER':
          res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only owners, agents, or granted apps may create tasks'));
          return;
        case 'NOT_YOURS':
          res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'give work to', listUrl: '/v1/agents' }));
          return;
        case 'AGENT_OTHER_OWNER':
          res.status(403).json(error(
            config.nodeId, 'FORBIDDEN',
            `Agent '${resolveIdentity(req.auth!, config.nodeId)}' cannot create tasks for '${agentName}' -- different owner`,
          ));
          return;
        case 'APP_NEEDS_SCOPE':
          res.status(403).json(refuseNeedsPermission(config, { want: 'set up work for your agents', scope: 'task:write' }));
          return;
        case 'APP_OTHER_OWNER':
          res.status(403).json(error(config.nodeId, 'FORBIDDEN',
            `App can only create tasks for its own owner's agents (agent '${agentName}' belongs to a different owner)`));
          return;
      }
    }
    const agent = target.agent;

    // The write itself is services/agent/task-write.ts, because it belongs to CREATING a task rather
    // than to this door: the body validation, the one-live-commission guard, the record (whose
    // ownerGaii is always the OWNER's GHII, never the calling agent's GAII), the task-runner
    // auto-activation, the agent webhook and the connector-tunnel wake. aimeat_task_create built its
    // own, and the two had already drifted apart in four places.
    const result = await createTask({ storage, config, webhook: webhookDispatcher }, {
      agent, agentGaii, agentName,
      creator: { gaii: resolve(req), sub: req.auth!.sub, owner: req.auth!.owner as string | undefined, reader: readerFor({ storage, config }, req.auth) },
      body: req.body,
      actor: resolve(req),
      mayAskAutomatic: mayLoosenStart(startCallerOf(req.auth!, resolve(req)), agentGaii),
    });
    if (!result.ok) {
      res.status(result.status).json(error(config.nodeId, result.code, result.message));
      return;
    }
    if (result.deduplicated) {
      respondDeduplicated(res, config, agentName, result.task, result.ignoredFields, mayReadTask(req.auth!, result.task, config.nodeId));
      return;
    }

    const created = result.task;
    if (created.status === 'queued' || result.autoActivated) {
      try { emitResourceUpdated(agentGaii, `aimeat://agents/${agentName}/tasks`); } catch (err) { logger.warn('POST /v1/agents/:name/tasks: MCP not connected', { error: String(err) }); }
    }

    res.status(201).json(success(config.nodeId, {
      task: created,
      start: startAnswer(agent.displayName || agentName, result.decision, created.status),
      // Fields of the request a task takes nowhere (`tags`, a misspelt name): the parse strips them,
      // so the answer names them rather than letting the caller believe they were kept.
      ...(result.ignoredFields ? { ignored_fields: result.ignoredFields } : {}),
    }, [
      { description: 'View task', method: 'GET', url: `/v1/agents/${agentName}/tasks/${created.id}` },
      { description: 'Start task', method: 'POST', url: `/v1/agents/${agentName}/tasks/${created.id}/start` },
      { description: 'List events', method: 'GET', url: `/v1/agents/${agentName}/tasks/${created.id}/events` },
    ]));
  });

  /* ── GET /v1/agents/:name/tasks -- List tasks for an agent ──
   *
   * Query params:
   *   status                 -- filter by task status (sub-filter within a bucket)
   *   bucket                 -- recent | keep | archive (Tasks-tab triage bucket)
   *   q                      -- case-insensitive substring over title + description
   *   updated_after/_before  -- ISO timestamps (the time filter)
   *   page / per_page        -- paginate the filtered result
   *
   * Returns { tasks, total, counts: { recent, keep, archive }, page, per_page }.
   * Bucket/search/time are applied in the handler over the newest TASK_LIST_SCAN_CAP
   * tasks (`scan_capped` says the read stopped there), so one call costs at most ten
   * page reads, however long the agent's history. Callers
   * that pass no bucket get every task (backward-compatible). `counts` are the
   * bucket totals (NOT narrowed by status/q) for the tab badges.
   */
  router.get('/v1/agents/:name/tasks', requireAuth(), singleQuery(config.nodeId, 'status', 'q'), numberQuery(config.nodeId, 'page', 'per_page'), async (req, res) => {
    const agentName = req.params.name as string;
    const isOwnerSession = isOwnerInPerson(req.auth);
    // An H-2 app grant with task:read reads its OWN owner's tasks, so it takes the owner-scoped
    // path (listAgentTasksByOwner filters by the app's owner GHII — never another owner's tasks).
    const isAppReading = req.auth!.roles.includes('app') && tokenHasScope(req, 'task:read');
    // Another of the owner's agents holding task:read and agent:write reads a sibling's list (the
    // person's own AI answering "what is that agent working on"; services/agent/task-rules.ts
    // mayManageSiblingTasks). It takes the owner-scoped path too, fenced by the owner's GHII.
    const agentGaii = resolveAgentGaii(req, agentName);
    const isSiblingReading = !isOwnerSession && !isAppReading
      && mayManageSiblingTasks(startCallerOf(req.auth!, resolve(req)), agentGaii, 'task:read');
    const actAsOwner = isOwnerSession || isAppReading || isSiblingReading;
    // The owner's GHII the owner-scoped read is fenced by: an agent's own identity is its GAII.
    const ownerKey = isSiblingReading ? ownerCoordinate(req.auth!, config.nodeId) : resolve(req);

    const status = req.query.status as string | undefined;
    const bucket = req.query.bucket as string | undefined;
    const q = (req.query.q as string | undefined)?.trim().toLowerCase();
    const updatedAfter = req.query.updated_after as string | undefined;
    const updatedBefore = req.query.updated_before as string | undefined;
    const page = Math.max(1, wholeQuery(req.query.page, 1));
    const perPage = Math.min(100, Math.max(1, wholeQuery(req.query.per_page, 20)));

    // An app principal without task:read cannot list tasks (owner bypass never applies to it).
    if (req.auth!.roles.includes('app') && !isAppReading) {
      res.status(403).json(refuseNeedsPermission(config, { want: 'see what your agents are working on', scope: 'task:read' }));
      return;
    }

    // Authorize the target agent. An agent reads its own list (the resolved name must be its own
    // identity), or a sibling's under the rule above.
    if (!actAsOwner && req.auth!.sub !== agentGaii) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Agents can only access their own tasks'));
      return;
    }
    // The owner's branch reads only the owner's own agent: a whole GAII in the path named another
    // account's agent, and its task list was read (QA audit 2026-10-16, S2-03). An app grant reads the
    // owner-scoped list, which its owner GHII already fences.
    if (isOwnerSession && !mayActOnAgent(req.auth, agentGaii, config.nodeId)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'see the work of', listUrl: '/v1/agents' }));
      return;
    }
    // A sibling that does not exist is named, as aimeat_task_list names it (services/agents/sibling-tasks.ts),
    // rather than answered with an empty list the caller reads as "no work".
    if (isSiblingReading && !await storage.getAgent(agentGaii)) {
      const notFound = agentNotFoundResponse(req, agentName, agentGaii, { nodeId: config.nodeId, baseUrl: config.baseUrl });
      res.status(notFound.status).json(error(config.nodeId, notFound.code, notFound.message));
      return;
    }

    // Fast path (the hot path): a STATUS-filtered poll that needs no bucket counts — e.g. a crew
    // daemon listing queued/active/stalled every cycle. Query storage filtered + paged instead of
    // loading the agent's ENTIRE task history just to derive the UI counts. Counts/buckets are a
    // dashboard concern; a plain status poll (no bucket/q/date filter) skips them. Turns the per-call
    // cost from O(all the agent's tasks) into O(one page) — the load 40 polling agents were paying
    // every cycle.
    const stoppedSelf = !actAsOwner && await ownReadHeld(storage, resolve(req), agentGaii);
    if (status && !bucket && !q && !updatedAfter && !updatedBefore) {
      // A STOPPED AGENT'S OWN POLL FOR QUEUED WORK ANSWERS EMPTY, AND SAYS WHY (`agent_stopped`). A
      // runtime plans every queued task it lists, and a plan is a model call, so a runtime that does
      // not know the word "stopped" is kept from spending by being handed nothing to plan. The owner's
      // read of the same list is untouched. The flag comes from the agent's live socket when it has
      // one, so this poll, the hottest read on the node, costs no second query for a connected agent.
      if (stoppedSelf) {
        // The rule aimeat_task_list reads too (services/agent/own-work-reads.ts).
        const r = await ownTaskPageWhileStopped(storage, agentGaii, { status, page, perPage });
        res.json(success(config.nodeId, { tasks: r.tasks, total: r.total, counts: { recent: 0, keep: 0, archive: 0 }, page, per_page: perPage, agent_stopped: true }));
        return;
      }
      const r = actAsOwner
        ? await storage.listAgentTasksByOwner(ownerKey, { agentGaii, status, page, perPage })
        : await storage.listAgentTasks(agentGaii, { status, page, perPage });
      res.json(success(config.nodeId, { tasks: r.tasks, total: r.total, counts: { recent: 0, keep: 0, archive: 0 }, page, per_page: perPage }));
      return;
    }

    // Fetch the agent's tasks (no status filter -- we need every task for the bucket counts), paging
    // through the storage layer, newest change first, up to TASK_LIST_SCAN_CAP.
    const all: AgentTaskRecord[] = [];
    let scanCapped = false;
    for (let p = 1; ; p++) {
      const r = actAsOwner
        ? await storage.listAgentTasksByOwner(ownerKey, { agentGaii, page: p, perPage: 200 })
        : await storage.listAgentTasks(agentGaii, { page: p, perPage: 200 });
      // The same rule as the status poll above: a stopped agent's own list carries no waiting task.
      all.push(...(stoppedSelf ? r.tasks.filter(t => t.status !== 'queued') : r.tasks));
      if (r.tasks.length === 0 || p * 200 >= r.total) break;
      if (p * 200 >= TASK_LIST_SCAN_CAP) { scanCapped = true; break; }
    }

    const now = Date.now();
    const autoArchive = config.taskAutoArchive;
    const windowHours = config.taskArchiveAfterHours;
    const counts = { recent: 0, keep: 0, archive: 0 };
    for (const t of all) counts[deriveTaskBucket(t, now, autoArchive, windowHours)]++;

    let filtered = all;
    if (bucket === 'recent' || bucket === 'keep' || bucket === 'archive') {
      filtered = filtered.filter(t => deriveTaskBucket(t, now, autoArchive, windowHours) === bucket);
    }
    if (status) filtered = filtered.filter(t => t.status === status);
    if (q) filtered = filtered.filter(t =>
      (t.title || '').toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q));
    if (updatedAfter) filtered = filtered.filter(t => t.updatedAt >= updatedAfter);
    if (updatedBefore) filtered = filtered.filter(t => t.updatedAt <= updatedBefore);

    filtered.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));

    const total = filtered.length;
    const startIdx = (page - 1) * perPage;
    const paged = filtered.slice(startIdx, startIdx + perPage);
    // A declined task carries its outcome, so the list shows the agent's reason without opening the
    // task. Only declined ones: one event read each, on the page shown, and a refusal is rare.
    const withReasons = await Promise.all(paged.map(async t =>
      t.status === 'declined' ? { ...t, outcome: await taskOutcome(storage, t) } : t));

    res.json(success(config.nodeId, {
      tasks: withReasons, total, counts, page, per_page: perPage,
      ...(scanCapped ? { scan_capped: true } : {}),
      ...(stoppedSelf ? { agent_stopped: true } : {}),
    }));
  });

  /* ── GET /v1/agents/:name/tasks/:id -- Get task detail ── */
  router.get('/v1/agents/:name/tasks/:id', requireAuth(), async (req, res) => {
    const id = req.params.id as string;

    // Who may read it (mayReadTask), and a queued task its own stopped agent waits for, are
    // services/agent/task-access.ts taskToRead, which the events read and aimeat_task_get ask too.
    const found = await taskToRead({ storage, config }, req.auth!, id);
    if (!found.ok) {
      if (found.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Task not found'));
      else if (found.code === 'NOT_YOURS') res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      else res.status(found.status).json(error(config.nodeId, found.code, found.message));
      return;
    }
    const task = found.task;

    // Attachments come back as presigned handles, authorized for THIS reader on THIS read.
    const withFiles = await taskWithFileHandles(storage, config, task, {
      gaii: resolve(req), sub: req.auth!.sub, owner: req.auth!.owner as string | undefined, reader: readerFor({ storage, config }, req.auth),
    });
    // …and WHAT IT PRODUCED, on the same read. Both doors, because a finished task whose result
    // nobody can reach is indistinguishable from one that produced nothing, and which door the
    // caller happened to use should not decide whether they can find out.
    const outcome = await taskOutcome(storage, task, { withPlace: true });
    res.json(success(config.nodeId, { task: withFiles, ...(outcome ? { outcome } : {}) },
      outcome?.deliverable_url
        ? [{ description: 'The deliverable this task published', method: 'GET', url: outcome.deliverable_url }]
        : []));
  });
}
