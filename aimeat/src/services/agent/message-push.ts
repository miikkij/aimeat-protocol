/**
 * @file src/services/agent/message-push.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The live connector notice for an inbound agent message.
 *
 *   An inbound message (the owner, or anyone allowed to write to the agent) waits in the agent's
 *   inbox as `pending`. Until 2026-12-20 the connector learned of it only from the on-connect backlog
 *   (services/connect-tunnel/push.ts sendBacklog), so a crew runtime that listens for messages woke
 *   on the next reconnect, which the agent token's lifetime puts up to an hour away
 *   (cli/connect/tunnel-client.ts scheduleTokenRefresh). This emits one `agent.message` delivery to
 *   the agent's own tunnel socket the moment the message is stored; the connector wakes on it
 *   (cli/connect/mcp/local-channel.ts handleMessage) and reports it as `message`, `live`, new.
 *
 *   THE FRAME CARRIES NO WORDS. It names the message (id, thread, linked task, time) and nothing
 *   the message says: the runtime reads the inbox through the node, which applies the content risk
 *   marks and the stop rule there (services/agent/own-work-reads.ts ownPendingMessages). The marks
 *   are written after the store and off the request, so a frame with content would race them.
 *
 *   What stays as it was: the backlog still carries every pending message on every connect, so a
 *   connector that was offline, or an older connector that ignores this kind, still gets it there.
 *   A stopped agent's socket takes no `agent.message` (services/agent-record/stop-rules.ts isWakeDelivery).
 * @structure AGENT_MESSAGE_DELIVERY · agentMessageNotice(record) · pushAgentMessage(record)
 * @usage if (created.direction === 'inbound' && created.status === 'pending') pushAgentMessage(created);
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-omistajan-viesti-her-tt-agentin-heti-liittimen-kautta).
 */
import type { AgentMessageRecord } from '../../storage/interface.js';
import { emitDelivery } from '../event-bus.js';

/** The tunnel delivery kind of an inbound agent message. */
export const AGENT_MESSAGE_DELIVERY = 'agent.message';

/** What the `agent.message` frame carries: which message, never what it says. */
export interface AgentMessageNotice {
  id: string;
  agentGaii: string;
  threadId: string;
  linkedTaskId: string | null;
  createdAt: string;
}

export function agentMessageNotice(record: AgentMessageRecord): AgentMessageNotice {
  return {
    id: record.id,
    agentGaii: record.agentGaii,
    threadId: record.threadId,
    linkedTaskId: record.linkedTaskId ?? null,
    createdAt: record.createdAt,
  };
}

/**
 * Tell the agent's connector, if one holds a socket now, that an inbound message waits. A message
 * that is not inbound and pending is not in the inbox the runtime reads, so it sends nothing.
 */
export function pushAgentMessage(record: AgentMessageRecord): void {
  if (record.direction !== 'inbound' || record.status !== 'pending') return;
  emitDelivery({ target: record.agentGaii, kind: AGENT_MESSAGE_DELIVERY, id: record.id, payload: agentMessageNotice(record) });
}
