/**
 * @file webhook-dispatcher.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Webhook delivery service for the AIMEAT push layer.
 *   Loads an agent's webhook configuration, validates the target URL,
 *   signs the payload with HMAC-SHA256, and fires HTTP POST with retry.
 *   Auto-disables webhooks after 10 consecutive failures.
 *   Logs every delivery attempt (success or failure) and prunes old entries.
 *
 * @structure
 *   - createWebhookDispatcher({ config, storage }) -- factory, returns { dispatchWebhookEvent }
 *   - dispatchWebhookEvent(agentGaii, event, data) -- main entry point
 *   - signedWebhookHeaders(event, secret, body, deliveryId) -- the headers of one signed delivery (also the test route's)
 *   - fireOnce(delivery, attemptNo) -- one signed POST to the webhook as it is now; the retries run in the stored outbox (outbox.ts)
 *   - recordFinalFailure(delivery, attempts) -- every attempt failed
 *   - heldBack(agent, agentGaii, event) -- the agent is stopped or its account deactivated: no event now
 *   - The failure count, the switch-off at the tenth failure and the delivery log are
 *     webhook/delivery-books.ts, shared with POST /v1/agents/:name/webhook/test
 *
 * @usage
 *   import { createWebhookDispatcher } from '../services/webhook-dispatcher.js';
 *   const { dispatchWebhookEvent } = createWebhookDispatcher({ config, storage });
 *   await dispatchWebhookEvent('claude#alice@node', 'task.queued', { task_id: '...' });
 *
 * @maintenance Adding a new webhook event type:
 *   1. Define the payload schema in webhook-schemas.ts:
 *      - Add a Zod schema for the new event's `data` field
 *      - Use snake_case for all field names (vendor contract)
 *      - Include the standard envelope (version, event, timestamp, node_id, agent_gaii)
 *      - Document "Expected agent action" in a comment above the schema
 *   2. Add the event constant to WEBHOOK_EVENTS in webhook-schemas.ts
 *   3. Add the dispatch call in the relevant route handler:
 *      - Import dispatchWebhookEvent from webhook-dispatcher.ts
 *      - Call it AFTER the storage write succeeds, BEFORE res.json()
 *      - Pass the agent's GAII so the dispatcher can resolve webhook config
 *   4. Add MCP notification (parallel delivery):
 *      - In the same route handler, call mcpServer.notify() with the matching event name
 *      - MCP uses the same event name (e.g., 'notifications/tasks/failed')
 *   5. Update the skill bundle SKILL.md template:
 *      - Add the event to the "Events you may receive" list
 *      - Document the expected agent action
 *   6. Update openapi.yaml:
 *      - Add the event to the webhook events enum
 *      - Add the payload schema to components/schemas
 *   7. Update locales (en.json + fi.json):
 *      - Add delivery log display string for the event
 *   8. Add E2E test:
 *      - Test that the event fires on the correct trigger
 *      - Test payload shape matches schema
 *      - Test HMAC signature is valid
 *   9. Update this header's event list below.
 *
 *   Current event types (v1):
 *     task.queued, task.approved, task.updated, task.paused,
 *     message.inbound, directive.updated, onboarding.step
 *
 *   Versioning: new event types are non-breaking (v1 stays).
 *   Consumers MUST ignore unknown event types.
 *   See: docs/superpowers/specs/2026-05-23-agent-integration-architecture-design.md, Appendix A
 *
 * @version-history
 *   2026-12-26 -- A delivery names the agent it is for by the moment it was made, too: a retry is not sent to
 *     a later agent of the same name, and its result is not written to that one's books (security review
 *     portion 73, F-138024cf3e).
 *   2026-12-25 -- The signing secret is stored sealed and opened where a delivery is signed
 *     (services/agent-messages/outbound-secrets.ts); one that does not open sends nothing, counts no failure and is
 *     named in the delivery log (security review portion 61b, F-7edfe092d0).
 *   2026-12-22 -- A retry asks again whether the agent is stopped or its account deactivated, as the
 *     first attempt does (F-46bc853c89). The bookkeeping moved to webhook/delivery-books.ts (coherence
 *     C8). Security review portion 37.
 *   2026-12-16 -- Every attempt reads the agent's webhook as it is then: a retry goes to the changed
 *     address with the changed secret, and a removed or switched-off webhook ends the delivery with no
 *     failure counted. X-AIMEAT-Delivery is one id per delivery, the same on its retries. The headers
 *     are signedWebhookHeaders, which the webhook test route sends too (security review portion 20,
 *     coherence C4 and remark 15).
 *   v1.5.0 -- 2026-11-08 -- An agent of a deactivated account gets no webhook; reactivation resumes
 *     delivery (secaudit2026nov08 round 14, older item O2).
 *   v1.4.0 -- 2026-11-04 -- The retries are kept in the stored outbox (services/webhook/outbox.ts), so a restart
 *     resumes them and a second process does not send them twice; schedule, log lines and delivery log
 *     unchanged (codebase analysis 2026-11-03, HA stage 1 item 1.5).
 *   2026-10-16 — Caught errors are logged with errorFields(err), so the line carries the message and the stack instead of {} (QA audit E1-04).
 *   v1.3.0 -- 2026-10-11 -- A stopped agent gets no task.queued, task.approved or message.inbound
 *     (./agent-stop-rules.ts); events about work in flight still go out.
 *   v1.2.0 -- 2026-09-06 -- Review item 4.2: dispatchWebhookEvent never rejects, and the delivery
 *     chain's own bookkeeping has a terminal catch. Fifteen call sites, one of which awaits.
 *   v1.0.0 -- 2026-05-23 -- Initial creation with retry, HMAC signing, auto-disable
 */

