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
 *   2026-12-26 -- The test's books are kept for the agent read at the start, and not for a later one of the
 *     same name (security review portion 73, F-138024cf3e).
 *   2026-12-25 -- PUT stores the signing secret sealed with the node's data key, and the test opens it
 *     (services/agent-messages/outbound-secrets.ts). The answers are unchanged (security review portion 61b, F-7edfe092d0).
 *   2026-12-22 -- The test keeps the same books as an event's delivery (services/webhook/delivery-books.ts):
 *     a success sets the failure count to 0 and switches on a webhook the count had switched off, the
 *     tenth failure in a row switches it off, and the log is pruned (security review portion 37, C8).
 *   2026-12-16 -- The test event is the v1 envelope (version, event, timestamp, node_id, agent_gaii,
 *     data) with the `agent` and `node` fields it carried before, sent with the dispatcher's headers
 *     including X-AIMEAT-Delivery (coherence C4). The agent named in the path is read with
 *     agentFromPath (routes/agents/agent-path.ts) instead of a local resolver; the answers are unchanged
 *     (coherence remark 1). Security review portion 20.
 *   v1.1.2 -- 2026-12-03 -- Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-11-26 — PUT and DELETE by the owner refuse a required operator service's agent with 403
 *     OPERATOR_SERVICE_REQUIRED (services/operator-services-record/required.ts); the agent itself is not refused.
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
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage, AgentRecord } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { requireAuth } from '../auth/middleware.js';
import { refuseAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { resolveIdentity } from '../utils/gaii.js';
import { requiredAgentRefusal } from '../services/operator-services-record/required.js';
import { validateOutboundUrl, safeFetch } from '../utils/url-validator.js';
import { emitChange } from '../services/event-bus.js';
import { createAgentIntegrationOverviewService } from '../services/db/agent-integration-overview-db-service.js';
import { buildWebhookTestEnvelope, WEBHOOK_TEST_EVENT } from '../models/webhook-schemas.js';
import { signedWebhookHeaders } from '../services/webhook-dispatcher.js';
import { recordWebhookSuccess, recordWebhookFailure, logWebhookDelivery } from '../services/webhook/delivery-books.js';
import { sealWebhookSecret, openWebhookSecret, WEBHOOK_SECRET_UNREADABLE } from '../services/agent-messages/outbound-secrets.js';
import { agentFromPath } from './agents/agent-path.js';

/* ── Zod validation schema ── */
const WebhookPutSchema = z.object({
  url: z.string().url().max(2048),
  secret: z.string().min(16).max(256).optional(),
});

export function agentWebhookRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const integrationDb = createAgentIntegrationOverviewService(storage);
  // Every route here works on the agent its `:name` names: the agent itself, or its own owner in
  // person (mayActOnAgent; QA audit 2026-10-14, K1), then the agent exists (routes/agents/agent-path.ts).
  const deps = { config, storage };

  /**
   * Where a required operator service's agent is told about its work is the service's: the owner
   * may not point it elsewhere or remove it (services/operator-services-record/required.ts). The agent itself may.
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
   * Each sub-object mirrors the exact `.data` of the endpoint it replaces. Owner-or-self, identical
   * to the folded /webhook, /webhook/log gates.
   */
  router.get('/v1/agents/:name/integration/overview', requireAuth(), async (req, res) => {
    const target = await agentFromPath(req, res, deps);
    if (!target) return;
    const data = await integrationDb.overview(target.agentGaii, target.agent, req.params.name as string);
    res.json(success(config.nodeId, data));
  });

  /* ── PUT /v1/agents/:name/webhook -- Register or update webhook ── */
  // The shared anonymous agent sets, removes and tests no webhook: every holder of the minted token
  // is that one agent, so a webhook one holder set would receive the events of the others.
  router.put('/v1/agents/:name/webhook', requireAuth(), refuseAnonymousPrincipal(), async (req, res) => {
    const target = await agentFromPath(req, res, deps);
    if (!target) return;
    const { agentGaii } = target;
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

    // Stored sealed with the node's data key (services/agent-messages/outbound-secrets.ts); this answer is the one
    // time it is shown.
    await storage.updateAgent(agentGaii, {
      webhookUrl: url,
      webhookSecret: sealWebhookSecret(config, target.agent.gaii, webhookSecret),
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
    const target = await agentFromPath(req, res, deps);
    if (!target) return;
    const { agent } = target;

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
    const target = await agentFromPath(req, res, deps);
    if (!target) return;
    const { agentGaii } = target;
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
    const target = await agentFromPath(req, res, deps);
    if (!target) return;
    const { agentGaii, agent } = target;

    if (!agent.webhookUrl || !agent.webhookSecret) {
      res.status(400).json(error(config.nodeId, 'NO_WEBHOOK', 'This agent has no delivery address set up yet. Add one in Settings & Controls > Agents and it will start receiving.'));
      return;
    }

    // The test event is shaped and signed like the events it tests: the v1 envelope and the
    // dispatcher's headers, X-AIMEAT-Delivery included (coherence C4). `agent` and `node` are the
    // fields this body carried before the envelope; they stay for a receiver that reads them.
    const payload = {
      ...buildWebhookTestEnvelope(config.nodeId, agentGaii, { message: 'Webhook test delivery' }),
      agent: agentGaii,
      node: config.nodeId,
    };

    const body = JSON.stringify(payload);

    const secret = openWebhookSecret(config, agent.gaii, agent.webhookSecret);
    if (secret === null) {
      // Nothing was sent, so nothing is counted against the receiver.
      await logWebhookDelivery(storage, agent, WEBHOOK_TEST_EVENT, payload, {
        status: 'failed', errorMessage: WEBHOOK_SECRET_UNREADABLE, attemptCount: 0, latencyMs: 0,
      });
      res.json(success(config.nodeId, { delivered: false, status: 'failed', http_status: null, error: WEBHOOK_SECRET_UNREADABLE, latency_ms: 0 }));
      return;
    }

    const startMs = Date.now();
    let httpStatus: number | undefined;
    let deliveryError: string | undefined;

    try {
      // safeFetch validates the stored webhook URL + re-validates redirects (SSRF guard).
      const resp = await safeFetch(agent.webhookUrl, {
        method: 'POST',
        headers: signedWebhookHeaders(WEBHOOK_TEST_EVENT, secret, body, randomUUID()),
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

    // The same books as an event's delivery (services/webhook/delivery-books.ts), kept for the agent read
    // above: the receiver had ten seconds to answer, and the agent may be gone by now.
    if (deliveryStatus === 'success') await recordWebhookSuccess(storage, agent);
    else await recordWebhookFailure(storage, agent);
    await logWebhookDelivery(storage, agent, WEBHOOK_TEST_EVENT, payload, {
      status: deliveryStatus, httpStatus, errorMessage: deliveryError, attemptCount: 1, latencyMs,
    });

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
    const target = await agentFromPath(req, res, deps);
    if (!target) return;

    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 200);
    const deliveries = await storage.listDeliveryLog(target.agentGaii, limit);

    res.json(success(config.nodeId, { deliveries }));
  });

  return router;
}
