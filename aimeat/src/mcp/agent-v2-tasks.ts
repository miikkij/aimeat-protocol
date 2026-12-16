/**
 * @file src/mcp/agent-v2-tasks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The five Agent v2 task tools on the node's MCP surface.
 *
 *   EVERY ONE OF THEM CALLS services/agent/v2-tasks-ops.ts, the same functions the REST doors call.
 *   Nothing here decides who may move a task, what a terminal task refuses, or how a race between a
 *   completer and a canceller resolves.
 *
 *   A SESSION HERE IS AN AGENT, so the principal is the session caller with the agent role and the ops apply the
 *   assignee rule and the caller rule to it exactly as they would on any other door.
 *
 * @structure registerAgentV2TaskTools(mcp, storage, config, getAgentGaii, getOwner, caller?)
 * @usage registerAgentV2TaskTools(mcp, storage, config, () => agentGaii, () => owner, caller);
 * @version-history
 *   2026-12-16 — aimeat_v2_task_get and aimeat_v2_task_list read under the classic task rule
 *     (readV2Task, listReadableV2Tasks), as the REST and A2A reads do (decision of 2026-12-16;
 *     security review portion 20, F-93b62d6a59).
 *   2026-12-15 — Answers with reply() from agent-v2-messaging.ts, which was copied here (portion 15
 *     coherence remark 17). No change in behaviour.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — aimeat_v2_task_list takes response_format and gives the catalog's concise view
 *     (secaudit 2026-10, M3).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, V5).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor, shapeResponse } from '../tool-catalog/shape.js';
import { publicTask } from '../models/agent-v2-task.js';
import { createTask, listReadableV2Tasks, readV2Task, setTaskStatus, cancelTask } from '../services/agent/v2-tasks-ops.js';
import type { Principal } from '../services/agent/v2-messaging-ops.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';
import { reply } from './agent-v2-messaging.js';

export function registerAgentV2TaskTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  getAgentGaii: () => string,
  getOwner: () => string,
  /** The session's caller (services/caller-context.ts). register-all.ts passes it; a caller that does
   *  not (test/unit/v2-list-concise.test.ts) gets the same agent built from the arguments above. */
  caller: () => CallerContext = () => agentSessionCaller(getAgentGaii(), getOwner(), [], config.nodeId, storage),
): void {
  const principal = (): Principal => caller().auth;

  mcp.registerTool(
    'aimeat_v2_task_create',
    {
        description: descriptionFor('aimeat_v2_task_create'),
        inputSchema: zodShapeFor('aimeat_v2_task_create'),
        annotations: annotationsFor('aimeat_v2_task_create'),
    },
    async (args) => reply(
      await createTask(storage, config, principal(), args),
      (task) => ({ task: publicTask(task) }),
    ),
  );

  mcp.registerTool(
    'aimeat_v2_task_list',
    {
        description: descriptionFor('aimeat_v2_task_list'),
        inputSchema: zodShapeFor('aimeat_v2_task_list'),
        annotations: annotationsFor('aimeat_v2_task_list'),
    },
    async ({ response_format, ...args }) => reply(
      // The tasks this caller may read (mayReadV2Task), the rule GET /v1/agents/v2/tasks and A2A ask.
      await listReadableV2Tasks(storage, config.nodeId, principal(), args),
      // The catalog's concise view: each task's id, status, who it is for and who asked, and when it moved.
      (tasks) => shapeResponse('aimeat_v2_task_list', response_format, { tasks: tasks.map(publicTask), count: tasks.length }),
    ),
  );

  mcp.registerTool(
    'aimeat_v2_task_get',
    {
        description: descriptionFor('aimeat_v2_task_get'),
        inputSchema: zodShapeFor('aimeat_v2_task_get'),
        annotations: annotationsFor('aimeat_v2_task_get'),
    },
    async (args) => reply(
      await readV2Task(storage, config.nodeId, principal(), args.task_id),
      (task) => ({ task: publicTask(task) }),
    ),
  );

  mcp.registerTool(
    'aimeat_v2_task_status',
    {
        description: descriptionFor('aimeat_v2_task_status'),
        inputSchema: zodShapeFor('aimeat_v2_task_status'),
        annotations: annotationsFor('aimeat_v2_task_status'),
    },
    async (args) => reply(
      await setTaskStatus(storage, config, principal(), args.task_id, args),
      (task) => ({ task: publicTask(task) }),
    ),
  );

  mcp.registerTool(
    'aimeat_v2_task_cancel',
    {
        description: descriptionFor('aimeat_v2_task_cancel'),
        inputSchema: zodShapeFor('aimeat_v2_task_cancel'),
        annotations: annotationsFor('aimeat_v2_task_cancel'),
    },
    async (args) => reply(
      await cancelTask(storage, config, principal(), args.task_id, args.reason),
      (task) => ({ task: publicTask(task) }),
    ),
  );
}
