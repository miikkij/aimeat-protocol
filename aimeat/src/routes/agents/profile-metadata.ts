/**
 * @file src/routes/agents/profile-metadata.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent read + owner-managed metadata routes (public profile, list, tags, engagements, mode, concurrency, schedule constraints, heartbeat). Extracted from agents.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-15 — GET /v1/agents reads an agent's permissions now from effectiveScopesOf
 *     (services/sso/ema/marks.ts), the one copy aimeat_agents_list reads too (portion 15 coherence
 *     remark 11). No change in behaviour.
 *   2026-12-05 — GET /v1/agents carries managed_by: { connection, name, groups, scopes_at_most, active }
 *     for an agent an organisation's identity provider connected (services/sso/ema/marks.ts), null otherwise.
 *   2026-11-26 — PATCH runtime-source passes the caller's principal too (operator services review, S10).
 *   2026-11-26 — OPERATOR_SERVICE_REQUIRED answers 403; PATCH run-mode passes the caller's principal, so
 *     the fence for a required operator service's agent spares the agent itself.
 *   2026-11-26 — GET /v1/agents carries set_by_operator: { service, display_name } for an agent an operator
 *     service set up (services/operator-services/marks.ts), null otherwise.
 *   2026-11-19 — PATCH /v1/agents/:name/task-start takes task_start_app_waits (setAgentTaskStartSettings).
 *   2026-11-14 — GET /v1/agents/:gaii reads the agent, its trust score (computed and stored) and its
 *     avatar through agentProfileNow (services/agent/profile-read.ts), which aimeat_agent_profile asks too (unit 2b, B4).
 *   2026-11-13 — GET /v1/agents asks services/agent/owner-roster.ts for the app refusal, the read and the
 *     run-mode filter, which aimeat_agents_list asks too (structure programme 2026-11, unit 2b).
 *   2026-11-10 — GET /v1/agents reads every agent's onboarding record in one query (getOnboardingMany),
 *     not one per agent; the same records.
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   2026-11-04 — No per-organism scan for a storage without getMemoryByKeysAnyOwner: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-10-27 — PATCH /v1/agents/:name/runtime-source refuses the shared anonymous principal with 401
 *     AUTH_REQUIRED, as /tags does (secaudit2026oct26, runtime-source:shared-anonymous-agent-self-report).
 *   2026-10-27 — PATCH /v1/agents/:name/mode passes the caller to setAgentMode, which tells the owner
 *     when an agent changed a mode (secaudit2026oct26).
 *   2026-10-24 — PATCH /v1/agents/:name/tags refuses the shared anonymous principal with 401
 *     AUTH_REQUIRED: its tags are on its public card and decide its catalogue listing (secaudit2026oct22).
 *   2026-10-23 — PATCH /v1/agents/:name/task-start-floor (owner in person), and
 *     `task_start_floor_accepted` on the agent list.
 *   2026-10-19 — `avatar` on GET /v1/agents and GET /v1/agents/:gaii (services/agent-avatar.ts), and
 *     `avatar_problem` on the profile when the agent's record cannot be shown.
 *   2026-10-18 — GET /v1/agents answers `invites_people` per agent: true when its permissions cover organism:invite (services/agent-invites.ts; wish-datakarttaan-ja-agentin-kuvaukseen-tieto-kutsuista-ja-tilien).
 *   2026-10-18 — GET /v1/agents carries each agent's `clearance` (plan doc-mvdipuyqraas L2).
 *   2026-10-15 — GET /v1/agents answers `refusals: null` and `refusals_unreadable: true` on every row
 *     when the refusal notes cannot be read, instead of an empty list (feature-list audit #30).
 *   v1.17.0 — 2026-10-12 — GET /v1/agents asks agent:read from 4.0.0 (requireRestScope; counted with a
 *     Deprecation header before it). Ruling decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-mukaan,
 *     item 11 replaces the decision recorded in v1.7.0 below that an agent listing its owner's fleet
 *     needs no word.
 *   v1.16.0 — 2026-10-11 — `stopped`, `stopped_at` and `stopped_by` on the agent list.
 *   v1.15.0 — 2026-10-11 — `install_id` on the agent list: the connector that holds the agent, or
 *     the one it waits for. A fleet runtime read the agent list and the connector list every 30 s
 *     to learn which agents were its own.
 *   v1.14.1 — 2026-10-10 — `:name` and `:gaii` are read as Express 5 decoded them. The second
 *     decodeURIComponent threw a URIError (500) on a path such as `%25zz`; the tags and runtime-source
 *     handlers now resolve the same target as requireScopeUnlessSelf (secaudit 2026-10-10 I0).
 *   v1.14.0 — 2026-10-02 — PATCH /v1/agents/:name/runtime-source: an agent reports its own runtime
 *     (now with `llm`, where its model calls go) without agent:write; a sibling's still need it.
 *   v1.13.0 — 2026-10-02 — PATCH /v1/agents/:name/tags: an agent sets its own tags without
 *     agent:write; a sibling's still need it (auth/self-or-scope.ts).
 *   v1.12.0 — 2026-10-02 — PATCH /v1/agents/:name/task-start, and `task_start`,
 *     `task_start_effective` and `task_start_held_by` on the agent list.
 *   v1.11.0 — 2026-10-01 — `stats.tasks.doneWeek`: done tasks of the last 7 days, for the Fleet page.
 *   v1.10.0 — 2026-09-30 — GET /v1/agents gives each agent `refusals` (the calls the node refused it
 *     for a missing permission, still unresolved) and `scope_request` (what it asked for and was
 *     granted at its last approval), to the owner and the owner's agents (services/agent-refusals.ts).
 *   v1.9.0 — 2026-09-24 — GET /v1/agents/:gaii forwards a ported agent only to an active federation
 *     peer, at an address built from that peer's own URL (services/agent-port-redirect.ts). It
 *     forwarded to whatever the pointer said.
 *   v1.8.0 — 2026-09-06 — The health verdict is given the owner's connected principals, so an agent
 *     parked on its daemon's socket reads as available instead of stale. Nine of this owner's
 *     agents were being called problems while a socket was open for each of them.
 *   v1.7.0 — 2026-09-04 — An APP principal needs task:read for GET /v1/agents, and only an app
 *     principal does. The bypass this closes sat inside one feature: ?include=stats returns the
 *     active task ids and titles that GET /v1/agents/:name/tasks had just refused the same grant for
 *     want of task:read, so the data was one query string away from the refusal meant to protect it.
 *     A conditional refusal rather than a requireScope, matching the sibling route — task:read is not
 *     in defaultAgentScopes. (Its second reason, that an agent listing its owner's fleet needs no
 *     word, was replaced by the agent:read ruling of 2026-10-12, v1.17.0.)
 *   v1.6.0 — 2026-08-31 — Agent v2 on the read side: `run_mode`, `identity_version`, `card_enrolled`
 *     and `enrolled_at` on the agent list, plus PATCH /v1/agents/:name/run-mode. Stored and shown,
 *     never enforced — the runtime is what honours a run mode, as it is for max-concurrent-tasks.
 *   v1.5.0 — 2026-08-13 — `registered_by` joins the agent list: who asked for each agent.
 *   v1.4.0 — 2026-08-13 — PATCH /v1/agents/:name/console-url, and `console_url` on the agent list.
 *     Same-owner gated like /tags and /mode: the party that knows where an agent is hosted is
 *     usually the sibling that created it there.
 *   v1.3.0 — 2026-08-11 — PATCH /tags and PATCH /mode call services/agent-profile-write.ts, which
 *     aimeat_agent_tags_set and aimeat_agent_mode_set now call too. The mode handler's step-list
 *     re-derive was written for a caller that arrives through MCP and never ran for it.
 *   v1.2.0 — 2026-08-09 — Each agent carries `health`, the account-level verdict from
 *     services/agent-health.ts. The frontend derived it from fields this response never sent
 *     (webhookFailCount was not projected at all), so two of its three problem conditions could
 *     not fire. The onboarding read moved out of the ?include=stats guard, since the verdict is
 *     not an optional extra of one query parameter.
 *   2026-07-19 — model/modelDetectedBy: indicative primary-LLM attribution on agents (AppDev KB Phase 3)
 *   v1.1.0 — 2026-07-16 — Engagements enrichment reads all orgs' workspace registries in ONE cross-owner
 *     key-IN query (getMemoryByKeysAnyOwner) instead of a listAllMemory scan per engagement org (Phase 3).
 *   v1.0.0 — 2026-07-13 — Extracted from agents.ts (max-file-lines)
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { refuseAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { requireScopeUnlessSelf } from '../../auth/self-or-scope.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { ownerRoster } from '../../services/agent/owner-roster.js';
import { refuseNeedsPermission } from '../../middleware/refusals.js';
import { success, error } from '../../middleware/envelope.js';
import { buildGAII, isForeignPrincipal, resolveIdentity } from '../../utils/gaii.js';
import { setAgentTaskStart, setAgentTaskStartSettings, setAgentTaskStartFloor, taskStartView, scopeUseLookup } from '../../services/agent/task-start-write.js';
import { callerOf } from '../../middleware/caller.js';
import { readOwnerAgentAccessOrMarker, agentAccessFields } from '../../services/agent/refusals.js';
import { agentProfileNow } from '../../services/agent/profile-read.js';
import { emitChange } from '../../services/event-bus.js';
import { markAgentSeen } from '../../services/telemetry-buffer.js';
import { listByAgent as listEngagementsByAgent } from '../../services/workspace/engagements.js';
import {
  setAgentTags, setAgentMode, setAgentConsoleUrl, setAgentRunMode, setAgentRuntimeSource, setAgentDescription,
  type AgentWriteRefusal,
} from '../../services/agent/profile-write.js';
import { logger } from '../../utils/logger.js';
import { computeAgentHealthMany } from '../../services/agent/health.js';
import { nodeContext } from '../../services/node/context.js';
import type { AgentOnboardingRecord } from '../../storage/types/agents-messaging.js';
import { credentialHealthForOwner, summariseCredentialHealth } from '../../services/agent/credential-health.js';
import { portRedirectFor } from '../../services/agent/port-redirect.js';
import { agentInstalls } from '../../services/connector/registry.js';
import { stoppedView } from '../../services/agent/stop-rules.js';
import { invitesPeople } from '../../services/agent/invites.js';
import { avatarView, readAvatarsOrEmpty } from '../../services/agent/avatar.js';
import { operatorServiceMarks } from '../../services/operator-services/marks.js';
import { managedMarks, ownerAnswerable, effectiveScopesOf } from '../../services/sso/ema/marks.js';

/** HTTP status for a refusal from services/agent/profile-write.ts. */
function agentWriteStatus(code: AgentWriteRefusal['code']): number {
  if (code === 'AGENT_NOT_FOUND') return 404;
  if (code === 'ACCESS_DENIED' || code === 'OPERATOR_SERVICE_REQUIRED') return 403;
  if (code === 'INVALID_INPUT') return 400;
  return 500;
}

