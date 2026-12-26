/**
 * @file src/services/webhook/delivery-books.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one delivery result does to an agent's webhook, in one place for the dispatcher
 *   (services/webhook-dispatcher.ts) and the owner's test (POST /v1/agents/:name/webhook/test):
 *   a success sets the failure count to 0, the tenth failure in a row switches the webhook off, and the
 *   delivery log keeps the newest DELIVERY_LOG_KEEP rows. The test route kept its own books: a success
 *   left the count, a failure never switched the webhook off, and its log rows were not pruned (security
 *   review portion 37, coherence C8).
 *
 *   A SUCCESSFUL TEST SWITCHES IT ON AGAIN. Only the failure count switches a webhook off, and the
 *   dispatcher sends nothing to one that is off, so the test is the one delivery that can succeed there:
 *   the receiver works again, and the owner keeps the address and the secret they had.
 *
 *   THE BOOKS ARE ONE AGENT'S. A delivery can end after its agent or the whole account is gone, and the name
 *   may be another person's by then. Each function takes the agent the delivery was made for and writes
 *   nothing when that one is gone: the log row holds the event's content, so it was left in a store the
 *   removal had emptied, for the next holder of the name to read.
 *
 *   None of these functions rejects: the delivery has happened, and a failed write here is logged.
 * @structure MAX_CONSECUTIVE_FAILURES · DELIVERY_LOG_KEEP · DeliveryResult · DeliveryAgent ·
 *   recordWebhookSuccess · recordWebhookFailure · logWebhookDelivery
 * @usage
 *   await recordWebhookSuccess(storage, agent);
 *   await logWebhookDelivery(storage, agent, event, data, { status: 'success', attemptCount: 1, latencyMs });
 * @version-history
 *   2026-12-26 — The functions take the agent the delivery was made for (its identity and the moment it was
 *     made) and write nothing when it is gone (security review portion 73, F-138024cf3e).
 *   v1.0.0 — 2026-12-22 — Initial: moved out of services/webhook-dispatcher.ts (security review portion 37, C8).
 */
import { randomUUID } from 'node:crypto';
import type { AgentRecord, Storage, WebhookDeliveryLog } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { errorFields } from '../../utils/error-fields.js';

/** Auto-disable webhook after this many consecutive failures */
export const MAX_CONSECUTIVE_FAILURES = 10;

/** Keep only the last N delivery log entries per agent */
export const DELIVERY_LOG_KEEP = 50;

type BooksStorage = Pick<Storage, 'getAgent' | 'updateAgent' | 'appendDeliveryLog' | 'pruneDeliveryLog'>;

export interface DeliveryResult {
  status: 'success' | 'failed';
  httpStatus?: number;
  errorMessage?: string;
  attemptCount: number;
  latencyMs: number;
}

/**
 * The agent a delivery was made for: its identity and the moment it was made. The identity alone is not
 * the agent, because the name is free again after a removal and the next agent, even another person's,
 * has the same one.
 */
export interface DeliveryAgent {
  gaii: string;
  /** Undefined only for a stored retry that did not say it and whose agent no attempt could read. */
  createdAt: string | undefined;
}

/** The agent as it is now, or null when the one the delivery was for is gone. */
async function stillThere(storage: BooksStorage, of: DeliveryAgent): Promise<AgentRecord | null> {
  const agent = await storage.getAgent(of.gaii);
  return agent && agent.createdAt === of.createdAt ? agent : null;
}

/** A delivery the receiver took: the failure count is 0 again, and a webhook the count switched off is on. */
export async function recordWebhookSuccess(storage: BooksStorage, of: DeliveryAgent): Promise<void> {
  const agentGaii = of.gaii;
  try {
    const agent = await stillThere(storage, of);
    if (!agent) return;
    const switchedOff = agent.webhookEnabled === false && !!agent.webhookUrl && (agent.webhookFailCount ?? 0) >= MAX_CONSECUTIVE_FAILURES;
    if (switchedOff) logger.info('Webhook switched on again after a successful delivery', { agentGaii });
    await storage.updateAgent(agentGaii, {
      webhookFailCount: 0,
      webhookLastSuccess: new Date().toISOString(),
      ...(switchedOff ? { webhookEnabled: true } : {}),
    });
  } catch (err) {
    logger.error('Failed to update agent webhook success state', { agentGaii, ...errorFields(err) });
  }
}

/** A delivery that failed for good: one more in the count, and the webhook is off at the tenth in a row. */
export async function recordWebhookFailure(storage: BooksStorage, of: DeliveryAgent): Promise<void> {
  const agentGaii = of.gaii;
  try {
    // The count as it is now: it may have changed while the attempts ran.
    const agent = await stillThere(storage, of);
    if (!agent) return;
    const newFailCount = (agent.webhookFailCount ?? 0) + 1;
    const updates: Partial<AgentRecord> = {
      webhookFailCount: newFailCount,
      webhookLastFailure: new Date().toISOString(),
    };

    if (newFailCount >= MAX_CONSECUTIVE_FAILURES) {
      updates.webhookEnabled = false;
      logger.warn('Webhook auto-disabled after consecutive failures', {
        agentGaii,
        failCount: newFailCount,
        threshold: MAX_CONSECUTIVE_FAILURES,
      });
    }

    await storage.updateAgent(agentGaii, updates);
  } catch (err) {
    logger.error('Failed to update agent webhook failure state', { agentGaii, ...errorFields(err) });
  }
}

/** Persist a delivery log entry, when the agent it was for is still there, and prune old records. */
export async function logWebhookDelivery(
  storage: BooksStorage, of: DeliveryAgent, event: string, data: Record<string, unknown>, result: DeliveryResult,
): Promise<void> {
  const agentGaii = of.gaii;
  const log: WebhookDeliveryLog = {
    id: randomUUID(),
    agentGaii,
    event,
    payload: data,
    status: result.status,
    httpStatus: result.httpStatus,
    errorMessage: result.errorMessage,
    attemptCount: result.attemptCount,
    latencyMs: result.latencyMs,
    createdAt: new Date().toISOString(),
  };

  try {
    // The storage asks for the agent in the same step as the insert, so a removal cannot come between.
    await storage.appendDeliveryLog(log, of.createdAt);
    await storage.pruneDeliveryLog(agentGaii, DELIVERY_LOG_KEEP);
  } catch (err) {
    logger.error('Failed to persist webhook delivery log', { agentGaii, event, ...errorFields(err) });
  }
}
