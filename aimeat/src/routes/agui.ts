/**
 * @file src/routes/agui.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AG-UI door: a web front end watches one of this owner's agents work.
 *
 *     POST /v1/agui/:owner/:agent      run: create the work and stream it as AG-UI events
 *     GET  /v1/agui/:owner/:agent/:taskId   watch: stream a task that already exists
 *
 *   THE THIRD DOOR ONTO THE SAME WORK. A2A is another agent talking to ours, ACP is an editor, this
 *   is a browser. All three land in the same V5 ops and read the same row. Nothing here stores
 *   anything, and a task created at this door is in the fleet listing like any other.
 *
 *   SSE, WHICH THIS NODE ALREADY DOES. AG-UI is a stream of events over server-sent events, and the
 *   headers below are the same ones /v1/events uses. The one addition is `X-Accel-Buffering: no`,
 *   because a proxy that buffers an event stream turns a live view into a long pause followed by
 *   everything at once.
 *
 *   AUTHENTICATED, AND FENCED TO THE ACCOUNT, exactly as the A2A door is: the caller must be a
 *   principal of the agent's own owner. A browser reaches this with the session it already has.
 *
 * @structure aguiRouter(config, storage)
 * @usage app.use(aguiRouter(config, storage));
 * @version-history
 *   v1.4.0 — 2026-12-26 — A run and a watch take one of the account's task stream places
 *     (services/live/task-streams.ts); past them the answer is 503 TOO_MANY_STREAMS and a run creates no
 *     task. A client that left before the stream opened ends it (security review portion 62, F-9be137c296).
 *   v1.3.0 — 2026-12-17 — The watch (GET) asks readV2Task, the read rule REST and A2A ask: an agent holding
 *     task:read alone is refused another principal's task 403 ACCESS_DENIED; the worker on the task, the
 *     task's creator, the account holder and an agent with task:read and agent:write watch it as before
 *     (decision-the-ag-ui-task-watch-asks-the-same-read-rule-as-rest-and-a2a, 2026-12-17).
 *   v1.2.0 — 2026-12-16 — SECURITY: a run ends when the request's credential ends; it went on for up to
 *     ten minutes after a revoke (the AG-UI twin of F-2f84610792, security review portion 21).
 *   v1.1.2 — 2026-11-21 — A client that leaves aborts the run: the abort listens on the response's close.
 *   v1.1.1 — 2026-10-20 — The GET comment no longer says "No scope" above a route that asks task:read.
 *   v1.1.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): task:read on GET /v1/agui/:owner/:agent/:taskId. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, V6d).
 */
import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage, AgentRecord } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { error } from '../middleware/envelope.js';
import { buildGAII } from '../utils/gaii.js';
import { createTask, readV2Task } from '../services/agent/v2-tasks-ops.js';
import { streamTaskAsAgui } from '../services/task/agui-run.js';
import { credentialHoldsFor, bearerOf } from '../auth/stream-credential.js';
import type { Principal } from '../services/agent/v2-messaging-ops.js';
import { logger } from '../utils/logger.js';
import { requireRestScope } from '../auth/rest-scope-gate.js';
import { TASK_STREAMS_FULL, takeTaskStream } from '../services/live/task-streams.js';
import { streamClientLeft } from '../services/live/stream-places.js';

/** The message parts of an AG-UI run input, as parts this node stores. */
function partsFromMessages(messages: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(messages)) return [];
  const parts: Array<Record<string, unknown>> = [];
  for (const m of messages) {
    const msg = m as { role?: string; content?: unknown };
    // Only the user's turns become the ask. An assistant turn in the input is the front end
    // replaying its own history, and filing that as new work would ask the agent to redo it.
    if (msg?.role !== 'user') continue;
    if (typeof msg.content === 'string' && msg.content.trim() !== '') {
      parts.push({ kind: 'text', text: msg.content });
    }
  }
  return parts;
}