import { createHmac, randomUUID } from 'node:crypto';
import type { AgentRecord, Storage } from '../storage/interface.js';
import type { AimeatConfig } from '../config.js';
import { validateOutboundUrl, safeFetch } from '../utils/url-validator.js';
import { logger } from '../utils/logger.js';
import { errorFields } from '../utils/error-fields.js';
import { type WebhookEventType, buildWebhookEnvelope } from '../models/webhook-schemas.js';
import { isStopped, isWakeWebhookEvent } from './agent-record/stop-rules.js';
import { deliverWithRetries, registerOutboxHandler } from './webhook/outbox.js';
import { openWebhookSecret, WEBHOOK_SECRET_UNREADABLE } from './agent-messages/outbound-secrets.js';
import { deactivatedSince } from './account/deactivated.js';
import { recordWebhookSuccess, recordWebhookFailure, logWebhookDelivery } from './webhook/delivery-books.js';

// ── Constants ──────────────────────────────────────────────────────────

/** Retry delays in ms: 5s, 30s, 2min */
const RETRY_DELAYS_MS = [5_000, 30_000, 120_000];

/** HTTP timeout for each delivery attempt */
const FETCH_TIMEOUT_MS = 10_000;

/** How long one claimed attempt may take before another process may take a stored retry over. */
const WEBHOOK_LEASE_MS = FETCH_TIMEOUT_MS + 50_000;

// ── Types ──────────────────────────────────────────────────────────────

/**
 * One delivery: what the outbox stores (agent and when it was made, event, data, body, delivery id) and one in-memory
 * field. The address and the secret are not part of it: every attempt reads the agent's webhook as
 * it is then (fireOnce).
 */
interface WebhookDelivery {
  agentGaii: string;
  /** When the agent the event is for was made: a later agent of the same name is another one. An entry
   *  stored before 2026-12-26 does not say, and takes the agent its next attempt finds. */
  agentMadeAt?: string;
  event: WebhookEventType;
  data: Record<string, unknown>;
  body: string;
  /** X-AIMEAT-Delivery: one id per delivery, the same on each of its attempts, so a receiver can dedupe. */
  deliveryId: string;
  /** The last failed attempt, for the final delivery-log row. Not stored. */
  last?: { errorMessage: string; httpStatus?: number; latencyMs: number };
}

