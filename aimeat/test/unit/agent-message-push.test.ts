/**
 * @file test/unit/agent-message-push.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The live connector notice for an inbound agent message (services/agent/message-push.ts):
 *   one `agent.message` delivery to the agent for an inbound pending message, none for any other,
 *   and never the message's words.
 * @usage pnpm exec vitest run test/unit/agent-message-push.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { onDeliveryEvent, offDeliveryEvent, type DeliveryEvent } from '../../src/services/event-bus.js';
import { pushAgentMessage, AGENT_MESSAGE_DELIVERY } from '../../src/services/agent/message-push.js';
import type { AgentMessageRecord } from '../../src/storage/interface.js';

const record = (over: Partial<AgentMessageRecord> = {}): AgentMessageRecord => ({
  id: 'msg-1', agentGaii: 'helper#alice@node-a', threadId: 'thread-1', direction: 'inbound',
  senderGaii: 'alice@node-a', content: 'the secret plan', status: 'pending', createdAt: '2026-12-20T10:00:00.000Z',
  ...over,
});

let seen: DeliveryEvent[] = [];
const listen = (evt: DeliveryEvent): void => { seen.push(evt); };

afterEach(() => { offDeliveryEvent(listen); seen = []; });

describe('pushAgentMessage', () => {
  it('an inbound pending message goes to its own agent as agent.message, naming it and carrying none of its words', () => {
    onDeliveryEvent(listen);
    pushAgentMessage(record({ linkedTaskId: 'task-7' }));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ target: 'helper#alice@node-a', kind: AGENT_MESSAGE_DELIVERY, id: 'msg-1' });
    expect(seen[0]!.payload).toEqual({
      id: 'msg-1', agentGaii: 'helper#alice@node-a', threadId: 'thread-1', linkedTaskId: 'task-7', createdAt: '2026-12-20T10:00:00.000Z',
    });
    expect(JSON.stringify(seen[0])).not.toContain('secret');
  });

  it('an outbound message and an inbound one already delivered send nothing', () => {
    onDeliveryEvent(listen);
    pushAgentMessage(record({ direction: 'outbound', status: 'delivered' }));
    pushAgentMessage(record({ status: 'delivered' }));
    expect(seen).toEqual([]);
  });
});
