/**
 * @file src/routes/admin/agent-integration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Admin dashboard endpoints for agent integration management.
 *   Platform registry, onboarding overview, readiness distribution,
 *   and skill bundle management.
 * @structure
 *   - GET  /v1/admin/platforms              -- List platforms + agent counts
 *   - POST /v1/admin/platforms              -- Register custom platform
 *   - GET  /v1/admin/agents/onboarding      -- Aggregate onboarding status
 *   - GET  /v1/admin/agents/readiness       -- Readiness distribution
 *   - GET  /v1/admin/skill-bundles          -- Bundle version status per platform
 *   - POST /v1/admin/skill-bundles/regenerate -- Tell every agent to install its current bundle
 *   - POST /v1/admin/skill-bundles/:platform/notify -- Tell one platform's agents the same
 *   - POST /v1/admin/agents/:gaii/remind    -- Send reminder to stuck agent
 *   - POST /v1/admin/agents/:gaii/onboarding/skip -- Skip onboarding step
 * @version-history
 *   v1.5.0 -- 2026-12-23 -- A platform name an agent reported is counted on an object with no prototype
 *     (F-ba20e5646c). The reminder names the principal that sent it, and the reminder, the skipped
 *     step and the two notices write the operator trail (F-17a1c8c3a9; security review portion 45).
 *   v1.4.0 -- 2026-12-03 -- The two skill bundle routes tell the agents (services/skill-bundle/notify.ts,
 *     one message each in the agent's message log) and answer how many were told; they answered
 *     "notified" and "regeneration queued" and did nothing. A bundle is built on each download, so
 *     regenerate says there is nothing to regenerate.
 *   v1.3.0 -- 2026-10-05 -- The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.2.0 -- 2026-09-12 -- The registry emits a row for every platform value that has agents, not
 *     only the ones it knows, and returns total_agents: the page used to add up the rows it drew
 *     and call that the agent count, which silently dropped every self-reported platform id. A
 *     stuck row carries current_step_id (Skip step looked a step up by its title and answered 404
 *     every time) and never_moved (stuck_since falls back to startedAt, which is not a step).
 *   v1.1.0 -- 2026-05-24 -- Add registerPlatform, sendReminder, skipOnboardingStep, notifyOutdatedAgents
 *   v1.0.0 -- 2026-05-24 -- Initial creation for Governance Phase C
 */

import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { getKnownPlatforms } from '../../services/agent/platform-detector.js';
import { emitChange } from '../../services/event-bus.js';
import { notifySkillBundleUpdate } from '../../services/skill-bundle/notify.js';
import { createWebhookDispatcher } from '../../services/webhook-dispatcher.js';
import { emitResourceUpdated } from '../../services/resource-events.js';
import { operatorActor, recordOperatorAction, recordOperatorNodeAct } from '../../services/operator-record/access-audit.js';
import { parseGaiiLoose, resolveIdentity } from '../../utils/gaii.js';

interface CustomPlatform {
  id: string;
  display_name: string;
  bundle_name: string;
  detect_pattern: string;
}

/** One row of the platform registry as the admin page reads it. */
interface PlatformRow {
  id: string;
  display_name: string;
  bundle_name: string;
  detect_pattern: string;
  agent_count: number;
  /** True for a platform id no registry knows: the agent typed it during the identify step. */
  self_reported?: boolean;
}

const customPlatforms: CustomPlatform[] = [];

