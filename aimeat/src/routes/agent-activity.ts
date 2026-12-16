/**
 * @file agent-activity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST endpoints for agent activity stats, history, and event log.
 *   Provides time-series activity data and task event drill-down for the
 *   Agent Dashboard. Owners can view any of their agents; agents can only
 *   view themselves.
 * @structure
 *   - GET /v1/agents/:name/activity/log  -- event log drill-down (paginated)
 *   - GET /v1/agents/:name/activity      -- stats + history + scheduled jobs
 *   - GET /v1/agents/:name/statistics    -- Quality tab: recomputed performance + per-context review rollups
 *   - GET /v1/agents/:name/quality/overview -- Quality subtab composite (statistics + done tasks)
 *   - GET /v1/agents/:name/refusals      -- calls the node refused this agent, still unresolved
 *   - POST /v1/agents/:name/refusals/decline -- the owner will not give those permissions
 * @version-history
 *   2026-12-16 — Security review portion 20. POST /refusals/decline refuses another account's agent named
 *     by its whole GAII (agentOfCallerAccount, F-80e636f18f). The event log of /activity/log and of
 *     /activity/overview is services/agent/event-log.ts, which leaves a stopped agent's own read without
 *     its queued tasks' events and says agent_stopped (coherence C5, remark 5). GET /:name/activity reads
 *     only the extensions this agent installed and their jobs (F-c3e102841a).
 *   2026-11-26 — GET /:name/activity answers recorded_by_node, the node's own record of the agent's calls.
 *   2026-11-13 — GET /:name/activity reads the agent and its history through services/agent/activity-read.ts,
 *     the gate and reads aimeat_agent_activity calls (structure programme 2026-11, unit 2b).
 *   2026-10-25 — POST /refusals/decline tells the agent the "no" (secaudit2026oct22, the approval standard).
 *   2026-10-14 — The agent access check is mayActOnAgent (utils/gaii.ts): the agent itself or its own owner in person. An owner in person reached another account's agent named by its whole GAII (QA audit 2026-10-14, K1).
 *   v1.6.1 -- 2026-10-05 -- The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.6.0 -- 2026-09-30 -- POST /refusals/decline: the owner's "no", in person; GET /refusals flags
 *     a declined refusal and still returns it to the agent.
 *   v1.5.0 -- 2026-09-30 -- GET /refusals: what the node refused this agent for a missing permission,
 *     with `since` for the run window a runtime asks about (services/agent-refusals.ts).
 *   v1.4.0 -- 2026-09-29 -- TARGET-082 V4: the custom statistics records of /statistics and /quality/overview
 *     pass the caller's ContentReader (presentMemories) before their values are returned.
 *   v1.3.0 -- 2026-07-16 -- Add GET /quality/overview composite (recomputed statistics + done tasks) folding
 *     the Quality subtab's two mount reads.
 *   v1.2.0 -- 2026-07-16 -- Add GET /activity/overview composite (activity_stats + event log + directives
 *     budget + webhook + telemetry in one call) folding the Activity subtab's 5 agent-domain mount reads;
 *     ledger stays separate (different auth model). Owner-or-self via canAccess, registered before /activity.
 *   v1.1.1 -- 2026-05-31 -- /statistics: read custom metrics from the agent's GAII namespace (agent-authored) instead of the owner GHII
 *   v1.1.0 -- 2026-05-31 -- Add GET /statistics (Quality tab): recompute performance + per-context review rollups from tasks; writes public cache keys
 *   v1.0.0 -- 2026-05-20 -- Initial creation for Agent Dashboard Phase 2
 */

