/**
 * @file agent-webhook.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository interface for agent webhook delivery logs.
 * @version-history
 *   2026-12-26 -- appendDeliveryLog takes the moment the agent was made (security review portion 73,
 *     F-138024cf3e).
 *   v1.1.0 -- 2026-09-09 -- AgentTelemetryRepository deleted: appendTelemetry and listTelemetry had
 *     no caller once the in-process ring in services/activity/telemetry-buffer.ts replaced them.
 *   v1.0.0 -- 2026-05-23 -- Initial creation (Phase A push layer)
 */
import type { WebhookDeliveryLog } from '../interface.js';

export interface AgentWebhookRepository {
  /**
   * Store one delivery. With `agentMadeAt`, the row is stored only while the agent created at that moment
   * still stands, decided in the same step as the insert: a delivery can end after its agent or the whole
   * account is gone, and another person may hold the name by then.
   */
  appendDeliveryLog(log: WebhookDeliveryLog, agentMadeAt?: string): Promise<void>;
  listDeliveryLog(agentGaii: string, limit?: number): Promise<WebhookDeliveryLog[]>;
  pruneDeliveryLog(agentGaii: string, keepCount: number): Promise<number>;
}