export function adminAgentIntegrationRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const webhooks = createWebhookDispatcher({ config, storage });

  /* ── GET /v1/admin/platforms ── */
  router.get('/v1/admin/platforms', requireAuth(), requireOperator(storage), async (_req, res) => {
    const platforms = getKnownPlatforms();
    const agents = await storage.listAgents();

    // The platform is text the agent reported, so the counts are kept on an object with no prototype.
    const platformCounts: Record<string, number> = Object.create(null);
    for (const agent of agents) {
      const p = agent.platform ?? 'other';
      platformCounts[p] = (platformCounts[p] || 0) + 1;
    }

    const result: PlatformRow[] = platforms.map(p => ({
      id: p.id,
      display_name: p.displayName,
      bundle_name: p.bundleName,
      detect_pattern: p.detectPattern,
      agent_count: platformCounts[p.id] ?? 0,
    }));

    for (const cp of customPlatforms) {
      result.push({ ...cp, agent_count: platformCounts[cp.id] ?? 0 });
    }

    const otherCount = platformCounts['other'] ?? 0;
    if (otherCount > 0) {
      result.push({
        id: 'other',
        display_name: 'Other / Unknown',
        bundle_name: 'aimeat-agent',
        detect_pattern: '*',
        agent_count: otherCount,
      });
    }

    // An agent's platform is also SELF-REPORTED, as free text, through
    // aimeat_onboarding_identify_platform — "claude", "vscode", "generic". Those ids are in no
    // registry, so their agents used to be counted into a bucket that was never rendered: they
    // vanished from the table AND from the total the page added up from these rows. Emitting them
    // is what makes the page's own arithmetic true.
    const listed = new Set(result.map(r => r.id));
    for (const [id, count] of Object.entries(platformCounts)) {
      if (listed.has(id) || count === 0) continue;
      result.push({
        id,
        display_name: id,
        bundle_name: 'aimeat-agent',
        detect_pattern: '',
        agent_count: count,
        self_reported: true,
      });
    }

    res.json(success(config.nodeId, { platforms: result, total_agents: agents.length }));
  });

  /* ── GET /v1/admin/agents/onboarding ── */
  router.get('/v1/admin/agents/onboarding', requireAuth(), requireOperator(storage), async (_req, res) => {
    const inProgress = await storage.listOnboardingByStatus('in_progress');
    const completed = await storage.listOnboardingByStatus('completed');
    const pending = await storage.listOnboardingByStatus('pending');

    const stuckThreshold = Date.now() - 24 * 60 * 60 * 1000;
    const stuck = inProgress.filter(o => {
      const validatedSteps = o.steps.filter(s => s.validatedAt);
      if (validatedSteps.length === 0) {
        return new Date(o.startedAt).getTime() < stuckThreshold;
      }
      const lastValidated = validatedSteps.sort((a, b) =>
        (b.validatedAt! > a.validatedAt! ? 1 : -1))[0];
      return new Date(lastValidated.validatedAt!).getTime() < stuckThreshold;
    });

    res.json(success(config.nodeId, {
      completed: completed.length,
      in_progress: inProgress.length,
      pending: pending.length,
      stuck: stuck.map(o => {
        const waitingAt = o.steps.find(s => s.status === 'pending');
        const lastMove = o.steps.filter(s => s.validatedAt)
          .sort((a, b) => (b.validatedAt! > a.validatedAt! ? 1 : -1))[0]?.validatedAt;
        return {
          agent_gaii: o.agentGaii,
          current_step: waitingAt?.title ?? 'Unknown',
          // The TITLE is what a person reads; the ID is what POST .../onboarding/skip looks the
          // step up by. Sending only the title made Skip step answer 404 on every row it was
          // pressed on, because no step has its own title for an id.
          current_step_id: waitingAt?.id ?? null,
          stuck_since: lastMove ?? o.startedAt,
          // Without it the page would date the last step of an agent that never took one.
          never_moved: !lastMove,
        };
      }),
    }));
  });

  /* ── GET /v1/admin/agents/readiness ── */
  router.get('/v1/admin/agents/readiness', requireAuth(), requireOperator(storage), async (_req, res) => {
    const completed = await storage.listOnboardingByStatus('completed');
    const distribution = { expert: 0, full: 0, standard: 0, basic: 0 };

    for (const o of completed) {
      const level = o.readinessLevel ?? 'basic';
      if (level in distribution) distribution[level as keyof typeof distribution]++;
    }

    res.json(success(config.nodeId, { distribution, total: completed.length }));
  });

  /* ── GET /v1/admin/skill-bundles ── */
  router.get('/v1/admin/skill-bundles', requireAuth(), requireOperator(storage), async (_req, res) => {
    const agents = await storage.listAgents();

    // No prototype: a reported name such as 'constructor' is a key like any other (F-ba20e5646c).
    const platformBundles: Record<string, { agents: number; outdated: number }> = Object.create(null);
    for (const agent of agents) {
      const p = agent.platform ?? 'generic';
      if (!platformBundles[p]) platformBundles[p] = { agents: 0, outdated: 0 };
      platformBundles[p].agents++;
    }

    res.json(success(config.nodeId, { bundles: platformBundles }));
  });

  /**
   * Tell every agent of one platform (or of every platform) to install its current bundle, one
   * message each in the agent's message log (services/skill-bundle/notify.ts). The bundle is built on
   * each download, so there is nothing to regenerate; the count of agents told is the answer.
   */
  async function notifyAgents(sender: string, platform: string | null) {
    let notified = 0;
    let failed = 0;
    // A page at a time (listAgentsPage), so a node with many agents is never read as one table.
    let after: string | undefined;
    for (;;) {
      const page = await storage.listAgentsPage({ after, limit: 200 });
      for (const agent of page) {
        if (platform && (agent.platform ?? 'generic') !== platform) continue;
        const r = await notifySkillBundleUpdate(
          { config, storage, webhooks, emitResourceUpdated },
          { agentName: parseGaiiLoose(agent.gaii).agent, agentGaii: agent.gaii, senderGaii: sender, pipeline: 'rest.admin_skill_bundle_notify' },
        );
        if (r.ok) notified++; else failed++;
      }
      if (page.length < 200) break;
      after = page[page.length - 1].gaii;
    }
    return { notified, failed };
  }

  /* ── POST /v1/admin/skill-bundles/regenerate ── */
  router.post('/v1/admin/skill-bundles/regenerate', requireAuth(), requireOperator(storage), async (req, res) => {
    const actor = resolveIdentity(req.auth!, config.nodeId);
    const { notified, failed } = await notifyAgents(actor, null);
    recordOperatorNodeAct({ ...operatorActor(actor), area: 'skill-bundle', action: 'notify', meta: { platform: '(every platform)', notified, failed } });
    res.json(success(config.nodeId, {
      regenerated: false, notified, failed,
      message: 'A bundle is built on each download, so there is nothing to regenerate. Every agent was told to install its current bundle.',
    }));
  });

  /* ── POST /v1/admin/platforms ── */
  router.post('/v1/admin/platforms', requireAuth(), requireOperator(storage), async (req, res) => {
    const { id, display_name, bundle_name, detect_pattern } = req.body ?? {};
    if (!id || !display_name) {
      res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'id and display_name are required'));
      return;
    }
    const existing = [...getKnownPlatforms().map(p => p.id), ...customPlatforms.map(p => p.id)];
    if (existing.includes(id as string)) {
      res.status(409).json(error(config.nodeId, 'CONFLICT', `Platform '${id}' already exists`));
      return;
    }
    const platform: CustomPlatform = {
      id: id as string,
      display_name: display_name as string,
      bundle_name: (bundle_name as string) || `aimeat-${id}`,
      detect_pattern: (detect_pattern as string) || '',
    };
    customPlatforms.push(platform);
    res.status(201).json(success(config.nodeId, { platform }));
  });

  /* ── POST /v1/admin/agents/:gaii/remind ── */
  router.post('/v1/admin/agents/:gaii/remind', requireAuth(), requireOperator(storage), async (req, res) => {
    const agentGaii = req.params.gaii as string;
    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Agent not found'));
      return;
    }
    // Signed by the principal that sent it: the operator in person, or the operator's agent.
    const actor = resolveIdentity(req.auth!, config.nodeId);
    await storage.createMessage({
      id: randomUUID(),
      agentGaii,
      threadId: `reminder-${randomUUID().slice(0, 8)}`,
      direction: 'inbound',
      senderGaii: actor,
      content: 'Your onboarding is stuck. Please check your integration status and complete the remaining steps.',
      status: 'delivered',
      createdAt: new Date().toISOString(),
    });
    emitChange('agent-messages');
    await recordOperatorAction(storage, config, { ...operatorActor(actor), ownerOf: agentGaii, area: 'agent', action: 'remind', subject: agentGaii });
    res.json(success(config.nodeId, { reminded: true }));
  });

  /* ── POST /v1/admin/agents/:gaii/onboarding/skip ── */
  router.post('/v1/admin/agents/:gaii/onboarding/skip', requireAuth(), requireOperator(storage), async (req, res) => {
    const agentGaii = req.params.gaii as string;
    const { step_id } = req.body ?? {};
    if (!step_id) {
      res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'step_id is required'));
      return;
    }
    const onboarding = await storage.getOnboarding(agentGaii);
    if (!onboarding || onboarding.status !== 'in_progress') {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No active onboarding found'));
      return;
    }
    const step = onboarding.steps.find(s => s.id === step_id);
    if (!step) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Step '${step_id}' not found`));
      return;
    }
    step.status = 'skipped';
    step.validatedAt = new Date().toISOString();
    await storage.updateOnboarding(agentGaii, { steps: onboarding.steps });
    emitChange('agent-onboarding');
    await recordOperatorAction(storage, config, {
      ...operatorActor(resolveIdentity(req.auth!, config.nodeId)), ownerOf: agentGaii, area: 'agent', action: 'skip-step', subject: agentGaii, data: { step: step.title },
    });
    res.json(success(config.nodeId, { skipped: true, step_id }));
  });

  /* ── POST /v1/admin/skill-bundles/:platform/notify ── */
  router.post('/v1/admin/skill-bundles/:platform/notify', requireAuth(), requireOperator(storage), async (req, res) => {
    const platform = req.params.platform as string;
    const actor = resolveIdentity(req.auth!, config.nodeId);
    const { notified, failed } = await notifyAgents(actor, platform);
    recordOperatorNodeAct({ ...operatorActor(actor), area: 'skill-bundle', action: 'notify', meta: { platform, notified, failed } });
    res.json(success(config.nodeId, { platform, notified, failed }));
  });

  return router;
}
