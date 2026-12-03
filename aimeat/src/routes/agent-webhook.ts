/**
 * @file agent-webhook.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST endpoints for agent webhook CRUD (register, get, delete, test, delivery log).
 *   Owners can manage webhooks for any of their agents; agents can manage their own.
 * @structure
 *   - PUT    /v1/agents/:name/webhook       -- Register or update webhook
 *   - GET    /v1/agents/:name/webhook       -- Get webhook config and status
 *   - DELETE /v1/agents/:name/webhook       -- Remove webhook
 *   - POST   /v1/agents/:name/webhook/test  -- Send a test event to the webhook
 *   - GET    /v1/agents/:name/webhook/log   -- Get delivery log
 *   - GET    /v1/agents/:name/integration/overview -- Integration subtab composite (webhook + delivery log + onboarding checklist)
 * @version-history
 *   v1.1.2 -- 2026-12-03 -- Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-11-26 — PUT and DELETE by the owner refuse a required operator service's agent with 403
 *     OPERATOR_SERVICE_REQUIRED (services/operator-services/required.ts); the agent itself is not refused.
 *   2026-10-24 — PUT, DELETE and POST .../test refuse the shared anonymous principal with 401
 *     AUTH_REQUIRED (refuseAnonymousPrincipal): every holder of that token is the same agent, so a
 *     webhook one holder set received the events of the others (secaudit2026oct22).
 *   2026-10-14 — The agent access check is mayActOnAgent (utils/gaii.ts): the agent itself or its own owner in person. An owner in person reached another account's agent named by its whole GAII (QA audit 2026-10-14, K1).
 *   v1.1.1 -- 2026-10-05 -- The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.1.0 -- 2026-07-16 -- Add GET /integration/overview composite folding the Integration subtab's
 *     webhook + delivery-log + onboarding-checklist mount reads (skill-bundle/version stays separate).
 *   v1.0.0 -- 2026-05-23 -- Initial creation for Agent Dashboard webhook management
 */