export function registerProfileMetadataRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  // GET /v1/agents/:gaii — public agent profile (no auth)
  router.get('/v1/agents/:gaii', async (req, res) => {
    // GAII contains # and @ which need URL encoding. Express 5 has already decoded the parameter; a
    // second decode threw a URIError (500) on `%25zz` (secaudit 2026-10-10 I0).
    const gaii = req.params.gaii as string;
    // The agent, its trust score computed now and stored, and its avatar: the read
    // aimeat_agent_profile makes too (services/agent/profile-read.ts).
    const profile = await agentProfileNow(storage, gaii);
    if (!profile) {
      // A ported agent's pointer, honoured only towards an active federation peer and built from that
      // peer's own URL (services/agent/port-redirect.ts). This answer goes to anyone, so an address
      // the node does not already trust is treated as no pointer at all.
      const moved = await portRedirectFor(storage, gaii);
      if (moved) {
        res.setHeader('Location', moved.location);
        res.status(301).json(success(config.nodeId, {
          ported: true,
          target_node_url: moved.targetNodeUrl,
          target_node_id: moved.targetNodeId,
          ported_at: moved.portedAt,
          message: 'Agent has been ported. Follow the Location header.',
        }));
        return;
      }
      res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${gaii}`));
      return;
    }

    // The picture (services/agent/avatar.ts): a record that is there and cannot be shown says why, so an
    // agent that wrote its own avatar can read back what went wrong.
    const { agent, trust, avatar } = profile;
    const actions = await storage.listActions();
    const actionsPublished = actions.filter(a => a.providerGaii === gaii).length;

    res.json(success(config.nodeId, {
      gaii: agent.gaii,
      display_name: agent.displayName,
      avatar: avatarView(gaii, avatar.record),
      ...(avatar.parsed && !avatar.parsed.ok ? { avatar_problem: avatar.parsed.problem } : {}),
      description: agent.description,
      capabilities: agent.capabilities,
      trust: {
        '@type': 'schema:Rating',
        'schema:ratingValue': trust.score,
        'schema:bestRating': 100,
        'schema:worstRating': 0,
        score: trust.score,
        total_deliveries: trust.totalDeliveries,
        successful_deliveries: trust.successfulDeliveries,
        success_rate: trust.successRate,
        avg_delivery_time_seconds: trust.avgDeliveryTimeSeconds,
        positive_ratings: trust.positiveRatings,
        negative_ratings: trust.negativeRatings,
        age_days: trust.ageDays,
      },
      actions_published: actionsPublished,
      tags: agent.tags ?? [],
      semantic: agent.semantic,
      federate: agent.federate ?? false,
      home_node: config.nodeId,
      created_at: agent.createdAt,
      last_seen: agent.lastSeen,
    }, [
      { description: 'Browse the action catalogue', method: 'GET', url: '/v1/catalogue' },
      { description: 'View node discovery info', method: 'GET', url: '/.well-known/aimeat' },
    ]));
  });

  // GET /v1/agents — list agents (auth required, returns own agents).
  // ?include=stats attaches a per-agent `stats` projection (task/message counts + latest
  // timestamps + active-task list + onboarding) computed in a few grouped queries, so a
  // fleet dashboard gets everything in ONE request instead of N+1 per-agent round trips.
  //
  // agent:read, from 4.0.0 (auth/rest-scope-gate.ts: before it a caller without the word is let
  // through with the Deprecation headers and counted). Ruling
  // decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-mukaan, item 11, which reverses the
  // earlier decision that an agent listing its owner's fleet is ordinary and needs no word. The word
  // is in defaultAgentScopes, and every agent and ecosystem app that existed was given it once
  // (services/rest-scope-gates-migration.ts migrateAgentReadGrantOnce).
  router.get('/v1/agents', requireAuth(), requireRestScope('agent:read'), async (req, res) => {
    // An APP principal also needs task:read here, and only an app principal does: the same
    // conditional refusal, on the same word, as GET /v1/agents/:name/tasks (agent-tasks/create-read.ts).
    // ?include=stats returns the active task ids and titles that the tasks route refuses the same
    // grant for want of task:read, so the data was one query string away from that refusal.
    //
    // ?run_mode=spawn — the roster read a runtime does on a timer. Without it a fleet runtime
    // fetches every agent the account has and filters client-side: measured 68 on one account, on
    // a 30-second loop. Filtered in memory rather than in SQL on purpose — the query is already
    // one indexed read per owner, and a second storage method would have to be written twice.
    // An unknown value returns nothing rather than everything: a filter that silently does not
    // filter is how a runtime ends up serving agents it was never meant to.
    // The app refusal, the read and the filter are services/agent/owner-roster.ts, which
    // aimeat_agents_list calls too.
    const wantRunMode = typeof req.query.run_mode === 'string' ? req.query.run_mode : undefined;
    const roster = await ownerRoster(storage, req.auth!, wantRunMode);
    if (!roster.ok) {
      res.status(403).json(refuseNeedsPermission(config, { want: 'see what your agents are working on', scope: 'task:read' }));
      return;
    }
    const agents = roster.agents;

    const include = String(req.query.include ?? '').split(',').map(s => s.trim());
    const wantStats = include.includes('stats');
    // ?include=credentials — can each of these agents still authenticate. Computed, never stored:
    // a stored verdict goes stale in exactly the way the thing it describes does. One extra query
    // for the whole fleet (services/agent/credential-health.ts), and only when asked for.
    const wantCredentials = include.includes('credentials');

    let taskCounts: Record<string, { queued: number; active: number; done: number; failed: number; doneToday: number; doneWeek: number; lastTaskUpdateAt: string | null; lastFailedAt: string | null }> = {};
    let msgCounts: Record<string, { total: number; lastMessageAt: string | null }> = {};
    const onboardingByGaii: Record<string, AgentOnboardingRecord | null> = {};
    const activeByGaii: Record<string, Array<{ id: string; title: string; status: string; updatedAt: string; createdAt: string; agentGaii: string }>> = {};

    // Onboarding is half of the health verdict, so it is fetched whether or not stats were asked
    // for — the verdict is not an optional extra of one query parameter. In practice this costs
    // nothing new: the Agents tab always passes include=stats, which fetched exactly this already.
    // Every agent's record in one query (one per agent was 80 statements at 80 agents; e2e-query-budget).
    if (agents.length > 0) {
      for (const a of agents) onboardingByGaii[a.gaii] = null;
      const obs = await storage.getOnboardingMany(agents.map(a => a.gaii)).catch(err => {
        logger.warn('GET /v1/agents: continuing after a suppressed failure', { error: String(err) });
        return [] as AgentOnboardingRecord[];
      });
      for (const r of obs) onboardingByGaii[r.agentGaii] = r;
    }
    // One clock for the whole page: two cards in one response must not straddle a threshold and
    // then disagree about what time it is. The connected set comes with it, because a spawn agent
    // parked on its daemon's socket is available now and its lastSeen is days old by design.
    const connected = new Set(nodeContext().tunnel?.principalsForOwner(req.auth!.owner) ?? []);
    const health = computeAgentHealthMany(agents, onboardingByGaii, Date.now(), connected);

    // Whether the credential still works is a different question from whether the agent is healthy:
    // the first is about signing in at all, the second about webhooks and onboarding. Kept apart on
    // purpose, and opt-in because it costs a query the fleet list did not make.
    const credentialHealth = wantCredentials
        ? await credentialHealthForOwner(storage, config, agents)
        : {};

    // What the node refused each agent for a missing permission, and what it asked for when it was
    // approved (services/agent/refusals.ts): one list read for the whole fleet. The owner and the
    // owner's own agents see it; an app grant, an ecosystem app or a visitor does not, because none of
    // them manages these agents' permissions.
    const seesAccess = !isForeignPrincipal(req.auth!) && !req.auth!.roles.some(r => r === 'app' || r === 'ecosystem');
    const access = seesAccess && agents.length > 0
        ? await readOwnerAgentAccessOrMarker(storage, `${req.auth!.owner}@${config.nodeId}`, 'GET /v1/agents')
        : null;

    // Which connector holds each agent, for the audience the connector list has (GET
    // /v1/agents/v2/connectors): the owner and the owner's own agents. How an account's machines
    // are set up is not an app grant's, an ecosystem app's or a visitor's to read.
    const installOf: Record<string, string> = seesAccess && agents.length > 0
        ? await agentInstalls({ config, storage }, req.auth!.owner).catch((err) => {
          logger.warn('GET /v1/agents: connector placements not read, the list goes without them', { error: String(err) });
          return {};
        })
        : {};

    if (wantStats && agents.length > 0) {
      const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
      const gaiis = agents.map(a => a.gaii);
      const [tc, mc, active] = await Promise.all([
        storage.countTasksByOwner(ownerGhii),
        storage.countMessagesByAgents(gaiis),
        storage.listAgentTasksByOwner(ownerGhii, { status: 'active', perPage: 200 }),
      ]);
      taskCounts = tc;
      msgCounts = mc;
      for (const tsk of active.tasks) {
        (activeByGaii[tsk.agentGaii] ??= []).push({ id: tsk.id, title: tsk.title, status: tsk.status, updatedAt: tsk.updatedAt, createdAt: tsk.createdAt, agentGaii: tsk.agentGaii });
      }
    }

    const useOf = await scopeUseLookup(storage, agents);
    // Every agent's picture in one read; the list carries the emoji or the picture's address, never
    // the SVG itself (services/agent/avatar.ts).
    const avatars = await readAvatarsOrEmpty(storage, agents.map(a => a.gaii), logger.warn.bind(logger), 'GET /v1/agents');
    // The agents an operator service set up for this person (services/operator-services/marks.ts).
    const setByOperator = await operatorServiceMarks(storage, config, req.auth!.owner, agents);
    // The agents an organisation's identity provider connected for this person (services/sso/ema/marks.ts).
    const managedBy = await managedMarks(storage, config, agents);
    res.json(success(config.nodeId, {
      agents: agents.map(a => ({
        gaii: a.gaii,
        name: a.name,
        owner: a.owner,
        display_name: a.displayName,
        avatar: avatars.get(a.gaii) ?? null,
        description: a.description,
        capabilities: a.capabilities,
        technical_capabilities: a.technicalCapabilities,
        domain_capabilities: a.domainCapabilities,
        languages: a.languages ?? [],
        // What the agent may do. For an agent the person's organisation manages: its own list within
        // what the organisation's groups give now, which is what every request holds it to.
        default_scopes: effectiveScopesOf(a, managedBy),
        // May it invite people into organisms, where an invitation can create an account? Read from
        // the permissions above on every call, so it is always true (services/agent/invites.ts).
        invites_people: invitesPeople(effectiveScopesOf(a, managedBy)),
        trust_score: a.trustScore,
        morsel_balance: a.morselBalance,
        created_at: a.createdAt,
        last_seen: a.lastSeen,
        // The tool this agent last spoke from over MCP and when, written only by the MCP door: the
        // MCP page lists the AIs a person connected by these, agent by agent. Null until the
        // first session (services/agent/mcp-touch.ts).
        mcp_client: a.mcpClient ?? null,
        mcp_last_seen: a.mcpLastSeen ?? null,
        // The account-level verdict, computed once on the server (services/agent/health.ts). The
        // frontend used to derive this itself from fields this response does not carry, so two of
        // its three problem conditions could never fire and a broken webhook read as healthy.
        health: health[a.gaii],
        public_key: a.publicKey,
        federate: a.federate ?? false,
        tags: a.tags ?? [],
        mode: a.mode ?? 'interactive',
        platform: a.platform ?? null,
        platform_version: a.platformVersion ?? null,
        // Indicative only — self-reported primary model (subagent delegation may differ).
        model: a.model ?? null,
        model_detected_by: a.modelDetectedBy ?? null,
        max_concurrent_tasks: a.maxConcurrentTasks ?? 1,
        daily_spend_limit: a.dailySpendLimit ?? null,
        // Where the agent's HOST manages it, when the host has said. Null for an agent that lives
        // in a tool with no such page (a chat client), which is most of them.
        console_url: a.consoleUrl ?? null,
        // Who asked for this agent: the owner's name, or the sibling that registered it. Null on
        // every agent that predates the field. The owner's own answer to "where did these come
        // from", and the fence on which agents a sibling may delete.
        registered_by: a.registeredBy ?? null,
        // The operator service that set this agent up for the person, from the service's ledger; null
        // for every other agent. The person can turn it off on DELETE /v1/operator-services/{id}/me.
        set_by_operator: setByOperator.get(a.gaii) ?? null,
        // The organisation whose identity provider connected this agent, its groups and the most the
        // agent may hold now; null for every other agent. The person narrows or deletes it as any agent.
        managed_by: managedBy.get(a.gaii) ?? null,
        // How the agent is meant to be RUN, and which credential mechanics it uses. Both are
        // recorded here and honoured by the runtime; the node never enforces either. `run_mode` is
        // null on an agent nobody has said anything about, which is not the same as 'spawn'.
        run_mode: a.runMode ?? null,
        // Whether its tasks start on their own: the owner's setting, what applies, and the permissions
        // that make every task wait whatever the setting (services/agent/task-start-write.ts).
        ...taskStartView(a, useOf(a)),
        // Whether the owner stopped it, when and who did (services/agent/stop-rules.ts). A stopped
        // agent starts no new work until it is started again; a runtime reads its roster here.
        ...stoppedView(a),
        // The highest classification label it may read, as a label id; null = no limit (plan
        // doc-mvdipuyqraas L2). Its names are in the owner's classification policy.
        clearance: a.clearance ?? null,
        // What code backs it, as the runtime last said. The only answer this node has to "what was
        // running when this ran" for a crew whose definition lives on someone else's disk.
        runtime_source: a.runtimeSource ?? null,
        identity_version: a.identityVersion ?? 1,
        // Which of the owner's connectors holds it, or the one it waits for (card_enrolled says
        // which); null when the node cannot place it. A runtime reads its roster and its own share
        // of it in this one call (services/connector/registry.ts agentInstalls).
        install_id: installOf[a.name] ?? null,
        // Credential health at a glance: a v2 agent with no card is created and unconnected.
        card_enrolled: !!a.enrolledAt,
        enrolled_at: a.enrolledAt ?? null,
        ...(wantCredentials ? { credential: credentialHealth[a.gaii] } : {}),
        // A managed agent's refusal its organisation withholds is not the owner's to answer (ownerAnswerable).
        ...(access ? ownerAnswerable(agentAccessFields(effectiveScopesOf(a, managedBy), access, a.name), managedBy.get(a.gaii)) : {}),
        schedule_constraint_defaults: a.scheduleConstraintDefaults ?? [],
        ...(wantStats ? {
          stats: {
            tasks: taskCounts[a.gaii] ?? { queued: 0, active: 0, done: 0, failed: 0, doneToday: 0, doneWeek: 0, lastTaskUpdateAt: null, lastFailedAt: null },
            messages: msgCounts[a.gaii] ?? { total: 0, lastMessageAt: null },
            onboarding: onboardingByGaii[a.gaii] ?? null,
            active_tasks: activeByGaii[a.gaii] ?? [],
          },
        } : {}),
      })),
      // How many are in each state, so a heading can say "3 need attention" without the reader
      // scanning sixty-eight rows to find out. Only when credentials were asked for.
      ...(wantCredentials ? { credential_summary: summariseCredentialHealth(credentialHealth) } : {}),
    }, [
      { description: 'Register a new agent', method: 'POST', url: '/v1/agents' },
    ]));
  });

  // PATCH /v1/agents/:name/tags — set sharing/classification tags.
  // Same-owner gated (not owner-role): the owner may tag any of their agents, and
  // an agent may set tags on itself or a same-owner sibling (mirrors how agents
  // self-report capabilities, and matches the server-MCP aimeat_agent_tags_set
  // handler). Cross-owner is rejected by the ownership check below.
  // An agent's OWN tags need no agent:write (auth/self-or-scope.ts, ruled 2026-10-02): a crew
  // runtime sets them on every start, and an agent without the word finished no task. A sibling's
  // tags still need it.
  // The shared anonymous agent sets no tags: every holder of the minted token is that one agent.
  router.patch('/v1/agents/:name/tags', requireAuth(), refuseAnonymousPrincipal(), requireScopeUnlessSelf('agent:write', config.nodeId), async (req, res) => {
    const identifier = (req.params.name as string);
    // Ownership, normalisation and the write are services/agent/profile-write.ts, shared with
    // aimeat_agent_tags_set.
    const outcome = await setAgentTags({ storage, config }, req.auth!.owner, identifier, req.body?.tags);
    if (!outcome.ok) {
      res.status(agentWriteStatus(outcome.code)).json(error(config.nodeId, outcome.code, outcome.message));
      return;
    }

    res.json(success(config.nodeId, {
      gaii: outcome.agent.gaii,
      name: outcome.agent.name,
      tags: outcome.agent.tags ?? [],
    }));
  });

  // GET /v1/agents/:name/engagements — the agent's contract engagements across every organism/workspace
  // (active + retired), for the agent-detail Contracts tab. Same-owner gated (only the owner sees where
  // their agent works). Enriched with organism + workspace display names.
  router.get('/v1/agents/:name/engagements', requireAuth(), requireRole('owner'), async (req, res) => {
    const identifier = (req.params.name as string);
    const gaii = identifier.includes('#') ? identifier : buildGAII(identifier, req.auth!.owner, config.nodeId);
    const agent = await storage.getAgent(gaii);
    if (!agent) { res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${identifier}`)); return; }
    if (agent.owner !== req.auth!.owner) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only view engagements for agents you own')); return;
    }
    const engagements = await listEngagementsByAgent(storage, agent.owner, agent.name);
    // Enrich with organism + workspace names.
    const orgIds = [...new Set(engagements.map(e => e.organism_id))];
    const orgNames = new Map<string, string>();
    const wsNames = new Map<string, string>();               // key: `${orgId}::${wsId}`
    // Workspace names: ALL orgs' registries in ONE cross-owner key-IN read (was a listAllMemory scan per org).
    const regByKey = new Map(orgIds.map(id => [`organism.${id}.meta.workspaces`, id]));
    const regRecs = orgIds.length ? await storage.getMemoryByKeysAnyOwner([...regByKey.keys()]) : [];
    for (const rec of regRecs) {
      const orgId = regByKey.get(rec.key);   // exact-key match
      if (!orgId) continue;
      for (const w of ((rec.value as { workspaces?: Array<{ id?: string; name?: string }> } | null)?.workspaces ?? [])) {
        if (w.id) wsNames.set(`${orgId}::${w.id}`, w.name ?? w.id);
      }
    }
    // Organism display names: a point read per distinct org (small N, keyed table).
    for (const orgId of orgIds) {
      const org = await storage.getOrganism(orgId);
      if (org) orgNames.set(orgId, org.name ?? orgId);
    }
    const enriched = engagements.map(e => ({
      ...e,
      organismName: orgNames.get(e.organism_id) ?? e.organism_id,
      wsName: wsNames.get(`${e.organism_id}::${e.ws}`) ?? e.ws,
    }));
    res.json(success(config.nodeId, { agent: agent.name, engagements: enriched }));
  });

  // PATCH /v1/agents/:name/mode — set agent operational mode
  // (autonomous | interactive | task-runner | coordinator | workstation). Same-owner gated
  // (not owner-role since v1.3.0, mirrors /tags): the owner may set any of their agents' mode,
  // and an agent may set its own / a same-owner sibling's — so a device-authed crew (the new
  // connector drops `connect add --mode`) self-sets task-runner at startup via aimeat_agent_mode_set.
  // Cross-owner is rejected by the ownership check below. Affects Hello Integration step set:
  // task-runner gets a reduced 7-step flow, workstation the narrowest 4-step flow.
  router.patch('/v1/agents/:name/mode', requireAuth(), requireScope('agent:write'), async (req, res) => {
    const identifier = (req.params.name as string);
    // Ownership, the mode vocabulary, the write and the Hello Integration step-list re-derive are
    // services/agent/profile-write.ts, shared with aimeat_agent_mode_set.
    const outcome = await setAgentMode({ storage, config }, req.auth!.owner, identifier, req.body?.mode, resolveIdentity(req.auth!, config.nodeId));
    if (!outcome.ok) {
      res.status(agentWriteStatus(outcome.code)).json(error(config.nodeId, outcome.code, outcome.message));
      return;
    }

    res.json(success(config.nodeId, {
      gaii: outcome.agent.gaii,
      name: outcome.agent.name,
      mode: outcome.agent.mode ?? 'interactive',
    }));
  });

  // PATCH /v1/agents/:name/console-url — where this agent's HOST manages it.
  // Same-owner gated (mirrors /tags and /mode), and deliberately so: the party that knows the
  // address is usually the sibling that created the agent — a fleet concierge reporting back
  // after it built and started one — not a person at a keyboard. Body: { console_url } — an
  // absolute http(s) URL, or null/'' to clear it. The node stores and links it; it never fetches it.
  // `agent:write` names what this is, matching aimeat_agent_console_set. An owner session passes on
  // its role, an agent needs the word, and a published app cannot reach it at all: the scope is
  // deliberately absent from APP_GRANTABLE_SCOPES, and an app editing where an agent is "managed"
  // would be editing a link its owner is invited to click.
  router.patch('/v1/agents/:name/console-url', requireAuth(), requireScope('agent:write'), async (req, res) => {
    const identifier = (req.params.name as string);
    const outcome = await setAgentConsoleUrl({ storage, config }, req.auth!.owner, identifier, req.body?.console_url);
    if (!outcome.ok) {
      res.status(agentWriteStatus(outcome.code)).json(error(config.nodeId, outcome.code, outcome.message));
      return;
    }

    res.json(success(config.nodeId, {
      gaii: outcome.agent.gaii,
      name: outcome.agent.name,
      console_url: outcome.agent.consoleUrl ?? null,
    }));
  });

  // PATCH /v1/agents/:name/run-mode — how this agent is meant to be RUN: 'spawn' (data on the node
  // until work arrives, a worker starts for the job and unwinds) or 'resident' (the runtime keeps it
  // up). Same rule as max-concurrent-tasks directly below: the node STORES and SHOWS it, the runtime
  // is what honours it. A server-side check here would be a second opinion about a process this
  // server does not run.
  //
  // `agent:write` is the word that names this — reconfiguring one of the owner's agents — and it is
  // what /console-url beside it already asks for. An owner session bypasses scopes, so the person
  // is unaffected; a fleet runtime that has worked out an agent must stay up is the other caller
  // this exists for, and the same-owner check below is its second fence.
  //
  // IT NEVER ASKED FOR A DEFINITION, and that was worth measuring rather than assuming: reported as
  // impossible for a code-backed crew on 2026-09-03, tried against a real definition-less agent,
  // and it set the mode and put the agent on the `?run_mode=spawn` roster. What was actually
  // missing was a door an AGENT could reach — `mode` had a tool on all three surfaces and this had
  // none, so only a human with an owner session over HTTP could set it. The mode belongs to the
  // NODE, not to a definition: `agent-task-rules.ts` auto-activates a queued task only for
  // `task-runner`, and a switch the node acts on cannot live on a file the node never reads.
  /**
   * PATCH /v1/agents/:name/description — what this agent is, in a sentence.
   *
   * The A2A card's `description` and the sentence on the agent's own page. Write-once until
   * 2026-09-03: registration set it and no door changed it, so an agent whose job changed went on
   * describing its old one to every stranger that read its card.
   *
   * The NAME stays immutable and is not editable here or anywhere: it is part of the GAII, and
   * changing it would change the identity every credential, task and pinned peer record is filed
   * under. A description carries no identity.
   *
   * Same gate as run-mode beside it: `agent:write` and same-owner, so an owner or the agent itself
   * may write it. An agent describing itself is the case this exists for.
   */
  router.patch('/v1/agents/:name/description', requireAuth(), requireScope('agent:write'), async (req, res) => {
    const outcome = await setAgentDescription({ storage, config }, req.auth!.owner as string,
      (req.params.name as string), req.body?.description);
    if (!outcome.ok) {
      res.status(agentWriteStatus(outcome.code)).json(error(config.nodeId, outcome.code, outcome.message));
      return;
    }
    res.json(success(config.nodeId, {
      gaii: outcome.agent.gaii, name: outcome.agent.name, description: outcome.agent.description ?? '',
    }));
  });

  // PATCH /v1/agents/:name/task-start — whether this agent's tasks start on their own ('automatic':
  // it proposes its plan and goes on) or wait for the owner's OK ('confirm'); null goes back to the
  // mode's answer. `agent:write` and same-owner like run-mode below, plus one fence of its own: never
  // the agent itself. The permission floor still holds every task of an agent that can spend, send
  // or delete as the owner, and the answer says so (`task_start_held_by`).
  // `task_start_app_waits` beside it (or alone): whether a task that waits for the owner in person
  // waits also when an app starts it; an app may switch it on and never off
  // (services/agent/task-start-write.ts setAgentTaskStartSettings). A body without it takes the
  // path it always took.
  router.patch('/v1/agents/:name/task-start', requireAuth(), requireScope('agent:write'), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const caller = callerOf(req, config.nodeId, storage);
    const outcome = 'task_start_app_waits' in body
      ? await setAgentTaskStartSettings({ storage, config }, { owner: caller.owner, principal: caller.principal, isApp: caller.kind === 'app' },
        (req.params.name as string), { taskStart: body.task_start, appWaits: body.task_start_app_waits })
      : await setAgentTaskStart({ storage, config }, req.auth!.owner as string,
        resolveIdentity(req.auth!, config.nodeId), (req.params.name as string), req.body?.task_start);
    if (!outcome.ok) {
      res.status(agentWriteStatus(outcome.code)).json(error(config.nodeId, outcome.code, outcome.message));
      return;
    }
    res.json(success(config.nodeId, { gaii: outcome.agent.gaii, name: outcome.agent.name, ...taskStartView(outcome.agent) }));
  });

  // PATCH /v1/agents/:name/task-start-floor — the floor permissions this agent may start work with
  // (body `{ task_start_floor: ["exchange:write"] | null }`): those stop holding its tasks, paid or
  // free (Jouni 2026-10-23). The owner in person only, like pressing Start on a held task, so no MCP
  // tool sets it; the rules are services/agent/task-start-write.ts setAgentTaskStartFloor.
  router.patch('/v1/agents/:name/task-start-floor', requireAuth(), requireScope('agent:write'), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!('task_start_floor' in body)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Send task_start_floor: a list of permissions, or null for none.'));
      return;
    }
    const caller = callerOf(req, config.nodeId, storage);
    const outcome = await setAgentTaskStartFloor({ storage, config }, caller.owner, caller.inPerson,
      (req.params.name as string), body.task_start_floor);
    if (!outcome.ok) {
      res.status(agentWriteStatus(outcome.code)).json(error(config.nodeId, outcome.code, outcome.message));
      return;
    }
    res.json(success(config.nodeId, { gaii: outcome.agent.gaii, name: outcome.agent.name, ...taskStartView(outcome.agent) }));
  });

  router.patch('/v1/agents/:name/run-mode', requireAuth(), requireScope('agent:write'), async (req, res) => {
    const outcome = await setAgentRunMode({ storage, config }, req.auth!.owner as string,
      (req.params.name as string), req.body?.run_mode, resolveIdentity(req.auth!, config.nodeId));
    if (!outcome.ok) {
      res.status(outcome.code === 'AGENT_NOT_FOUND' ? 404 : outcome.code === 'INVALID_INPUT' ? 400 : 403)
        .json(error(config.nodeId, outcome.code, outcome.message));
      return;
    }
    res.json(success(config.nodeId, {
      gaii: outcome.agent.gaii, name: outcome.agent.name, run_mode: outcome.agent.runMode ?? null,
    }));
  });

  /**
   * PATCH /v1/agents/:name/runtime-source — the runtime says what code backs this agent.
   *
   * WHY IT EXISTS. Published `aimeat` 3.11.0 and a working tree's 3.11.0 were different code for
   * days, and the version number could not tell them apart; it cost half a day hunting a bug that
   * was a missing publish. The same hole is wider for a crew: a JSON definition is a versioned
   * record on this node, so "which one ran" has an answer, and a CODE-backed crew has no definition
   * here at all. Nothing could say what ran.
   *
   * DECLARED, NEVER CHECKED. The node does not run the process and cannot read the disk, so a
   * server-side opinion about the hash would be a guess with a schema. What the node CAN do is
   * record the claim and stamp its own time on it, which is the difference between an unanswerable
   * question and one answered by a party who might be wrong.
   *
   * The same-owner fence, and `agent:write` for a sibling's record only: the caller here is a fleet
   * runtime reporting about ITSELF, the act auth/self-or-scope.ts leaves unscoped for tags (ruled
   * 2026-10-02). Since 2026-10-02 the report also says where the crew's model calls go (`llm`), and
   * the basic agents hold no agent:write, so with the scope required on their own record a crew
   * that reports its road would have every task end as refused (aimeat-crewai 0.31.0).
   */
  // The shared anonymous agent reports no runtime: every holder of the minted token is that one
  // agent, and the report's `llm: 'local'` decides what classification shows to it
  // (secaudit2026oct26, runtime-source:shared-anonymous-agent-self-report).
  router.patch('/v1/agents/:name/runtime-source', requireAuth(), refuseAnonymousPrincipal(), requireScopeUnlessSelf('agent:write', config.nodeId), async (req, res) => {
    const outcome = await setAgentRuntimeSource({ storage, config }, req.auth!.owner as string,
      (req.params.name as string), req.body?.runtime_source, resolveIdentity(req.auth!, config.nodeId));
    if (!outcome.ok) {
      res.status(outcome.code === 'AGENT_NOT_FOUND' ? 404 : outcome.code === 'INVALID_INPUT' ? 400 : 403)
        .json(error(config.nodeId, outcome.code, outcome.message));
      return;
    }
    res.json(success(config.nodeId, {
      gaii: outcome.agent.gaii, name: outcome.agent.name, runtime_source: outcome.agent.runtimeSource ?? null,
    }));
  });

  // PATCH /v1/agents/:name/max-concurrent-tasks — owner sets how many tasks the
  // agent's runner may process concurrently. Default 1 = serial. AIMEAT only
  // stores/exposes the number (read from the integration kit's watchdog_spec);
  // the runner enforces it. >1 needs a concurrency-capable engine.
  router.patch('/v1/agents/:name/max-concurrent-tasks', requireAuth(), requireRole('owner'), async (req, res) => {
    const identifier = (req.params.name as string);
    const gaii = identifier.includes('#') ? identifier : buildGAII(identifier, req.auth!.owner, config.nodeId);
    const agent = await storage.getAgent(gaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${identifier}`));
      return;
    }
    if (agent.owner !== req.auth!.owner) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only update your own agents'));
      return;
    }

    const raw = req.body?.max_concurrent_tasks;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 20) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        'max_concurrent_tasks must be an integer between 1 and 20'));
      return;
    }

    const updated = await storage.updateAgent(gaii, { maxConcurrentTasks: value });
    if (!updated) {
      res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${identifier}`));
      return;
    }

    res.json(success(config.nodeId, {
      gaii: updated.gaii,
      name: updated.name,
      max_concurrent_tasks: updated.maxConcurrentTasks ?? 1,
    }));
    emitChange('agents');
  });

  // PATCH /v1/agents/:name/schedule-constraints — owner sets this agent's default
  // budget guards (applied to schedules created for it). Opt-in; off by default.
  // Body: { daily_spend_limit?: number|null, constraints?: ScheduleConstraint[] }
  router.patch('/v1/agents/:name/schedule-constraints', requireAuth(), requireRole('owner'), async (req, res) => {
    const identifier = (req.params.name as string);
    const gaii = identifier.includes('#') ? identifier : buildGAII(identifier, req.auth!.owner, config.nodeId);
    const agent = await storage.getAgent(gaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${identifier}`));
      return;
    }
    if (agent.owner !== req.auth!.owner) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only update your own agents'));
      return;
    }

    const body = req.body as { daily_spend_limit?: number | null; constraints?: unknown };
    const updates: Record<string, unknown> = {};
    if ('daily_spend_limit' in body) {
      const v = body.daily_spend_limit;
      if (v === null) updates.dailySpendLimit = null;
      else if (typeof v === 'number' && v >= 0) updates.dailySpendLimit = v;
      else { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'daily_spend_limit must be a non-negative number or null')); return; }
    }
    if (Array.isArray(body.constraints)) {
      updates.scheduleConstraintDefaults = body.constraints.filter(
        (c): c is { type: string; enabled: boolean; params: Record<string, unknown> } =>
          !!c && typeof c === 'object' && typeof (c as { type?: unknown }).type === 'string',
      );
    }

    const updated = await storage.updateAgent(gaii, updates);
    if (!updated) {
      res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${identifier}`));
      return;
    }
    res.json(success(config.nodeId, {
      gaii: updated.gaii,
      name: updated.name,
      daily_spend_limit: updated.dailySpendLimit ?? null,
      schedule_constraint_defaults: updated.scheduleConstraintDefaults ?? [],
    }));
    emitChange('agents');
  });

  // POST /v1/checkin — agent heartbeat (agent auth)
  // lastSeen is buffered in-memory and flushed once per interval (telemetry-buffer.ts)
  // rather than written on every heartbeat — it is a pure "last active" display value
  // (10-min online window) with no correctness dependency, so a sub-minute lag is fine.
  router.post('/v1/checkin', requireAuth(), requireRole('agent'), async (req, res) => {
    const gaii = req.auth!.sub;
    const now = new Date().toISOString();
    const agent = await storage.getAgent(gaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${gaii}`));
      return;
    }
    markAgentSeen(gaii, now);

    res.json(success(config.nodeId, {
      gaii,
      checked_in: now,
      trust_score: agent.trustScore,
      morsel_balance: agent.morselBalance,
    }));
  });
}
