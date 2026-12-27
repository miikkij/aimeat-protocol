/**
 * @file agent-messages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST endpoints for agent direct messaging (send, list, inbox, threads, status updates)
 * @structure
 *   - POST   /v1/agents/:name/messages         -- Send message
 *   - GET    /v1/agents/:name/messages/inbox   -- Get pending inbound messages
 *   - GET    /v1/agents/:name/messages/threads -- List conversation threads
 *   - GET    /v1/agents/:name/messages         -- List message history
 *   - PATCH  /v1/agents/:name/messages/:id     -- Update message status
 * @version-history
 *   2026-12-26 — A query parameter given twice, or a number that is none, answers 400 with its name
 *     (security review, decision U3-9).
 *   2026-12-20 — POST /v1/agents/:name/messages answers, for an inbound message, `agent_reads_messages`
 *     (true, false, or null when this node cannot tell), `agent_listen_for` when known, and `notice`
 *     when the agent reads no messages, so the sender learns the message waits unread
 *     (services/agent/message-listening.ts).
 *   2026-12-16 — The agent named in the path is read with pathAgentGaii and agentFromPath
 *     (routes/agents/agent-path.ts) instead of a local resolver; the answers are unchanged (security review
 *     portion 20, coherence remark 1).
 *   2026-12-16 — GET .../messages/overview carries each message's content risk marks and the warning
 *     line, as GET .../messages does (agentMessagesForReader; security review portion 20, coherence C3).
 *     The node's shared anonymous agent reaches none of these routes: mayActOnAgent no longer takes it
 *     for "the agent itself", since every visitor holds its token (F-f52e89ead2).
 *   2026-12-16 — A stopped agent's own GET /v1/agents/:name/messages, .../messages/overview and
 *     .../messages/threads leave out the pending inbound messages its inbox holds back, and say
 *     agent_stopped (services/agent/own-work-reads.ts ownReadHeld; security review portion 19,
 *     coherence C5). The inbox comment no longer names a sibling agent's read, which mayActOnAgent
 *     never admits (remark 2).
 *   2026-12-15 — The agent's own GET /v1/agents/:name/messages/inbox reads through
 *     services/agent/own-work-reads.ts and carries each message's content_risk and the warning line,
 *     as aimeat_message_inbox does, and GET /v1/agents/:name/messages takes its content risk step
 *     from services/agent/message-history.ts, which the MCP tools read too (portion 15 coherence C3, 20).
 *   2026-11-21 — GET /v1/agents/:name/messages carries each message's content_risk to an AI reader.
 *   2026-11-13 — GET /v1/agents/:name/messages reads through services/agent/message-history.ts, the gate and
 *     read aimeat_message_history calls (structure programme 2026-11, unit 2b).
 *   2026-10-14 — The agent access check is mayActOnAgent (utils/gaii.ts): the agent itself or its own owner in person. An owner in person reached another account's agent named by its whole GAII (QA audit 2026-10-14, K1).
 *   v1.8.0 -- 2026-10-11 -- A stopped agent's own GET .../messages/inbox answers no message and `agent_stopped`.
 *   v1.7.0 -- 2026-10-08 -- POST /v1/agents/:name/messages takes ai_provenance and ai_provenance_id,
 *     as aimeat_message_send does, with the session's scopes: 400 INVALID_PROVENANCE for a malformed
 *     block, 403 SCOPE_DENIED for a declaration the caller may not make, and the stored message
 *     answers with its record (aiprov D5).
 *   2026-12-24 -- GET /:name/prompts and POST /:name/prompts/:id/answer: the agent's open option
 *     questions and one answer, also for an app the owner lets see and give tasks, on the questions
 *     that belong to a task (services/agent/option-prompts.ts).
 *   v1.6.1 -- 2026-10-05 -- The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.6.0 -- 2026-08-15 -- PATCH /:name/messages/:id authorizes against the MESSAGE, not just the
 *     agent name in the path. canAccessAgent() answers "may you act as this agent", built against
 *     the caller's own owner, and the message id was a second, unchecked coordinate — so any agent
 *     could flip the status of any message on the node by id, and the response returns the whole
 *     updated row, which made the write a read of somebody else's message too. E2E test-quality
 *     audit finding A11.
 *   v1.5.0 -- 2026-08-11 -- The send is one implementation again: validation, the record build, the
 *     provenance stamp, the message.inbound webhook, the MCP resource notification and the live-update
 *     emit moved to services/agent-message-send.ts, which aimeat_message_send now calls as well. The
 *     two copies had drifted on `processedAt`, on the emit's owner scope, on the notified resource URI
 *     and on the option-prompt metadata. What stays here: the access check, the agent 404, the
 *     identity resolution and the HTTP answer.
 *   v1.4.0 -- 2026-08-01 -- TARGET-058 Phase 9 step 0. A message sent here is stamped, and all three
 *     read paths (inbox, history, the mount composite) carry the record on the row via one shared
 *     withProvenance(). Before this the agent→owner chat was the last human-facing surface where a
 *     model could write prose into a person's reading and nothing on the row said so.
 *   v1.3.0 -- 2026-07-16 -- Add GET /:name/messages/overview composite (commands + enriched threads +
 *     page-1 messages) folding the Messages subtab mount (AgentMessagesOverviewService).
 *   v1.2.0 -- 2026-06-06 -- Task-based threads: threadId defaults to linked_task_id when no
 *     thread_id is given (a task's whole conversation stays in one thread). The threads list now
 *     resolves the linked task's title so the UI can label threads by task name, not "Thread".
 *   v1.1.0 -- 2026-05-23 -- Add webhook dispatch for message.inbound events
 *   v1.0.0 -- 2026-05-22 -- Initial creation for Agent Dashboard Phase 3
 */

