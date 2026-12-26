/**
 * @file src/routes/agents-v2/tasks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Agent v2 task doors: the handle a caller holds while work runs.
 *
 *     POST /v1/agents/v2/tasks               ask a principal on this account to do something
 *     GET  /v1/agents/v2/tasks               the roster, by assignee, caller, context or status
 *     GET  /v1/agents/v2/tasks/:taskId       one task, with its A2A state beside its MCP status
 *     POST /v1/agents/v2/tasks/:taskId/status   the assignee reports where it has got to
 *     POST /v1/agents/v2/tasks/:taskId/cancel   the caller changes its mind
 *
 *   THE DASHBOARD TASKS ARE A DIFFERENT THING AND ARE UNTOUCHED. `/v1/agents/:name/tasks` is the
 *   owner's work item with a title, todos, approval and an SLA. This is the polling handle MCP
 *   defines and A2A reads. Both exist; the reasoning is in storage/types/agent-v2-tasks.ts.
 *
 *   THIS FILE IS A SHAPE, NOT A DECISION. Who may move a task, what a terminal task refuses and how
 *   a race is resolved all live in services/agent/v2-tasks-ops.ts, which the MCP and CLI doors call
 *   too. A rule written here would be a rule the other three doors do not have.
 *
 * @structure registerAgentV2TaskRoutes(router, config, storage)
 * @usage registerAgentV2TaskRoutes(router, config, storage);
 * @version-history
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   2026-12-16 — GET /v1/agents/v2/tasks and GET .../:taskId read under the classic task rule
 *     (readV2Task, listReadableV2Tasks): an agent reads the tasks it created or works on, another
 *     agent's with task:read and agent:write, as the A2A reads (decision of 2026-12-16; security review
 *     portion 20, F-93b62d6a59). A task the caller may not read answers 403 ACCESS_DENIED.
 *   v1.1.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): task:read on GET /v1/agents/v2/tasks, GET /v1/agents/v2/tasks/:taskId. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, V5).
 */
import type { Router, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { singleQuery } from '../../middleware/single-query.js';
import { publicTask } from '../../models/agent-v2-task.js';
import { createTask, listReadableV2Tasks, readV2Task, setTaskStatus, cancelTask } from '../../services/agent/v2-tasks-ops.js';
import type { OpResult } from '../../services/agent/v2-messaging-ops.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';

function refuse(res: Response, nodeId: string, out: Extract<OpResult<unknown>, { ok: false }>): void {
  res.status(out.status).json(error(nodeId, out.code, out.message, undefined, out.details));
}

export function registerAgentV2TaskRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  // `task:write` is the word the existing task routes take, and this is the same act: creating work
  // on this account. Two words for one authority would mean an owner granting both to mean one.
  router.post('/v1/agents/v2/tasks', requireAuth(), requireScope('task:write'), async (req, res) => {
    const out = await createTask(storage, config, req.auth!, req.body);
    if (!out.ok) { refuse(res, config.nodeId, out); return; }
    res.status(201).json(success(config.nodeId, { task: publicTask(out.value) }, [
      { description: 'Poll it', method: 'GET', url: `/v1/agents/v2/tasks/${encodeURIComponent(out.value.taskId)}` },
    ]));
  });

  router.get('/v1/agents/v2/tasks', requireAuth(), requireRestScope('task:read'), singleQuery(config.nodeId, 'context_id', 'assigned_to', 'created_by'), async (req, res) => {
    // The tasks this caller may read (mayReadV2Task), as the A2A and MCP reads (portion 20, F-93b62d6a59).
    const out = await listReadableV2Tasks(storage, config.nodeId, req.auth!, {
      context_id: req.query.context_id as string | undefined,
      assigned_to: req.query.assigned_to as string | undefined,
      created_by: req.query.created_by as string | undefined,
      status: req.query.status as string | undefined,
      limit: req.query.limit === undefined ? undefined : Number(req.query.limit),
    });
    if (!out.ok) { refuse(res, config.nodeId, out); return; }
    res.json(success(config.nodeId, { tasks: out.value.map(publicTask), count: out.value.length }));
  });

  router.get('/v1/agents/v2/tasks/:taskId', requireAuth(), requireRestScope('task:read'), async (req, res) => {
    const out = await readV2Task(storage, config.nodeId, req.auth!, req.params.taskId as string);
    if (!out.ok) { refuse(res, config.nodeId, out); return; }
    res.json(success(config.nodeId, { task: publicTask(out.value) }));
  });

  router.post('/v1/agents/v2/tasks/:taskId/status', requireAuth(), requireScope('task:write'), async (req, res) => {
    const out = await setTaskStatus(storage, config, req.auth!, req.params.taskId as string, req.body);
    if (!out.ok) { refuse(res, config.nodeId, out); return; }
    res.json(success(config.nodeId, { task: publicTask(out.value) }));
  });

  router.post('/v1/agents/v2/tasks/:taskId/cancel', requireAuth(), requireScope('task:write'), async (req, res) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
    const out = await cancelTask(storage, config, req.auth!, req.params.taskId as string, reason);
    if (!out.ok) { refuse(res, config.nodeId, out); return; }
    res.json(success(config.nodeId, { task: publicTask(out.value) }));
  });
}
