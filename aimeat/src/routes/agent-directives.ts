/**
 * @file agent-directives.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST endpoints for agent directives (three-layer: system + owner + agent)
 * @structure
 *   - GET    /v1/agents/:name/directives      -- Get merged directives
 *   - PUT    /v1/agents/:name/directives      -- Upsert agent-level directives
 *   - DELETE /v1/agents/:name/directives      -- Reset agent directives to defaults
 *   - GET    /v1/owner/agent-defaults         -- Get owner-level defaults
 *   - PUT    /v1/owner/agent-defaults         -- Upsert owner defaults
 * @version-history
 *   2026-12-25 — The owner's defaults are stored only while the account stands (security review portion 58, C1).
 *   2026-12-25 — PUT and DELETE are open to the owner's other agents holding agent:write, never to the agent
 *     itself; the writes are services/agent/directives-write.ts (security review, item E1.2).
 *   2026-12-23 — The owner layer ends with the learned rules the owner approved (services/learned-rules/).
 *   2026-12-16 — The agent named in the path is read with pathAgentGaii and agentFromPath
 *     (routes/agents/agent-path.ts) instead of a local resolver; the answers are unchanged (security review
 *     portion 20, coherence remark 1).
 *   2026-12-16 — PUT writes only the sections the body names, in one storage statement
 *     (patchAgentDirectives): it read the record, merged and wrote it all back, so two saves of
 *     different sections at once lost one (security review portion 20, F-19ece15f24).
 *   2026-12-03 — GET carries the written rules of the agent's workplace, its organism's and its
 *     workspace's, after the node's (services/organism/agent-policy.ts).
 *   2026-11-26 — PUT refuses budget_limits on a required operator service's agent with 403
 *     OPERATOR_SERVICE_REQUIRED; purpose, rules, memory areas and resources stay the person's
 *     (services/operator-services/required.ts).
 *   2026-10-14 — The agent access check is mayActOnAgent (utils/gaii.ts): the agent itself or its own owner in person. An owner in person reached another account's agent named by its whole GAII (QA audit 2026-10-14, K1).
 *   v1.8.1 -- 2026-10-05 -- The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.8.0 -- 2026-09-04 -- An APP principal needs task:read to read an agent's directives, and only
 *     an app principal does. Same shape and same word as GET /v1/agents/:name/tasks: a conditional
 *     refusal in the handler rather than a requireScope, because task:read is not in
 *     defaultAgentScopes and a middleware would refuse the owner's own agents from reading the rules
 *     they exist to follow. What an app grant reached before was the owner's rules for the agent,
 *     the memory key prefixes it is pointed at, its shared tags and its token budget, on whatever
 *     single word the consent screen showed.
 *   v1.7.0 -- 2026-08-01 -- TARGET-058 Phase 4: the AI-transparency convention ships as a SYSTEM-layer
 *     directive, so declaring provenance is part of what an agent agrees to rather than something
 *     buried in a tool schema. Appended after the operator's configurable principles rather than
 *     added to their default: an operator who sets AIMEAT_AGENT_SYSTEM_PRINCIPLES would otherwise
 *     silently drop it, and a convention agents stop being told about is not a convention.
 *   v1.6.0 -- 2026-07-28 -- Drop the dead `enterprise` directive layer with the edition seam: the
 *     merge has been system + owner + agent for a while and `enterprise_locked` was always false,
 *     so the field is gone rather than lingering as a promise the response cannot keep.
 *   v1.1.0 -- 2026-05-23 -- Add webhook dispatch for directive.updated events
 *   v1.2.0 -- 2026-05-28 -- Include owner-managed shared memory tags in directive reads
 *   v1.3.0 -- 2026-05-31 -- PUT now MERGES instead of full-replace: fields omitted
 *     from the request body are preserved from the existing record (detected via
 *     raw body keys, since the Zod schema defaults would otherwise blank them).
 *     Fixes tabs clobbering each other's directives sections (e.g. saving
 *     behavioral rules wiping memory_areas and vice-versa).
 *   v1.0.0 -- 2026-05-21 -- Initial creation for Agent Dashboard Phase 1
 */