import { enrichThreadTitles } from '../services/task/thread-titles.js';
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage, AgentMessageRecord } from '../storage/interface.js';
import { requireAuth } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { numberQuery, singleQuery, wholeQuery } from '../middleware/single-query.js';
import { validateBody } from '../models/schemas.js';
import { refuseNeedsPermission, refuseNotYours } from '../middleware/refusals.js';
import { messageHistoryFor, agentMessagesForReader } from '../services/agent/message-history.js';
import { resolveIdentity, isSameOwner, isOwnerInPerson, mayActOnAgent } from '../utils/gaii.js';
import { agentFromPath, pathAgentGaii } from './agents/agent-path.js';
import { emitChange } from '../services/event-bus.js';
import { emitResourceUpdated } from '../services/resource-events.js';
import { AgentMessageStatusSchema, PromptAnswerBodySchema } from '../models/agent-message-schemas.js';
import { createAgentMessagesOverviewService } from '../services/db/agent-messages-overview-db-service.js';
import { loadServedProvenanceMany, provenanceItemBlock } from '../services/ai/provenance-marks.js';
import type { AgentMessageSendResult } from '../services/agent/message-send.js';
import { answerPrompt, pendingPrompts, sendMessageAnsweringOnce, type PromptRefusal } from '../services/agent/option-prompts.js';
import { ownPendingMessages, ownReadHeld } from '../services/agent/own-work-reads.js';
import { parseDeclaredProvenanceInput } from '../services/ai/provenance-input.js';
import type { createWebhookDispatcher } from '../services/webhook-dispatcher.js';
import { callerOf } from '../middleware/caller.js';
import { notReadNotice } from '../services/agent/message-listening.js';

type WebhookDispatcher = ReturnType<typeof createWebhookDispatcher>;