import { Router } from 'express';
import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage, AgentRecord } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { refuseNotYours } from '../middleware/refusals.js';
import { requireAuth } from '../auth/middleware.js';
import { refuseAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { agentGaiiFromIdentifier, mayActOnAgent, resolveIdentity } from '../utils/gaii.js';
import { requiredAgentRefusal } from '../services/operator-services/required.js';
import { validateOutboundUrl, safeFetch } from '../utils/url-validator.js';
import { emitChange } from '../services/event-bus.js';
import { createAgentIntegrationOverviewService } from '../services/db/agent-integration-overview-db-service.js';

/* ── Zod validation schema ── */
const WebhookPutSchema = z.object({
  url: z.string().url().max(2048),
  secret: z.string().min(16).max(256).optional(),
});

export function agentWebhookRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const integrationDb = createAgentIntegrationOverviewService(storage);

  /** Build GAII for the named agent under the authenticated owner */
  function resolveAgentGaii(req: Express.Request, agentName: string): string {
    const owner = req.auth!.owner as string;
    return agentGaiiFromIdentifier(agentName, owner, config.nodeId);
  }

  /** Check if current session can access an agent's webhook */
  function canAccessAgent(req: Express.Request, agentName: string): boolean {
    // The agent itself, or its own owner in person (QA audit 2026-10-14, K1).
    return mayActOnAgent(req.auth, resolveAgentGaii(req, agentName), config.nodeId);
  }

  /**
   * Where a required operator service's agent is told about its work is the service's: the owner
   * may not point it elsewhere or remove it (services/operator-services/required.ts). The agent itself may.
   */
  async function requiredRefused(req: Express.Request, res: import('express').Response, agentGaii: string, what: string): Promise<boolean> {
    if (resolveIdentity(req.auth!, config.nodeId) === agentGaii) return false;
    const refused = await requiredAgentRefusal(storage, config, agentGaii, what);
    if (!refused) return false;
    res.status(403).json(error(config.nodeId, refused.code, refused.message));
    return true;
  }

  /* ── GET /v1/agents/:name/integration/overview -- Integration subtab composite (mount fold) ──
   *
   * The whole Integration subtab mount in ONE call: webhook config + delivery log + post-onboarding
   * checklist. Folds three of the four reads the subtab fired in parallel; the fourth,
   * skill-bundle/version, stays a separate request (it runs the bundle-generation pipeline, not a read).
   * Each sub-object mirrors the exact `.data` of the endpoint it replaces. Owner-or-self via
   * canAccessAgent, identical to the folded /webhook, /webhook/log gates.
   */
  router.get('/v1/agents/:name/integration/overview', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;
    if (!canAccessAgent(req, agentName)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }
    const agentGaii = resolveAgentGaii(req, agentName);
    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }
    const data = await integrationDb.overview(agentGaii, agent, agentName);
    res.json(success(config.nodeId, data));
  });

  /* ── PUT /v1/agents/:name/webhook -- Register or update webhook ── */
  // The shared anonymous agent sets, removes and tests no webhook: every holder of the minted token
  // is that one agent, so a webhook one holder set would receive the events of the others.
  router.put('/v1/agents/:name/webhook', requireAuth(), refuseAnonymousPrincipal(), async (req, res) => {
    const agentName = req.params.name as string;

    if (!canAccessAgent(req, agentName)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    const agentGaii = resolveAgentGaii(req, agentName);

    // Verify agent exists
    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }
    if (await requiredRefused(req, res, agentGaii, 'changing where it is told about its work')) return;

    // Validate body
    const parsed = WebhookPutSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')));
      return;
    }

    const { url, secret } = parsed.data;

    // SSRF check
    const urlCheck = await validateOutboundUrl(url);
    if (!urlCheck.valid) {
      res.status(400).json(error(config.nodeId, 'INVALID_URL', urlCheck.reason ?? 'URL is not allowed'));
      return;
    }

    // Generate a random secret if not provided
    const webhookSecret = secret ?? randomBytes(32).toString('hex');

    await storage.updateAgent(agentGaii, {
      webhookUrl: url,
      webhookSecret,
      webhookEnabled: true,
      webhookFailCount: 0,
    });

    emitChange('agents');

    res.json(success(config.nodeId, {
      url,
      secret: webhookSecret,
      enabled: true,
    }));
  });

  /* ── GET /v1/agents/:name/webhook -- Get webhook config and status ── */
  router.get('/v1/agents/:name/webhook', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;

    if (!canAccessAgent(req, agentName)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    const agentGaii = resolveAgentGaii(req, agentName);

    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }

    if (!agent.webhookUrl) {
      res.json(success(config.nodeId, {
        configured: false,
      }));
      return;
    }

    res.json(success(config.nodeId, {
      configured: true,
      url: agent.webhookUrl,
      enabled: agent.webhookEnabled ?? false,
      last_success: agent.webhookLastSuccess ?? null,
      last_failure: agent.webhookLastFailure ?? null,
      fail_count: agent.webhookFailCount ?? 0,
    }));
  });

  /* ── DELETE /v1/agents/:name/webhook -- Remove webhook ── */
  router.delete('/v1/agents/:name/webhook', requireAuth(), refuseAnonymousPrincipal(), async (req, res) => {
    const agentName = req.params.name as string;

    if (!canAccessAgent(req, agentName)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    const agentGaii = resolveAgentGaii(req, agentName);

    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }
    if (await requiredRefused(req, res, agentGaii, 'removing where it is told about its work')) return;

    // Use null (cast through any) to clear nullable fields in MongoDB/Prisma.
    // Prisma treats undefined as "don't update" but null as "set to null".
    await storage.updateAgent(agentGaii, {
      webhookUrl: null,
      webhookSecret: null,
      webhookEnabled: false,
      webhookFailCount: 0,
      webhookLastSuccess: null,
      webhookLastFailure: null,
    } as unknown as Partial<AgentRecord>);

    emitChange('agents');

    res.json(success(config.nodeId, { removed: true }));
  });

  /* ── POST /v1/agents/:name/webhook/test -- Send test event ── */
  router.post('/v1/agents/:name/webhook/test', requireAuth(), refuseAnonymousPrincipal(), async (req, res) => {
    const agentName = req.params.name as string;

    if (!canAccessAgent(req, agentName)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    const agentGaii = resolveAgentGaii(req, agentName);

    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }

    if (!agent.webhookUrl || !agent.webhookSecret) {
      res.status(400).json(error(config.nodeId, 'NO_WEBHOOK', 'This agent has no delivery address set up yet. Add one in Settings & Controls > Agents and it will start receiving.'));
      return;
    }

    // Build test payload
    const payload = {
      event: 'webhook.test',
      agent: agentGaii,
      node: config.nodeId,
      timestamp: new Date().toISOString(),
      data: { message: 'Webhook test delivery' },
    };

    const body = JSON.stringify(payload);
    const signature = createHmac('sha256', agent.webhookSecret).update(body).digest('hex');

    const startMs = Date.now();
    let httpStatus: number | undefined;
    let deliveryError: string | undefined;

    try {
      // safeFetch validates the stored webhook URL + re-validates redirects (SSRF guard).
      const resp = await safeFetch(agent.webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-AIMEAT-Signature': `sha256=${signature}`,
          'X-AIMEAT-Event': 'webhook.test',
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      httpStatus = resp.status;

      if (!resp.ok) {
        deliveryError = `HTTP ${resp.status}`;
      }
    } catch (err) {
      deliveryError = err instanceof Error ? err.message : 'Delivery failed';
    }

    const latencyMs = Date.now() - startMs;
    const deliveryStatus = deliveryError ? 'failed' : 'success';

    // Log the delivery
    await storage.appendDeliveryLog({
      id: randomUUID(),
      agentGaii,
      event: 'webhook.test',
      payload,
      status: deliveryStatus,
      httpStatus,
      errorMessage: deliveryError,
      attemptCount: 1,
      latencyMs,
      createdAt: new Date().toISOString(),
    });

    // Update last success/failure on the agent
    const now = new Date().toISOString();
    if (deliveryStatus === 'success') {
      await storage.updateAgent(agentGaii, { webhookLastSuccess: now });
    } else {
      await storage.updateAgent(agentGaii, {
        webhookLastFailure: now,
        webhookFailCount: (agent.webhookFailCount ?? 0) + 1,
      });
    }

    res.json(success(config.nodeId, {
      delivered: deliveryStatus === 'success',
      status: deliveryStatus,
      http_status: httpStatus ?? null,
      error: deliveryError ?? null,
      latency_ms: latencyMs,
    }));
  });

  /* ── GET /v1/agents/:name/webhook/log -- Delivery log ── */
  router.get('/v1/agents/:name/webhook/log', requireAuth(), async (req, res) => {
    const agentName = req.params.name as string;

    if (!canAccessAgent(req, agentName)) {
      res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
      return;
    }

    const agentGaii = resolveAgentGaii(req, agentName);

    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${agentName}' not found`));
      return;
    }

    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 200);
    const deliveries = await storage.listDeliveryLog(agentGaii, limit);

    res.json(success(config.nodeId, { deliveries }));
  });

  return router;
}