/**
 * The headers of one signed delivery to an agent's webhook: the HMAC-SHA256 of the raw body with the
 * webhook secret, the event and the delivery id (docs/building-an-aimeat-compatible-agent.md, 5e).
 * The dispatcher and POST /v1/agents/:name/webhook/test both send these, so the test is signed as the
 * events it tests are (security review portion 20, coherence C4).
 */
export function signedWebhookHeaders(event: string, secret: string, body: string, deliveryId: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'X-AIMEAT-Signature': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    'X-AIMEAT-Event': event,
    'X-AIMEAT-Delivery': deliveryId,
  };
}

export interface DispatchOptions {
  config: AimeatConfig;
  storage: Storage;
}

// ── Factory ────────────────────────────────────────────────────────────

export function createWebhookDispatcher({ config, storage }: DispatchOptions) {

  /**
   * Main entry point: dispatch a webhook event to an agent's configured URL.
   * Returns silently if the agent has no webhook configured or it is disabled.
   *
   * IT NEVER REJECTS, AND THAT IS THE POINT. Fifteen call sites invoke this and exactly one of them
   * awaits or catches — every other one is `webhookDispatcher.dispatchWebhookEvent(...)` on its own
   * line, after the route has already answered 200. So a throw ABOVE the inner try blocks (the agent
   * lookup is a database read) was an unhandled rejection: the webhook was never sent, no failure was
   * recorded, webhookFailCount stayed clean, and nothing anywhere said so. Wrapping it here rather
   * than at fifteen call sites is the same argument as withDeclaredInputOnly on the CLI dispatch —
   * a per-caller version leaves whichever one somebody forgets still swallowing it, which is the bug.
   *
   * THE FAILURE COUNTER IS NOT TOUCHED HERE. It counts what the AGENT's endpoint did; an exception
   * before we reach that endpoint is this node's fault, and marking the agent's webhook unhealthy
   * for our own storage hiccup would eventually disable a perfectly good one.
   */
  async function dispatchWebhookEvent(
    agentGaii: string,
    event: WebhookEventType,
    data: Record<string, unknown>,
  ): Promise<void> {
    try {
      await dispatch(agentGaii, event, data);
    } catch (err) {
      logger.error('Webhook dispatch threw before delivery was attempted', {
        agentGaii, event, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function dispatch(
    agentGaii: string,
    event: WebhookEventType,
    data: Record<string, unknown>,
  ): Promise<void> {
    // Load agent record
    const agent = await storage.getAgent(agentGaii);
    if (!agent) {
      logger.warn('Webhook dispatch: agent not found', { agentGaii, event });
      return;
    }

    if (await heldBack(agent, agentGaii, event)) return;

    // Check webhook is configured and enabled
    if (!agent.webhookUrl || !agent.webhookEnabled) {
      logger.debug('Webhook dispatch: skipped (not configured or disabled)', { agentGaii, event });
      return;
    }

    if (!agent.webhookSecret) {
      logger.warn('Webhook dispatch: skipped (no secret configured)', { agentGaii, event });
      return;
    }

    // Validate URL (SSRF protection)
    const urlCheck = await validateOutboundUrl(agent.webhookUrl);
    if (!urlCheck.valid) {
      logger.warn('Webhook dispatch: URL validation failed', {
        agentGaii,
        event,
        url: agent.webhookUrl,
        reason: urlCheck.reason,
      });
      const of = { gaii: agentGaii, createdAt: agent.createdAt };
      await recordWebhookFailure(storage, of);
      await logWebhookDelivery(storage, of, event, data, {
        status: 'failed',
        errorMessage: `URL validation failed: ${urlCheck.reason}`,
        attemptCount: 0,
        latencyMs: 0,
      });
      return;
    }

    // Build the signed payload
    const envelope = buildWebhookEnvelope(event, config.nodeId, agentGaii, data);
    const body = JSON.stringify(envelope);

    // Fire with retry (async, does not block the caller's response). The retries are kept in the
    // stored outbox (services/webhook/outbox.ts), so a restart inside the 2.5-minute window resumes them.
    void deliverWithRetries<WebhookDelivery>(storage, config.nodeId, 'webhook', {
      agentGaii, agentMadeAt: agent.createdAt, event, data, body, deliveryId: randomUUID(),
    }).catch((err: unknown) => {
      logger.error('Webhook delivery bookkeeping failed after the request finished', {
        agentGaii, event, error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  /**
   * Whether this event is not for this agent now. The first attempt and every retry ask it, because
   * both answers can change inside the retry window, and after a restart (F-46bc853c89).
   *
   * A stopped agent is not woken for new work over its webhook either (services/agent-record/stop-rules.ts);
   * events about work it is already doing still go out. A deactivated account's agents get no webhook,
   * as its schedules do not run (services/account/deactivated.ts). Nothing is switched off or counted,
   * so a start or a reactivation resumes delivery. A failed owner read is logged and does not stop the
   * delivery: this path never rejects.
   */
  async function heldBack(agent: AgentRecord, agentGaii: string, event: WebhookEventType): Promise<boolean> {
    if (isStopped(agent) && isWakeWebhookEvent(event)) {
      logger.debug('Webhook dispatch: skipped (the agent is stopped)', { agentGaii, event });
      return true;
    }
    let deactivated: string | null = null;
    try { deactivated = await deactivatedSince(storage, agentGaii); }
    catch (err) { logger.warn('Webhook dispatch: the account could not be read', { agentGaii, event, ...errorFields(err) }); }
    if (deactivated) {
      logger.info('Webhook dispatch: skipped (the account is deactivated)', { agentGaii, event, since: deactivated });
      return true;
    }
    return false;
  }

  /**
   * One HTTP POST, signed, with a 10 s timeout, and its bookkeeping on success. The retry schedule
   * (5 s, 30 s, 2 min) and the final failure are the outbox handler's (registered below).
   *
   * EVERY ATTEMPT READS THE WEBHOOK AS IT IS NOW. A retry used the address and the secret read when
   * the event was dispatched, so after the owner changed or removed the webhook inside the 2.5-minute
   * window the retries still went to the old address, and after a restart the old address got a body
   * signed with the new secret (security review portion 20, coherence remark 15). A changed address
   * or secret is used for the next attempt; a removed or switched-off webhook ends the delivery here,
   * with no failure counted, because nothing is left to deliver to.
   */
  async function fireOnce(d: WebhookDelivery, attemptNo: number): Promise<boolean> {
    const startMs = Date.now();
    const { agentGaii, event, data, body } = d;
    const current = await storage.getAgent(agentGaii);
    if (!current?.webhookUrl || !current.webhookSecret || !current.webhookEnabled) {
      logger.info('Webhook delivery dropped (the webhook was removed or switched off)', { agentGaii, event, attempt: attemptNo });
      return true;
    }
    // The agent was removed and the name is taken again, by this person or by another: the event is the
    // earlier agent's, and the later one's receiver is not told of it (F-138024cf3e).
    d.agentMadeAt ??= current.createdAt;
    if (current.createdAt !== d.agentMadeAt) {
      logger.info('Webhook delivery dropped (the agent it was for was removed)', { agentGaii, event, attempt: attemptNo });
      return true;
    }
    const of = { gaii: agentGaii, createdAt: d.agentMadeAt };
    // dispatch() asked this just before the first attempt.
    if (attemptNo > 1 && await heldBack(current, agentGaii, event)) return true;
    const url = current.webhookUrl;
    // The secret is stored sealed and opened here, where the delivery is signed. One that does not open is
    // this node's fault: nothing is sent, no failure is counted, and the delivery log says why.
    const secret = openWebhookSecret(config, agentGaii, current.webhookSecret);
    if (secret === null) {
      await logWebhookDelivery(storage, of, event, data, { status: 'failed', errorMessage: WEBHOOK_SECRET_UNREADABLE, attemptCount: attemptNo - 1, latencyMs: 0 });
      return true;
    }

    try {
      // safeFetch re-validates every redirect hop so the webhook URL can't bounce to an internal target.
      const response = await safeFetch(url, {
        method: 'POST',
        headers: signedWebhookHeaders(event, secret, body, d.deliveryId),
        body,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const latencyMs = Date.now() - startMs;
      if (!response.ok) {
        // Non-2xx response -- treat as failure
        d.last = { errorMessage: `HTTP ${response.status} ${response.statusText}`, httpStatus: response.status, latencyMs };
        logger.warn('Webhook delivery failed (non-2xx)', { agentGaii, event, attempt: attemptNo, httpStatus: response.status });
        return false;
      }
      // Success (2xx)
      logger.info('Webhook delivered', { agentGaii, event, attempt: attemptNo, httpStatus: response.status, latencyMs });
      // THE BOOKKEEPING CAN FAIL TOO. Each step is a database write; both functions log their own failure
      // and never reject, so it is not counted as a failed delivery, which would send the event again.
      await recordWebhookSuccess(storage, of);
      await logWebhookDelivery(storage, of, event, data, { status: 'success', httpStatus: response.status, attemptCount: attemptNo, latencyMs });
      return true;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      d.last = { errorMessage, latencyMs: Date.now() - startMs };
      logger.warn('Webhook delivery failed (network)', { agentGaii, event, attempt: attemptNo, error: errorMessage });
      return false;
    }
  }

  /** All retries exhausted: count the failure against the webhook and log the last attempt. */
  async function recordFinalFailure(d: WebhookDelivery, attempts: number): Promise<void> {
    const { agentGaii, event, data } = d;
    logger.error('Webhook delivery failed permanently', { agentGaii, event, totalAttempts: attempts });

    // The agent was read by the last attempt; it may have been removed while the receiver was answering.
    const of = { gaii: agentGaii, createdAt: d.agentMadeAt };
    await recordWebhookFailure(storage, of);

    await logWebhookDelivery(storage, of, event, data, {
      status: 'failed',
      httpStatus: d.last?.httpStatus,
      errorMessage: d.last?.errorMessage ?? 'failed',
      attemptCount: attempts,
      latencyMs: d.last?.latencyMs ?? 0,
    });
  }

  registerOutboxHandler<WebhookDelivery>('webhook', {
    delays: RETRY_DELAYS_MS,
    leaseMs: WEBHOOK_LEASE_MS,
    attempt: fireOnce,
    onRetry: (d, attemptNo, delayMs) => logger.info('Webhook retry scheduled', {
      agentGaii: d.agentGaii, event: d.event, attempt: attemptNo, nextAttempt: attemptNo + 1, delayMs,
    }),
    onExhausted: recordFinalFailure,
    // The last result stays in memory; the delivery log already keeps `data`. No secret is stored.
    seal: ({ agentGaii, agentMadeAt, event, data, body, deliveryId }) => ({ agentGaii, agentMadeAt, event, data, body, deliveryId }),
    open: (stored, id) => {
      const s = stored as Partial<WebhookDelivery>;
      if (!s || typeof s.agentGaii !== 'string' || typeof s.body !== 'string' || typeof s.event !== 'string') {
        throw new Error('not a webhook delivery');
      }
      // An entry stored before 2026-12-16 has no delivery id (and a `url` no attempt reads any more):
      // the outbox entry's own id stands in for it, the same on each of its attempts.
      const deliveryId = typeof s.deliveryId === 'string' ? s.deliveryId : id;
      const agentMadeAt = typeof s.agentMadeAt === 'string' ? s.agentMadeAt : undefined;
      return { agentGaii: s.agentGaii, agentMadeAt, event: s.event as WebhookEventType, data: (s.data ?? {}) as Record<string, unknown>, body: s.body, deliveryId };
    },
  });

  return { dispatchWebhookEvent };
}