export function aguiRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  async function findAgent(req: Request): Promise<AgentRecord | null> {
    const owner = req.params.owner as string;
    const name = req.params.agent as string;
    if (!owner || !name) return null;
    return storage.getAgent(buildGAII(name, owner, config.nodeId));
  }

  /** The SSE headers, and the flush that makes a browser start reading before the first event. */
  function openStream(res: Response): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // A proxy that buffers an event stream turns a live view into one long pause.
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
  }

  /** Run `stream` in one of the account's task stream places, or answer 503 when they are all taken. */
  async function inAPlace(res: Response, owner: string, stream: () => Promise<void>): Promise<void> {
    const release = takeTaskStream(owner);
    if (!release) {
      res.status(503).json(error(config.nodeId, 'TOO_MANY_STREAMS', TASK_STREAMS_FULL));
      return;
    }
    try { await stream(); } finally { release(); }
  }

  /** Pump a run to the client until it ends or the client leaves. */
  async function pump(
    res: Response, req: Request, auth: Principal, taskId: string, threadId: string, runId: string,
  ): Promise<void> {
    const controller = new AbortController();
    // The response's close, not the request's: on Express 5 the request emits `close` once its body
    // is read, before this point, so a listener on it never hears the client leave.
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    // One that left before this point said so already, and is not heard again.
    if (streamClientLeft(res)) controller.abort();
    // Asked every poll: a run ends when the credential it was opened with ends (F-2f84610792's AG-UI twin).
    const credentialHolds = await credentialHoldsFor(storage, bearerOf(req.headers.authorization));
    try {
      for await (const event of streamTaskAsAgui({ storage, auth, credentialHolds, taskId, threadId, runId, signal: controller.signal })) {
        if (controller.signal.aborted) break;
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    } catch (err) {
      logger.warn('agui: the run ended badly', { taskId, error: String(err) });
      // The stream is already open, so the only way to say anything is in the stream itself.
      if (!controller.signal.aborted) {
        res.write(`data: ${JSON.stringify({ type: 'RUN_ERROR', message: 'The run stopped unexpectedly.', code: 'INTERNAL' })}\n\n`);
      }
    } finally {
      res.end();
    }
  }

  // ── POST — ask, and watch what happens ──
  router.post('/v1/agui/:owner/:agent', requireAuth(), requireScope('task:write'), async (req, res) => {
    const agent = await findAgent(req);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No agent of that name on this node.'));
      return;
    }
    if (agent.owner !== req.auth!.owner) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
        'This stream answers to principals of the agent\'s own account.'));
      return;
    }

    const auth: Principal = { sub: req.auth!.sub, owner: req.auth!.owner, roles: req.auth!.roles ?? [] };
    const body = (req.body ?? {}) as { threadId?: string; runId?: string; messages?: unknown };
    const parts = partsFromMessages(body.messages);
    if (parts.length === 0) {
      res.status(400).json(error(config.nodeId, 'INVALID_RUN',
        'A run needs at least one user message with text in it.'));
      return;
    }

    // AG-UI's thread is a conversation, which is what a contextId is; the front end names it, and
    // one that does not gets a fresh conversation rather than everybody sharing one.
    const threadId = body.threadId && body.threadId.trim() !== '' ? body.threadId : randomUUID();
    const runId = body.runId && body.runId.trim() !== '' ? body.runId : randomUUID();

    // The place first, so a refused stream has created no work.
    await inAPlace(res, auth.owner, async () => {
      const created = await createTask(storage, config, auth, {
        assignedTo: agent.gaii,
        contextId: threadId,
        input: parts,
        metadata: { source: 'ag-ui', threadId, runId },
      });
      if (!created.ok) {
        res.status(created.status).json(error(config.nodeId, created.code, created.message, undefined, created.details));
        return;
      }

      openStream(res);
      await pump(res, req, auth, created.value.taskId, threadId, runId);
    });
  });

  // ── GET — watch work that already exists ──
  //
  // A browser that reloaded, or a second screen. A read, so the word is task:read
  // (requireRestScope); the agent must belong to the caller's own account, and the task is read
  // under that account by the classic task rule (readV2Task).
  router.get('/v1/agui/:owner/:agent/:taskId', requireAuth(), requireRestScope('task:read'), async (req, res) => {
    const agent = await findAgent(req);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No agent of that name on this node.'));
      return;
    }
    if (agent.owner !== req.auth!.owner) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
        'This stream answers to principals of the agent\'s own account.'));
      return;
    }
    const auth: Principal = { sub: req.auth!.sub, owner: req.auth!.owner, roles: req.auth!.roles ?? [] };
    const taskId = req.params.taskId as string;
    // The read rule GET /v1/agents/v2/tasks/:taskId and A2A ask (readV2Task, mayReadV2Task): an agent
    // watches the tasks it created or works on, another agent's with task:read and agent:write
    // (decision 2026-12-17). Its status, code and reason are passed through.
    const read = await readV2Task(storage, config.nodeId, req.auth!, taskId);
    if (!read.ok) {
      res.status(read.status).json(error(config.nodeId, read.code, read.message));
      return;
    }

    await inAPlace(res, auth.owner, async () => {
      openStream(res);
      await pump(res, req, auth, taskId, read.value.contextId, randomUUID());
    });
  });

  return router;
}