import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { refuseNotYours, refuseNeedsPermission } from '../middleware/refusals.js';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { refuseAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { requireScopeUnlessSelf } from '../auth/self-or-scope.js';
import { callerOf } from '../middleware/caller.js';
import { mayActOnAgent, isForeignPrincipal, isSameOwner, parseGAII, ownerGhiiOf, resolveIdentity } from '../utils/gaii.js';
import { learnedRuleDirectives } from '../services/learned-rules/index-line.js';
import { agentFromPath, pathAgentGaii } from './agents/agent-path.js';
import { readWorkplace } from '../services/agent/ties.js';
import { readAgentPolicy } from '../services/organism/agent-policy.js';
import { accountsNow } from '../services/account/late-write.js';
import { emitChange } from '../services/event-bus.js';
import { directivesView, resetAgentDirectives, writeAgentDirectives } from '../services/agent/directives-write.js';
import { OwnerAgentDefaultsSchema } from '../models/agent-directives-schemas.js';
import type { createWebhookDispatcher } from '../services/webhook-dispatcher.js';
import { createAgentDataAccessOverviewService } from '../services/db/agent-data-access-overview-db-service.js';

type WebhookDispatcher = ReturnType<typeof createWebhookDispatcher>;

/**
 * TARGET-058: the node's AI-transparency convention, as a SYSTEM-layer directive.
 *
 * It is here rather than in `AIMEAT_AGENT_SYSTEM_PRINCIPLES` for one reason: that variable is an
 * operator's list, and an operator who sets their own would silently drop this rule. A transparency
 * convention that an agent stops being told about the moment somebody customises their principles is
 * not a convention. So it is appended after the configurable rules, always, on every node.
 *
 * It says what an agent must DO and what silence costs — the second half is the part that changes
 * behaviour, because an agent that does not know silence is recorded as model-written has no reason
 * to speak up when it is relaying a person's words.
 */
const AI_TRANSPARENCY_DIRECTIVE = {
  id: 'system-ai-transparency',
  description:
    'Say how content was made. When you write content through this node — memory, a workspace '
    + 'record, an app, knowledge, a message, a board post, a completed task — declare `ai_provenance` '
    + 'if a model generated or substantially rewrote it, and declare level:"original" when you are '
    + 'relaying text a person wrote. Silence from a non-human principal is recorded as model-written '
    + 'with no human review, so relaying somebody\'s words is something you have to state. Only a '
    + 'step where a person read the SUBSTANCE and could reject it counts as human involvement; '
    + 'clicking publish does not. When you read content back, an absent record means the origin is '
    + 'UNSTATED, never that a person wrote it. The node fills in who you are, which node, when, and '
    + 'a hash of the exact bytes; you are never asked to assert those.',
  source: 'system' as const,
};

export function agentDirectivesRouter(config: AimeatConfig, storage: Storage, webhookDispatcher?: WebhookDispatcher): Router {
  const router = Router();
  const dataAccessDb = createAgentDataAccessOverviewService(storage, config);

  /* ── GET /v1/agents/:name/data-access/overview -- Data Access subtab composite (mount fold) ──
   *
   * The whole Data Access subtab mount in ONE call: directives-derived memory areas + resources, the
   * agent's memory keys (metadata only), and the agent's skill links. Folds the three reads the subtab
   * fired in parallel (getDirectives + GET /v1/memory?agent= + GET /skills/links) and drops memory VALUES
   * (the tab renders only key/visibility/version/dates). Owner-or-self, matching the folded endpoints'
   * intent. Registered before /directives (a 2-segment path — no shadow with the literal /directives).
   */
  router.get('/v1/agents/:name/data-access/overview', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;
    // Owner-session or the agent itself (QA audit 2026-10-14, K1), then the agent exists (routes/agents/agent-path.ts).
    const target = await agentFromPath(req, res, { config, storage });
    if (!target) return;
    const { agentGaii } = target;
    const data = await dataAccessDb.overview(agentGaii, req.auth!.owner as string, agentName);
    res.json(success(config.nodeId, data));
  });

  /* ── GET /v1/agents/:name/directives -- Get merged directives ── */
  router.get('/v1/agents/:name/directives', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;
    const agentGaii = pathAgentGaii(req, config.nodeId);

    // An APP principal needs task:read for this, and only an app principal does — the same shape,
    // and the same word, as GET /v1/agents/:name/tasks (agent-tasks/create-read.ts:163). A blanket
    // requireScope would have been the wrong instrument: task:read is not in defaultAgentScopes, so
    // it would refuse the owner's own agents from reading the rules they are meant to follow, which
    // is the one thing this door exists for. What it hands an app grant is the other half: the
    // owner's rules for the agent, the memory key prefixes it is pointed at, its shared tags and its
    // token budget, on whatever single word the consent screen showed.
    if (req.auth!.roles.includes('app') && !scopeIsCovered(req.auth!.scopes, 'task:read')) {
      res.status(403).json(refuseNeedsPermission(config, { want: "read an agent's directives", scope: 'task:read' }));
      return;
    }
    // Only the account the agent belongs to reads its directives: the agent itself, its owner in
    // person, or another principal of the same account. Any signed-in caller of any account read
    // them by naming the agent's whole GAII (QA audit 2026-10-14, K1).
    if (!mayActOnAgent(req.auth, agentGaii, config.nodeId)
      && (isForeignPrincipal(req.auth) || !isSameOwner(agentGaii, `${req.auth!.owner}@${config.nodeId}`))) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    // Verify agent exists
    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }

    // Layer 1: System rules from config
    const systemRules = [
      ...(config.agentSystemPrinciples ?? []).map((text, idx) => ({
        id: `system-${idx + 1}`,
        description: text,
        source: 'system' as const,
      })),
      // Appended after the operator's own principles, never merged into them — see the constant.
      AI_TRANSPARENCY_DIRECTIVE,
    ];

    // Layer 2: Owner rules
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const ownerDefaults = await storage.getOwnerAgentDefaults(ownerGhii);
    // The rules the owner wrote for agents, then the ones they approved for every AI they use.
    const learned = await learnedRuleDirectives(storage, ownerGhii, resolveIdentity(req.auth!, config.nodeId));
    const ownerRules = [...(ownerDefaults?.rules ?? []), ...learned].map(r => ({
      ...r,
      source: 'owner' as const,
    }));

    // Layer 3: Agent rules
    const agentDirectives = await storage.getAgentDirectives(agentGaii);
    const agentRules = (agentDirectives?.rules ?? []).map(r => ({
      ...r,
      source: 'agent' as const,
    }));

    // Layer 1b: the written rules of the agent's workplace, its organism's and then its workspace's
    // (services/organism/agent-policy.ts). They come after the node's and before the person's own, as
    // the place's rules bind whoever works there.
    const shortName = parseGAII(agentGaii)?.agent;
    const workplace = shortName ? await readWorkplace(storage, ownerGhiiOf(agentGaii), shortName) : null;
    const placeRules = workplace?.organismId
      ? (await readAgentPolicy({ storage, config }, workplace.organismId, workplace.workspaceId || null)).rules
        .filter(r => r.source !== 'node')
        .map((r, idx) => ({ id: `${r.source}-${idx + 1}`, description: r.text, source: r.source }))
      : [];

    // Merge: system + workplace + owner + agent
    const mergedRules = [...systemRules, ...placeRules, ...ownerRules, ...agentRules];

    const responseData: Record<string, unknown> = {
      purpose: agentDirectives?.purpose ?? '',
      rules: mergedRules,
      memory_areas: (agentDirectives?.memoryAreas ?? []).map(ma => ({
        key_prefix: ma.keyPrefix,
        description: ma.description,
        schema: ma.schema,
        csm_id: ma.csmId,
      })),
      shared_tags: agent.tags ?? [],
      shared_memory_prefixes: (agent.tags ?? []).map(tag => `agents.tag.${tag}.`),
      resources: agentDirectives?.resources ?? [],
    };
    if (agentDirectives?.budgetLimits) {
      responseData.budget_limits = {
        max_tokens_per_task: agentDirectives.budgetLimits.maxTokensPerTask,
        max_tokens_per_day: agentDirectives.budgetLimits.maxTokensPerDay,
        max_tasks_per_day: agentDirectives.budgetLimits.maxTasksPerDay,
        alert_threshold: agentDirectives.budgetLimits.alertThreshold,
      };
    }
    res.json(success(config.nodeId, responseData));
  });

  /* ── PUT /v1/agents/:name/directives -- Upsert agent-level directives ── */
  // The owner in person, or another agent of theirs holding agent:write; never the agent itself, whose
  // rules and budget limits these are (services/agent/directives-write.ts; Jouni, 2026-12-25).
  // The scope gate lets the agent itself through, so the service's refusal says why it is not the one.
  router.put('/v1/agents/:name/directives', requireAuth(), refuseAnonymousPrincipal(), requireScopeUnlessSelf('agent:write', config.nodeId), async (req, res) => {
    const out = await writeAgentDirectives({ storage, config, webhook: webhookDispatcher }, callerOf(req, config.nodeId, storage), req.params.name as string, req.body);
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details)); return; }
    res.json(success(config.nodeId, { directives: directivesView(out.record) }));
  });

  /* ── DELETE /v1/agents/:name/directives -- Reset to defaults ── */
  router.delete('/v1/agents/:name/directives', requireAuth(), refuseAnonymousPrincipal(), requireScopeUnlessSelf('agent:write', config.nodeId), async (req, res) => {
    const out = await resetAgentDirectives({ storage, config }, callerOf(req, config.nodeId, storage), req.params.name as string);
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details)); return; }
    res.json(success(config.nodeId, { deleted: out.deleted }));
  });

  /* ── GET /v1/owner/agent-defaults -- Get owner-level defaults ── */
  router.get('/v1/owner/agent-defaults', requireAuth(), requireRole('owner'), async (req, res) => {
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const defaults = await storage.getOwnerAgentDefaults(ownerGhii);

    if (!defaults) {
      res.json(success(config.nodeId, {
        defaults: {
          owner_gaii: ownerGhii,
          rules: [],
          default_token_budget: undefined,
          default_memory_areas: [],
        },
      }));
      return;
    }

    res.json(success(config.nodeId, {
      defaults: {
        owner_gaii: defaults.ownerGaii,
        rules: defaults.rules,
        default_token_budget: defaults.defaultTokenBudget,
        default_memory_areas: (defaults.defaultMemoryAreas ?? []).map(ma => ({
          key_prefix: ma.keyPrefix,
          description: ma.description,
          schema: ma.schema,
          csm_id: ma.csmId,
        })),
        updated_at: defaults.updatedAt,
      },
    }));
  });

  /* ── PUT /v1/owner/agent-defaults -- Upsert owner defaults ── */
  router.put('/v1/owner/agent-defaults', requireAuth(), requireRole('owner'), async (req, res) => {
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const account = await accountsNow(storage, ownerGhii);

    // Validate body
    const parsed = OwnerAgentDefaultsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')));
      return;
    }

    const body = parsed.data;
    const now = new Date().toISOString();

    // Convert snake_case to camelCase for storage
    const record = await account.write(() => storage.upsertOwnerAgentDefaults({
      ownerGaii: ownerGhii,
      rules: body.rules,
      defaultTokenBudget: body.default_token_budget,
      defaultMemoryAreas: body.default_memory_areas.map(ma => ({
        keyPrefix: ma.key_prefix,
        description: ma.description,
        schema: ma.schema,
        csmId: ma.csm_id,
      })),
      updatedAt: now,
    }));

    emitChange('agent-directives');

    res.json(success(config.nodeId, {
      defaults: {
        owner_gaii: record.ownerGaii,
        rules: record.rules,
        default_token_budget: record.defaultTokenBudget,
        default_memory_areas: (record.defaultMemoryAreas ?? []).map(ma => ({
          key_prefix: ma.keyPrefix,
          description: ma.description,
          schema: ma.schema,
          csm_id: ma.csmId,
        })),
        updated_at: record.updatedAt,
      },
    }));
  });

  return router;
}