export function agentMessagesRouter(config: AimeatConfig, storage: Storage, webhookDispatcher?: WebhookDispatcher): Router {
  const router = Router();

  /** Resolve effective identity -- owner sessions use GHII, agents use GAII */
  const resolve = (req: Express.Request) => resolveIdentity(req.auth!, config.nodeId);

  /**
   * TARGET-058: attach each message's provenance record to the rows about to be served.
   *
   * Every read path here goes through this one function rather than each shaping its own block, so
   * the inbox, the history page and the mount composite cannot end up disagreeing about whether a
   * message says how it was made. ONE query for the whole page (loadServedProvenanceMany); a page of
   * human-written messages costs an empty map and adds no key.
   *
   * The caller has already passed canAccessAgent() — that is the authorization argument, and it is
   * the same one every other surface uses: provenance travels with the content it describes.
   */
  async function withProvenance(messages: AgentMessageRecord[]): Promise<unknown[]> {
    const byId = await loadServedProvenanceMany(storage, config, messages.map(m => m.aiProvenanceId));
    return messages.map(m => ({
      ...m,
      ...provenanceItemBlock(m.aiProvenanceId ? byId.get(m.aiProvenanceId) : undefined),
    }));
  }

  /** Check if current session can access an agent's messages */
  function canAccessAgent(req: Request): boolean {
    // The agent itself, or its own owner in person (QA audit 2026-10-14, K1).
    return mayActOnAgent(req.auth, pathAgentGaii(req, config.nodeId), config.nodeId);
  }

  /** Inbound only: whether the agent will read the message, and a sentence for the sender when it will not. */
  function listeningFields(result: Extract<AgentMessageSendResult, { ok: true }>) {
    const l = result.listening;
    return l ? {
      agent_reads_messages: l.reads,
      ...(l.listenFor ? { agent_listen_for: l.listenFor } : {}),
      ...(l.reads === false ? { notice: notReadNotice(l.listenFor ?? []) } : {}),
    } : {};
  }

  /** The session as services/agent/option-prompts.ts reads it. */
  const promptCaller = (req: Request) => ({
    auth: req.auth, caller: callerOf(req, config.nodeId, storage), ...(req.auth!.app_grant ? { appGrantId: req.auth!.app_grant } : {}),
  });

  function refusePrompt(res: Response, r: PromptRefusal): void {
    if (r.code === 'NOT_YOURS') {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
    } else if (r.code === 'NEEDS_SCOPE') {
      const want = r.scope === 'task:read' ? 'see what your agents ask about their tasks' : 'answer what your agents ask about their tasks';
      res.status(403).json(refuseNeedsPermission(config, { want, scope: r.scope }));
    } else {
      res.status(r.status).json(error(config.nodeId, r.code, r.message));
    }
  }

  /* ── GET /v1/agents/:name/prompts -- The agent's open option questions ── */
  router.get('/v1/agents/:name/prompts', requireAuth(), async (req, res) => {
    const taskId = typeof req.query.task_id === 'string' && req.query.task_id ? req.query.task_id : undefined;
    const read = await pendingPrompts({ storage, config }, promptCaller(req), pathAgentGaii(req, config.nodeId), { taskId });
    if (!read.ok) { refusePrompt(res, read); return; }
    res.json(success(config.nodeId, { prompts: read.prompts }));
  });

  /* ── POST /v1/agents/:name/prompts/:id/answer -- Answer one of them ── */
  router.post('/v1/agents/:name/prompts/:id/answer', requireAuth(), validateBody(PromptAnswerBodySchema, config.nodeId), async (req, res) => {
    const { choice } = req.body as { choice: string };
    const result = await answerPrompt({ storage, config, webhooks: webhookDispatcher, emitResourceUpdated },
      promptCaller(req), pathAgentGaii(req, config.nodeId), { which: req.params.id as string, choice });
    if (!result.ok) {
      if (result.code === 'SCOPE_DENIED' || result.code === 'AGENT_IS_ANCHOR') res.status(result.status).json(error(config.nodeId, result.code, result.message));
      else refusePrompt(res, result);
      return;
    }
    res.status(201).json(success(config.nodeId, { message: (await withProvenance([result.message]))[0], ...listeningFields(result) }));
  });

  /* ── POST /v1/agents/:name/messages -- Send a message ── */
  router.post('/v1/agents/:name/messages', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;
    // The agent itself or its own owner in person, then the agent exists (routes/agents/agent-path.ts).
    const target = await agentFromPath(req, res, { config, storage });
    if (!target) return;
    const { agentGaii } = target;

    // Determine sender identity
    const senderGaii = isOwnerInPerson(req.auth)
      ? `${req.auth!.owner}@${config.nodeId}`
      : req.auth!.sub as string;

    // Validation, the record build, the provenance stamp and the push side effects live in the
    // service, which aimeat_message_send calls too, so the two doors cannot describe the same
    // message differently. What is left here is the HTTP answer.
    // How the content was made, as aimeat_message_send takes it (aiprov D5): validated against the
    // same block, and refused by the service before anything is stored when the caller may not
    // declare it.
    const declared = parseDeclaredProvenanceInput((req.body as { ai_provenance?: unknown } | undefined)?.ai_provenance);
    if (!declared.ok) {
      res.status(400).json(error(config.nodeId, 'INVALID_PROVENANCE',
        'The ai_provenance block does not validate.', undefined, { violations: declared.violations }));
      return;
    }
    const declaredId = (req.body as { ai_provenance_id?: unknown } | undefined)?.ai_provenance_id;
    const result = await sendMessageAnsweringOnce(
      { storage, config, webhooks: webhookDispatcher, emitResourceUpdated },
      {
        agentGaii, senderGaii, body: req.body, pipeline: 'rest.agent_message_send',
        declaredProvenance: declared.declared,
        ...(typeof declaredId === 'string' ? { declaredProvenanceId: declaredId } : {}),
        scopes: req.auth!.scopes ?? [],
      },
    );
    if (!result.ok) {
      res.status(result.status).json(error(config.nodeId, result.code, result.message));
      return;
    }
    const created = result.message;

    res.status(201).json(success(config.nodeId, { message: (await withProvenance([created]))[0], ...listeningFields(result) }, [
      { description: 'View messages', method: 'GET', url: `/v1/agents/${agentName}/messages` },
      { description: 'View thread', method: 'GET', url: `/v1/agents/${agentName}/messages?thread_id=${created.threadId}` },
      { description: 'View inbox', method: 'GET', url: `/v1/agents/${agentName}/messages/inbox` },
    ]));
  });

  /* ── GET /v1/agents/:name/messages/inbox -- Pending inbound messages ── */
  router.get('/v1/agents/:name/messages/inbox', requireAuth(), async (req, res) => {

    if (!canAccessAgent(req)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    const agentGaii = pathAgentGaii(req, config.nodeId);
    // A stopped agent reading its OWN pending messages gets none, and is told why: they wait until
    // it is started (services/agent-record/stop-rules.ts). The owner's read of the same list is unchanged;
    // no other agent reads it (canAccessAgent is mayActOnAgent: the agent itself or its owner in person).
    // The agent's own read is services/agent/own-work-reads.ts, which aimeat_message_inbox reads too.
    if (resolveIdentity(req.auth!, config.nodeId) === agentGaii) {
      const own = await ownPendingMessages({ storage, config }, callerOf(req, config.nodeId, storage), agentGaii);
      if (own.agentStopped) {
        res.json(success(config.nodeId, { messages: [], agent_stopped: true }));
        return;
      }
      // Each message carries its content risk marks, as aimeat_message_inbox gives them.
      res.json(success(config.nodeId, {
        ...(own.contentRiskWarning ? { content_risk_warning: own.contentRiskWarning } : {}),
        messages: await withProvenance(own.messages),
      }));
      return;
    }
    const messages = await storage.listPendingMessages(agentGaii);

    res.json(success(config.nodeId, { messages: await withProvenance(messages) }));
  });

  /* ── GET /v1/agents/:name/messages/threads -- List conversation threads ── */
  // GET /v1/agents/:name/messages/overview — the Messages subtab mount in ONE call: command palette
  // (memory) + enriched threads + message history (page 1). Folds getAgentCommands + /messages/threads +
  // /messages. Owner-or-self via canAccessAgent. Registered before /messages/threads and /messages (a more
  // specific literal path, no shadow).
  const messagesOverviewDb = createAgentMessagesOverviewService(storage);
  router.get('/v1/agents/:name/messages/overview', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;
    if (!canAccessAgent(req)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }
    const agentGaii = pathAgentGaii(req, config.nodeId);
    // A stopped agent's own read leaves the messages that wait for it out (own-work-reads.ts).
    const held = await ownReadHeld(storage, resolveIdentity(req.auth!, config.nodeId), agentGaii);
    const data = await messagesOverviewDb.overview(agentGaii, agentName, { withoutPendingInbound: held });
    // The composite mirrors GET /messages page 1, so it carries the same provenance block — a mount
    // that showed no label while the interactive re-fetch showed one would be a label that appears
    // when you click and vanishes when you reload. The same content risk marks too, from the step
    // GET /messages takes (services/agent/message-history.ts; portion 20, coherence C3).
    const marked = await agentMessagesForReader({ storage, config }, callerOf(req, config.nodeId, storage), data.messages.messages as AgentMessageRecord[]);
    res.json(success(config.nodeId, {
      ...data,
      ...(marked.contentRiskWarning ? { content_risk_warning: marked.contentRiskWarning } : {}),
      messages: { ...data.messages, messages: await withProvenance(marked.messages) },
      ...(held ? { agent_stopped: true } : {}),
    }));
  });

  router.get('/v1/agents/:name/messages/threads', requireAuth(), async (req, res) => {

    if (!canAccessAgent(req)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    const agentGaii = pathAgentGaii(req, config.nodeId);
    const held = await ownReadHeld(storage, resolveIdentity(req.auth!, config.nodeId), agentGaii);
    const threads = await storage.listThreads(agentGaii, { withoutPendingInbound: held });

    const enriched = await enrichThreadTitles(storage, threads);

    res.json(success(config.nodeId, { threads: enriched, ...(held ? { agent_stopped: true } : {}) }));
  });

  /* ── GET /v1/agents/:name/messages -- List message history ── */
  router.get('/v1/agents/:name/messages', requireAuth(), singleQuery(config.nodeId, 'direction', 'thread_id'), numberQuery(config.nodeId, 'page', 'per_page'), async (req, res) => {
    const agentGaii = pathAgentGaii(req, config.nodeId);
    const page = Math.max(1, wholeQuery(req.query.page, 1));
    const perPage = Math.min(100, Math.max(1, wholeQuery(req.query.per_page, 20)));
    const direction = req.query.direction as 'inbound' | 'outbound' | undefined;
    const threadId = req.query.thread_id as string | undefined;

    // Who may read (canAccessAgent's rule) and the read are services/agent/message-history.ts, which
    // aimeat_message_history calls too.
    // The content risk marks travel with each message to an AI reader; a held one's content is left out
    // (services/content/risk-read.ts). The step is the service's, which aimeat_message_history reads too.
    const result = await messageHistoryFor({ storage, config }, req.auth, callerOf(req, config.nodeId, storage), agentGaii, { direction, threadId, page, perPage });
    if (!result.ok) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    res.json(success(config.nodeId, {
      ...(result.contentRiskWarning ? { content_risk_warning: result.contentRiskWarning } : {}),
      messages: await withProvenance(result.messages),
      total: result.total,
      page,
      per_page: perPage,
      ...(result.agentStopped ? { agent_stopped: true } : {}),
    }));
  });

  /* ── PATCH /v1/agents/:name/messages/:id -- Update message status ── */
  router.patch('/v1/agents/:name/messages/:id', requireAuth(), async (req, res) => {
    const id = req.params.id as string;

    if (!canAccessAgent(req)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    // Validate body
    const parsed = AgentMessageStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')));
      return;
    }

    const { status } = parsed.data;
    const processedAt = status === 'delivered' || status === 'error'
      ? new Date().toISOString()
      : undefined;

    // canAccessAgent() above answers "may you act as the agent NAMED IN THE PATH", and it builds
    // that name against the caller's OWN owner — so it is a real check and it is not this one. The
    // message id is a separate, client-supplied coordinate, and updateMessageStatus took it on its
    // own: any agent could flip the status of any message on the node by id, and the response hands
    // back the whole updated row, so the write doubled as a read of somebody else's message. The
    // record decides now, which is the rule the identity model states — authorize against the
    // resolved identity, never against a name in the request.
    const existing = await storage.getMessage(id);
    if (!existing || !isSameOwner(existing.agentGaii, resolve(req))) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Message not found'));
      return;
    }
    if (req.auth!.roles.includes('agent') && existing.agentGaii !== req.auth!.sub) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Message not found'));
      return;
    }

    const updated = await storage.updateMessageStatus(id, status, processedAt);
    if (!updated) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Message not found'));
      return;
    }

    res.json(success(config.nodeId, { message: updated }));
    emitChange('agent-messages', resolve(req));
  });

  return router;
}
