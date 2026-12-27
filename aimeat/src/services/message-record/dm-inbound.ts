/**
 * @file src/services/message-record/dm-inbound.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `dm.inbound` delivery that wakes an agent or ecosystem app over the connector tunnel
 *   when a direct message reaches it, built in one place. Five places send it: a local send
 *   (./send.ts), a group thread (services/message-group/group.ts), the federated intake of a 1:1 and of a
 *   group message (./federated-intake.ts), and the start of a stopped agent, which sends what waited
 *   (services/agent/stop.ts). Each wrote the payload by hand (security review portion 21, remark 3).
 *
 *   THE SHAPE. Field names match the DirectMessageRecord and GET /v1/messages/agent-inbox (camelCase and
 *   GHII), so the connector's wake and its full read use one shape. `preview` and `attachments` (a count)
 *   are the light extras; the whole body is read with aimeat_dm_thread. `interactive` is the message's
 *   question role, so the woken agent tells a question it should answer from a normal message.
 *
 *   What an identity receives of it is decided at the push, per connection, by
 *   services/connect-tunnel/dm-reach.ts (permission and content risk marks).
 * @structure DmInboundSource · emitDmInbound(target, message)
 * @usage emitDmInbound(recipientGhii, { id, conversationId, subject, senderGhii, body, attachments, createdAt, interactiveRole });
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial: the five hand-built payloads in one builder (remark 3), each sending
 *     what it sent before (the federated group intake still names no question role).
 */
import { emitDelivery } from '../event-bus.js';
import { messagePreview } from '../../utils/messaging.js';

/** What the delivery is built from: a stored direct message, or what the intake received. */
export interface DmInboundSource {
  id: string;
  conversationId: string | null | undefined;
  subject?: string | null;
  senderGhii: string;
  body?: string | null;
  attachments?: readonly unknown[] | null;
  createdAt: string;
  /** The message's question role (DirectMessageRecord.interactive.role), or null. */
  interactiveRole?: string | null;
}

/** Wake `target` with one `dm.inbound` delivery for this message. */
export function emitDmInbound(target: string, m: DmInboundSource): void {
  emitDelivery({
    target, kind: 'dm.inbound', id: m.id,
    payload: {
      id: m.id, conversationId: m.conversationId ?? null, subject: m.subject ?? null, senderGhii: m.senderGhii,
      preview: messagePreview(m.body ?? ''), attachments: m.attachments?.length ?? 0, createdAt: m.createdAt,
      interactive: m.interactiveRole ?? null,
    },
  });
}