import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { refuseNotYours } from '../middleware/refusals.js';
import { requireAuth } from '../auth/middleware.js';
import { agentGaiiFromIdentifier, ownerGhiiOf, mayActOnAgent, agentOfCallerAccount, resolveIdentity } from '../utils/gaii.js';
import { agentEventLog } from '../services/agent/event-log.js';
import { ownReadHeld } from '../services/agent/own-work-reads.js';
import { readAgentAccess, refusalView, scopeRequestView, declineRefusals } from '../services/agent/refusals.js';
import { agentActivityFor } from '../services/agent/activity-read.js';
import { tellPermissionAnswer, closePermissionAsk } from '../services/permission-ask-notice.js';
import { requireOwnerPrincipal } from '../auth/account-security.js';
import { recomputeAndCacheStatistics } from '../services/agent/statistics.js';
import { createAgentActivityOverviewService } from '../services/db/agent-activity-overview-db-service.js';
import { createAgentQualityOverviewService } from '../services/db/agent-quality-overview-db-service.js';
import { logger } from '../utils/logger.js';
import { readerFor } from '../services/classification/reader.js';
import { presentMemories } from '../services/classification/present-memory.js';

export function agentActivityRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const activityOverviewDb = createAgentActivityOverviewService(storage);
  const qualityOverviewDb = createAgentQualityOverviewService(storage);

  /** Build GAII for the named agent under the authenticated owner */
  function resolveAgentGaii(req: Express.Request, agentName: string): string {
    const owner = req.auth!.owner as string;
    return agentGaiiFromIdentifier(agentName, owner, config.nodeId);
  }

  /** Check if current session can access this agent */
  function canAccess(req: Express.Request, agentGaii: string): boolean {
    // The agent itself, or its own owner in person: an owner naming another account's agent by its
    // whole GAII is refused (QA audit 2026-10-14, K1).
    return mayActOnAgent(req.auth, agentGaii, config.nodeId);
  }

  /* ── GET /v1/agents/:name/activity/log -- Event log drill-down (paginated) ── */
  /* NOTE: This route MUST be registered before /activity to avoid Express matching 'log' as :name */
  router.get('/v1/agents/:name/activity/log', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;
    const agentGaii = resolveAgentGaii(req, agentName);

    if (!canAccess(req, agentGaii)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }

    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const perPage = Math.min(100, Math.max(1, parseInt(req.query.per_page as string, 10) || 20));

    // The events of the agent's 100 latest tasks and its onboarding steps, newest first
    // (services/agent/event-log.ts, which the overview's first page reads too). A stopped agent's own
    // read leaves out its queued tasks' events, as its task list leaves out the tasks (coherence C5).
    const ownHeld = await ownReadHeld(storage, resolveIdentity(req.auth!, config.nodeId), agentGaii);
    const allEvents = await agentEventLog(storage, agentGaii, { ownHeld });

    // Paginate
    const total = allEvents.length;
    const start = (page - 1) * perPage;
    const paged = allEvents.slice(start, start + perPage);

    res.json(success(config.nodeId, {
      events: paged,
      pagination: {
        page,
        per_page: perPage,
        total,
        total_pages: Math.ceil(total / perPage),
      },
      ...(ownHeld ? { agent_stopped: true } : {}),
    }, [
      { description: 'Activity stats', method: 'GET', url: `/v1/agents/${agentName}/activity` },
    ]));
  });

  /* ── GET /v1/agents/:name/activity/overview -- Activity subtab composite (mount fold) ──
   *
   * The whole Activity subtab mount in ONE call: activity_stats + event log (page 1 × 50) + directives
   * budget + webhook + telemetry. Folds the five agent-domain reads the subtab fired in parallel (each
   * re-resolving + re-loading the agent); the sixth, ledger usage, stays a separate request (different
   * auth model — owner-GHII scoped / app-grant accessible). Each sub-object mirrors the exact `.data`
   * shape of the endpoint it replaces so the subtab seeds it as a drop-in. Owner-or-self via canAccess,
   * identical to the folded /activity, /webhook, /telemetry gates. Registered before /activity (a
   * 2-segment path — no shadow, mirroring the /activity/log ordering note above).
   */
  router.get('/v1/agents/:name/activity/overview', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;
    const agentGaii = resolveAgentGaii(req, agentName);

    if (!canAccess(req, agentGaii)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }

    // A stopped agent's own read: the log leaves out its queued tasks' events (event-log.ts).
    const ownHeld = await ownReadHeld(storage, resolveIdentity(req.auth!, config.nodeId), agentGaii);
    const data = await activityOverviewDb.overview(agentGaii, agent, { ownHeld });
    res.json(success(config.nodeId, { ...data, ...(ownHeld ? { agent_stopped: true } : {}) }));
  });

  /* ── GET /v1/agents/:name/refusals -- What the node refused this agent, still unresolved ──
   *
   * The calls the node answered 403 SCOPE_DENIED for a permission the agent still lacks, and what it
   * asked for and was granted at its last approval (services/agent/refusals.ts). `since` (ISO time)
   * keeps only refusals at or after it: a runtime asks this after a run with the run's start, and a
   * refusal there means the run did not do everything it tried to, whatever its exit code says.
   * Owner-or-self, like the other reads here: the agent may know what it was refused.
   */
  router.get('/v1/agents/:name/refusals', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;
    const agentGaii = resolveAgentGaii(req, agentName);
    if (!canAccess(req, agentGaii)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }
    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }
    const since = typeof req.query.since === 'string' && !Number.isNaN(Date.parse(req.query.since))
      ? new Date(req.query.since).toISOString()
      : undefined;
    const held = agent.defaultScopes ?? ['*'];
    const access = await readAgentAccess(storage, ownerGhiiOf(agentGaii), agent.name, held, since);
    res.json(success(config.nodeId, {
      agent: agentGaii,
      granted_scopes: held,
      refusals: access.refusals.map(refusalView),
      scope_request: scopeRequestView(access.request),
    }, [
      { description: 'The owner grants a permission', method: 'PATCH', url: `/v1/agents/${agentName}/scopes` },
    ]));
  });

  /* ── POST /v1/agents/:name/refusals/decline -- The owner answers "no" ──
   *
   * The owner has seen the refusals and will not give the permissions: those refusals leave the
   * owner's views and the agent still reads them, flagged `declined`, because its run was still
   * refused. `needed` limits it to the refusals that needed any of those scopes; omitted, every open
   * one. The owner in person only, like the grant it is the other answer to (PATCH .../scopes).
   */
  router.post('/v1/agents/:name/refusals/decline', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    const agentName = req.params.name as string;
    const agentGaii = resolveAgentGaii(req, agentName);
    // An agent of the caller's own account only: a whole GAII in the path named another account's
    // agent, whose refusals were declined and whose agent was told "no" (security review portion 20,
    // F-80e636f18f). Asked before the read, so the answer says nothing about another account's agent.
    if (!agentOfCallerAccount(req.auth, agentGaii, config.nodeId)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }
    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }
    const needed = (req.body as { needed?: unknown } | undefined)?.needed;
    if (needed !== undefined && (!Array.isArray(needed) || !needed.every((s) => typeof s === 'string' && s.length > 0 && s.length <= 100) || needed.length > 50)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'needed must be a list of up to 50 scope names'));
      return;
    }
    const declined = await declineRefusals(storage, agentGaii, needed as string[] | undefined);
    // The agent hears the "no" as well as reading it on its refusals (services/approval-standard.ts).
    if (declined > 0) {
      await tellPermissionAnswer({ storage, config }, agent, (needed as string[] | undefined) ?? [], 'declined', `${req.auth!.owner}@${config.nodeId}`);
      await closePermissionAsk({ storage, config }, agent, (needed as string[] | undefined) ?? [], 'declined', `${req.auth!.owner}@${config.nodeId}`);
    }
    res.json(success(config.nodeId, { agent: agentGaii, declined }, [
      { description: 'What is still refused', method: 'GET', url: `/v1/agents/${agentName}/refusals` },
    ]));
  });

  /* ── GET /v1/agents/:name/activity -- Stats + history + scheduled jobs ── */
  router.get('/v1/agents/:name/activity', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;
    const agentGaii = resolveAgentGaii(req, agentName);

    // Parse query params
    const days = Math.min(365, Math.max(1, parseInt(req.query.days as string, 10) || 30));
    const granularity = (req.query.granularity as string) === 'hourly' ? 'hourly' : 'daily';

    // Who may read (canAccess's rule), the agent and its time-series history are
    // services/agent/activity-read.ts, which aimeat_agent_activity calls too.
    const read = await agentActivityFor({ storage, config }, req.auth, agentGaii, { days, granularity });
    if (!read.ok) {
      if (read.code === 'NOT_YOURS') res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      else res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }
    const { agent, history, recorded } = read;

    // Scheduled jobs of the extensions this agent installed. Read by the installer and by each
    // extension's name in storage: it read every extension and every extension job on the node on each
    // call, the work growing with every account's (F-c3e102841a).
    const agentExtNames = (await storage.listExtensions({ installedBy: agentGaii, lean: true })).map(e => e.name);
    const agentJobs = (await Promise.all(agentExtNames.map(name => storage.listScheduledJobs({ type: 'extension', extensionName: name })))).flat();
    const scheduledJobs = agentJobs
      .map(job => ({
        id: job.id,
        name: job.name,
        type: 'aimeat' as const,
        cron: job.cron,
        enabled: job.enabled,
        extensionName: job.extensionName ?? null,
        lastRunAt: job.lastRunAt ?? null,
        lastRunResult: job.lastRunResult ?? null,
        nextRunAt: job.nextRunAt ?? null,
      }));

    res.json(success(config.nodeId, {
      activity_stats: agent.activityStats ?? null,
      history,
      scheduled_jobs: scheduledJobs,
      recorded_by_node: recorded,
    }, [
      { description: 'Event log', method: 'GET', url: `/v1/agents/${agentName}/activity/log` },
    ]));
  });

  /* ── GET /v1/agents/:name/statistics -- Quality tab rollups (recomputed from tasks) ──
   *
   * Recomputes the performance + per-context review rollups from the agent's
   * tasks (source of truth → not forgeable) and writes them to the agent
   * owner's public statistics cache keys so other agents/owners can read them
   * without recomputing. Owners can view any of their agents; an agent can view
   * itself.
   */
  router.get('/v1/agents/:name/statistics', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;
    const agentGaii = resolveAgentGaii(req, agentName);

    if (!canAccess(req, agentGaii)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }

    const stats = await recomputeAndCacheStatistics(storage, agentGaii, config.nodeId);

    // Surface any custom metrics the agent published under its statistics.custom.*
    // prefix. These are agent-authored, so they live in the AGENT's GAII
    // namespace (an agent's own memory writes land under its GAII), not the
    // owner's GHII — read from agentGaii.
    const customPrefix = `agents.${agent.name}.statistics.custom.`;
    let custom: Array<{ key: string; value: unknown; updated_at: string }> = [];
    try {
      const records = await presentMemories(readerFor({ storage, config }, req.auth), await storage.listMemory(agentGaii, { prefix: customPrefix }));
      custom = records.map(r => ({ key: r.key.slice(customPrefix.length), value: r.value, updated_at: r.updatedAt }));
    } catch (err) { logger.warn('GET /v1/agents/:name/statistics: custom metrics are optional', { error: String(err) }); }

    res.json(success(config.nodeId, {
      performance: stats.performance,
      reviews: stats.reviews,
      custom,
    }, [
      { description: 'Activity stats', method: 'GET', url: `/v1/agents/${agentName}/activity` },
    ]));
  });

  /* ── GET /v1/agents/:name/quality/overview -- Quality subtab composite (mount fold) ──
   *
   * The whole Quality subtab mount in ONE call: the recomputed statistics (performance + reviews + custom
   * metrics) AND the agent's done tasks. Folds GET /statistics + GET /tasks?status=done. Like /statistics,
   * this recomputes + caches (a write), so it is a request fold, not a pure read. Owner-or-self via
   * canAccess, identical to /statistics. Distinct 2-segment path — no shadow with /statistics or /activity.
   */
  router.get('/v1/agents/:name/quality/overview', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;
    const agentGaii = resolveAgentGaii(req, agentName);
    if (!canAccess(req, agentGaii)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }
    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }
    const data = await qualityOverviewDb.overview(readerFor({ storage, config }, req.auth), agentGaii, agent.name, config.nodeId);
    res.json(success(config.nodeId, data));
  });

  return router;
}
